use crate::{
    policy::{self, admit, lock_policy, reserve_quota},
    request::{EmailRequest, Recipient, is_test_address},
    routes,
    settings::EnvironmentSettings,
    strict,
};
use anyhow::Context;
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    config::DeliveryMode,
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
    dkim_keys::DkimPair,
    error::violates,
    extract::parse_value,
    http::SafeRequest,
    outbox,
    store::Upload,
};
use flare_mail::{
    address::Mailbox,
    dkim::{self, SigningKey},
    mime::{self, File},
    schedule, template,
    template::Format,
    tracking,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, time::Duration};
use uuid::Uuid;

const MAX_BATCH: usize = 100;
const MAX_KEY: usize = 256;
const MAX_NEW_DOMAINS: usize = 5;

#[derive(Clone, Debug)]
pub struct Campaign {
    pub broadcast_id: Option<Uuid>,
    pub automation_run_id: Option<Uuid>,
    pub contact_id: Uuid,
    pub topic_id: Option<Uuid>,
}

#[derive(Clone, Debug, Default)]
pub struct Submission {
    pub idempotency_key: Option<String>,
    pub permissive: bool,
    pub batch: bool,
    pub campaign: Option<Campaign>,
    pub forwarded_id: Option<Uuid>,
    pub request_id: Option<String>,
    pub strict: bool,
    pub defaults: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct Accepted {
    pub id: Uuid,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
pub struct ItemError {
    pub index: usize,
    pub message: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Outcome {
    pub data: Vec<Accepted>,
    #[serde(default)]
    pub errors: Vec<ItemError>,
}

#[derive(Clone, Debug, sqlx::FromRow)]
struct Domain {
    id: Uuid,
    name: String,
    status: String,
    sending: bool,
    dkim_selector: String,
    dkim_private_cipher: String,
    open_tracking: bool,
    click_tracking: bool,
    tracking_subdomain: String,
}

const DOMAIN_COLUMNS: &str = "select id, name, status, sending, dkim_selector, dkim_private_cipher, open_tracking, click_tracking, tracking_subdomain from domains where name = $1";

struct Draft {
    id: Uuid,
    request: EmailRequest,
    sender: Mailbox,
    domain: Domain,
    envelope: Vec<Recipient>,
    template: Option<(Uuid, i32)>,
    scheduled_at: Option<DateTime<Utc>>,
    sandbox: bool,
    store_content: bool,
}

struct Item {
    draft: Draft,
    files: Vec<Value>,
    uploads: Vec<Upload>,
    mime_key: String,
    size: usize,
}

pub struct Prepared {
    submission: Submission,
    hash: String,
    items: Vec<(usize, Item)>,
    errors: Vec<ItemError>,
    created_at: DateTime<Utc>,
}

fn operation(submission: &Submission) -> &'static str {
    if submission.batch {
        "mail.batch"
    } else {
        "mail.send"
    }
}

fn request_hash(requests: &[Value], submission: &Submission) -> String {
    let mode = if submission.permissive {
        "permissive"
    } else {
        "strict"
    };
    sha256_hex(json!({"emails": requests, "mode": mode}).to_string())
}

pub async fn submit(
    app: &App,
    principal: &Principal,
    requests: Vec<Value>,
    submission: Submission,
) -> Result<Outcome> {
    if let Some(key) = &submission.idempotency_key {
        if key.is_empty() || key.len() > MAX_KEY {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_idempotency_key",
                "Idempotency keys must have between 1 and 256 characters.",
            ));
        }
        let mut tx = app.tenant(principal.tenant).await?;
        let replayed = replay(&mut tx, principal, &requests, &submission).await?;
        tx.commit().await?;
        if let Some(outcome) = replayed {
            return Ok(outcome);
        }
    }
    let prepared = prepare(app, principal, requests, submission).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let outcome = commit(app, &mut tx, principal, prepared).await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(outcome)
}

async fn replay(
    tx: &mut Tx,
    principal: &Principal,
    requests: &[Value],
    submission: &Submission,
) -> Result<Option<Outcome>> {
    let Some(key) = &submission.idempotency_key else {
        return Ok(None);
    };
    stored_response(
        tx,
        principal,
        operation(submission),
        key,
        &request_hash(requests, submission),
    )
    .await
}

async fn stored_response(
    tx: &mut Tx,
    principal: &Principal,
    operation: &str,
    key: &str,
    hash: &str,
) -> Result<Option<Outcome>> {
    let stored: Option<(String, Value)> = sqlx::query_as(
        "select body_hash, response from idempotency
         where operation = $1 and key = $2 and expires_at > now()",
    )
    .bind(operation)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((stored_hash, response)) = stored else {
        return Ok(None);
    };
    if stored_hash != hash {
        return Err(ApiError::conflict(
            "invalid_idempotent_request",
            "This idempotency key was already used with a different payload.",
        ));
    }
    let outcome: Outcome = serde_json::from_value(response)?;
    if let Some(domain_id) = principal.domain_id {
        let ids: Vec<Uuid> = outcome.data.iter().map(|accepted| accepted.id).collect();
        let foreign: bool = sqlx::query_scalar(
            "select exists(select 1 from messages where id = any($1) and domain_id <> $2)",
        )
        .bind(&ids)
        .bind(domain_id)
        .fetch_one(&mut **tx)
        .await?;
        if foreign {
            principal.require_send(Uuid::nil())?;
        }
    }
    Ok(Some(outcome))
}

pub async fn prepare(
    app: &App,
    principal: &Principal,
    requests: Vec<Value>,
    submission: Submission,
) -> Result<Prepared> {
    if requests.is_empty() || requests.len() > MAX_BATCH {
        return Err(ApiError::validation(format!(
            "Send between 1 and {MAX_BATCH} emails per request."
        )));
    }
    let hash = request_hash(&requests, &submission);
    let created_at = Utc::now();
    let mut items = Vec::new();
    let mut errors = Vec::new();
    let mut new_domains = 0;
    for (index, request) in requests.into_iter().enumerate() {
        let prepared = prepare_one(
            app,
            principal,
            request,
            &submission,
            created_at,
            &mut new_domains,
        );
        match prepared.await {
            Ok(item) => items.push((index, item)),
            Err(error) if submission.permissive && !error.is_internal() => {
                errors.push(ItemError {
                    index,
                    message: error.message,
                });
            }
            Err(mut error) => {
                if submission.batch && !error.is_internal() {
                    error.message = format!("Email {index}: {}", error.message);
                }
                return Err(error);
            }
        }
    }
    Ok(Prepared {
        submission,
        hash,
        items,
        errors,
        created_at,
    })
}

async fn prepare_one(
    app: &App,
    principal: &Principal,
    request: Value,
    submission: &Submission,
    now: DateTime<Utc>,
    new_domains: &mut usize,
) -> Result<Item> {
    let settings = {
        let mut tx = app.tenant(principal.tenant).await?;
        let settings = EnvironmentSettings::load(app, &mut tx, principal.tenant).await?;
        tx.commit().await?;
        settings
    };
    let has_sender = submission.defaults && settings.default_from.is_some();
    if submission.strict {
        strict::check(&request, has_sender)?;
    }
    let mut request: EmailRequest = parse_value(request)?;
    if submission.defaults && request.template.is_none() {
        request.fill(&settings);
    }
    request.validate()?;
    let draft = draft(
        app,
        principal,
        request,
        submission,
        &settings,
        now,
        new_domains,
    )
    .await?;
    let files = load_files(app, &draft.request).await?;
    let (draft, files, raw) = {
        let app = app.clone();
        let tenant = principal.tenant;
        let forwarded = submission.forwarded_id;
        tokio::task::spawn_blocking(move || {
            let raw = render_mime(&app, tenant, &draft, &files, forwarded, now);
            (draft, files, raw)
        })
        .await
        .context("rendering stopped")?
    };
    let raw = raw?;
    if raw.len() > app.config.mime_max_bytes {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "validation_error",
            "The email is larger than the configured size limit.",
        ));
    }
    let tenant = principal.tenant;
    let prefix = format!("{}/{}/{}", tenant.org_id, tenant.environment_id, draft.id);
    let mut uploads = Vec::new();
    let mut metadata = Vec::new();
    for (index, file) in files.iter().enumerate() {
        let key = format!("{prefix}/attachments/{index}");
        uploads.push(
            app.store
                .upload(
                    &app.db,
                    tenant,
                    &key,
                    file.content.clone(),
                    &file.content_type,
                )
                .await?,
        );
        metadata.push(json!({
            "filename": file.filename,
            "content_type": file.content_type,
            "content_id": file.content_id,
            "size": file.content.len(),
            "key": key,
        }));
    }
    let mime_key = format!("{prefix}/message.eml");
    let size = raw.len();
    uploads.push(
        app.store
            .upload(&app.db, tenant, &mime_key, raw, "message/rfc822")
            .await?,
    );
    Ok(Item {
        draft,
        files: metadata,
        uploads,
        mime_key,
        size,
    })
}

async fn draft(
    app: &App,
    principal: &Principal,
    mut request: EmailRequest,
    submission: &Submission,
    settings: &EnvironmentSettings,
    now: DateTime<Utc>,
    new_domains: &mut usize,
) -> Result<Draft> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = apply_template(&mut tx, &mut request).await?;
    if submission.defaults {
        request.fill(settings);
    }
    if request.from.is_empty() {
        return Err(ApiError::missing_field("from"));
    }
    let sender = request.sender()?;
    let mut envelope = request.envelope()?;
    let simulated = envelope
        .iter()
        .all(|recipient| is_test_address(&recipient.address, &app.config.test_domains));
    let sandbox =
        simulated || app.config.mail_sandbox || settings.delivery_mode == DeliveryMode::Capture;
    if settings.delivery_mode == DeliveryMode::Redirect
        && !simulated
        && let Some(address) = &settings.redirect_to
    {
        envelope = vec![Recipient {
            address: address.clone(),
            kind: "to",
        }];
    }
    let domain: Option<Domain> = sqlx::query_as(DOMAIN_COLUMNS)
        .bind(sender.domain())
        .fetch_optional(&mut *tx)
        .await?;
    tx.commit().await?;
    let captured = settings.delivery_mode == DeliveryMode::Capture;
    let domain = match domain {
        Some(domain) => domain,
        None if captured && principal.domain_id.is_none() => {
            if *new_domains == MAX_NEW_DOMAINS {
                return Err(too_many_domains(sender.domain()));
            }
            *new_domains += 1;
            create_capture_domain(app, principal.tenant, sender.domain()).await?
        }
        None => return Err(unverified(sender.domain())),
    };
    principal.require_send(domain.id)?;
    if (domain.status != "verified" || !domain.sending) && !captured {
        return Err(unverified(&domain.name));
    }
    let scheduled_at = match request.scheduled_at.as_deref() {
        Some(value) => Some(
            schedule::parse(value, now)
                .ok_or_else(|| ApiError::validation(schedule::REQUIREMENT))?,
        ),
        None => None,
    };
    Ok(Draft {
        id: Uuid::new_v4(),
        request,
        sender,
        domain,
        envelope,
        template,
        scheduled_at,
        sandbox,
        store_content: settings.store_content,
    })
}

pub async fn check_sender(app: &App, tx: &mut Tx, tenant: Tenant, request: &Value) -> Result<()> {
    let request = EmailRequest::parse(request.clone())?;
    let sender = request.sender()?;
    request.envelope()?;
    let settings = EnvironmentSettings::load(app, tx, tenant).await?;
    check_domain(tx, &settings, sender.domain()).await
}

pub async fn check_domain(tx: &mut Tx, settings: &EnvironmentSettings, name: &str) -> Result<()> {
    if settings.delivery_mode == DeliveryMode::Capture {
        return Ok(());
    }
    let ready: Option<bool> =
        sqlx::query_scalar("select status = 'verified' and sending from domains where name = $1")
            .bind(name)
            .fetch_optional(&mut **tx)
            .await?;
    if ready == Some(true) {
        Ok(())
    } else {
        Err(unverified(name))
    }
}

fn unverified(domain: &str) -> ApiError {
    ApiError::forbidden(
        "validation_error",
        format!("The `{domain}` domain is not verified."),
    )
    .code("domain_unverified")
    .hint("Add the domain on the Domains page or with POST /domains, publish its DNS records, then verify it. To test without a domain, set the environment's delivery mode to `capture`.")
}

fn too_many_domains(domain: &str) -> ApiError {
    ApiError::validation(format!(
        "The `{domain}` domain is new, and one request can use at most {MAX_NEW_DOMAINS} new domains."
    ))
    .hint("Send the emails from the other new domains in another request.")
}

async fn create_capture_domain(app: &App, tenant: Tenant, name: &str) -> Result<Domain> {
    let pair = tokio::task::spawn_blocking(DkimPair::generate_rsa)
        .await
        .context("key generation stopped")??;
    let scope = format!("{}/{}", tenant.org_id, tenant.environment_id);
    let selector = format!("flare{}", &Uuid::new_v4().simple().to_string()[..12]);
    let private_cipher = app.cipher.encrypt(&pair.private_pem, &scope)?;
    let mut tx = app.tenant(tenant).await?;
    sqlx::query(
        "insert into domains(org_id, environment_id, name, dkim_selector, dkim_public, dkim_private_cipher)
         values ($1, $2, $3, $4, $5, $6) on conflict (org_id, environment_id, name) do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(name)
    .bind(selector)
    .bind(pair.public_key)
    .bind(private_cipher)
    .execute(&mut *tx)
    .await?;
    let domain = sqlx::query_as(DOMAIN_COLUMNS)
        .bind(name)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(domain)
}

#[derive(sqlx::FromRow)]
struct TemplateRow {
    template_id: Uuid,
    version: i32,
    subject: String,
    html: String,
    text_body: Option<String>,
    variables: Value,
    sender: Option<String>,
    reply_to: Vec<String>,
}

async fn apply_template(tx: &mut Tx, request: &mut EmailRequest) -> Result<Option<(Uuid, i32)>> {
    let Some(reference) = request.template.clone() else {
        return Ok(None);
    };
    let row: TemplateRow = sqlx::query_as(
        "select v.template_id, v.version, v.subject, v.html, v.text_body, v.variables, v.sender, v.reply_to
         from email_templates t
         join template_versions v on v.template_id = t.id and v.org_id = t.org_id
            and v.environment_id = t.environment_id and v.version = coalesce($2, t.current_version)
         where (t.id::text = $1 or t.identifier = $1) and not t.archived",
    )
    .bind(&reference.id)
    .bind(reference.version)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Template"))?;
    let mut variables = row.variables.as_object().cloned().unwrap_or_default();
    variables.extend(reference.variables);
    let missing: Vec<String> = variables
        .iter()
        .filter(|(_, value)| value.is_null())
        .map(|(name, _)| format!("`{name}`"))
        .collect();
    if !missing.is_empty() {
        return Err(ApiError::validation(format!(
            "The template needs a value for {}.",
            missing.join(", ")
        ))
        .hint("Add them to `template.variables`, or give them a fallback value in the template."));
    }
    let TemplateRow {
        template_id,
        version,
        subject,
        html,
        text_body,
        sender,
        reply_to,
        ..
    } = row;
    let (subject, html, text) = tokio::task::spawn_blocking(move || {
        render_parts(&subject, &html, text_body.as_deref(), &variables)
    })
    .await
    .context("rendering stopped")??;
    if request.from.is_empty() {
        request.from = sender.unwrap_or_default();
    }
    if request.reply_to.is_empty() {
        request.reply_to = reply_to;
    }
    if request.subject.is_none() {
        if subject.trim().is_empty() {
            return Err(ApiError::missing_field("subject"));
        }
        request.subject = Some(subject);
    }
    request.html = Some(html);
    request.text = text;
    Ok(Some((template_id, version)))
}

pub fn render_parts(
    subject: &str,
    html: &str,
    text: Option<&str>,
    variables: &Map<String, Value>,
) -> Result<(String, String, Option<String>)> {
    let render = |source: &str, format| {
        template::render(source, variables, format)
            .map_err(|error| ApiError::validation(format!("Template rendering failed: {error}")))
    };
    Ok((
        render(subject, Format::Text)?.replace(['\r', '\n'], " "),
        render(html, Format::Html)?,
        text.map(|text| render(text, Format::Text)).transpose()?,
    ))
}

async fn load_files(app: &App, request: &EmailRequest) -> Result<Vec<File>> {
    let invalid = |message: String| {
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_attachment",
            message,
        )
    };
    let mut remaining = app.config.attachment_max_bytes;
    let mut files = Vec::new();
    for (index, attachment) in request.attachments.iter().enumerate() {
        let content = match (&attachment.content, &attachment.path) {
            (Some(content), _) => Bytes::from(
                STANDARD
                    .decode(content.trim())
                    .map_err(|_| invalid(format!("Attachment {index} is not valid base64.")))?,
            ),
            (None, Some(path)) => download(app, path, remaining)
                .await
                .map_err(|error| invalid(format!("Attachment {index}: {error:#}.")))?,
            (None, None) => unreachable!("validated attachments have a source"),
        };
        remaining = remaining.checked_sub(content.len()).ok_or_else(|| {
            invalid(format!(
                "Attachments must total at most {} bytes.",
                app.config.attachment_max_bytes
            ))
        })?;
        let filename = attachment.filename.clone().unwrap_or_else(|| {
            attachment
                .path
                .as_deref()
                .and_then(|path| url::Url::parse(path).ok())
                .and_then(|url| {
                    url.path_segments()
                        .and_then(|mut segments| segments.next_back().map(str::to_owned))
                })
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| format!("attachment-{index}"))
        });
        files.push(File {
            content_type: attachment
                .content_type
                .clone()
                .unwrap_or_else(|| mime::guess_content_type(&filename)),
            content_id: attachment.content_id.clone(),
            filename,
            content,
        });
    }
    Ok(files)
}

async fn download(app: &App, path: &str, limit: usize) -> anyhow::Result<Bytes> {
    let response = app
        .http
        .send(SafeRequest {
            method: reqwest::Method::GET,
            url: path.parse().context("the URL is invalid")?,
            headers: Default::default(),
            body: Bytes::new(),
            timeout: Duration::from_secs(15),
            max_response_bytes: limit,
            truncate: false,
        })
        .await?;
    anyhow::ensure!(
        response.status == 200,
        "the URL answered with status {}",
        response.status
    );
    Ok(response.body)
}

fn render_mime(
    app: &App,
    tenant: Tenant,
    draft: &Draft,
    files: &[File],
    forwarded: Option<Uuid>,
    now: DateTime<Utc>,
) -> Result<Vec<u8>> {
    let request = &draft.request;
    let date = draft.scheduled_at.unwrap_or(now);
    let local = !app.config.production && app.config.tracking_url.starts_with("http://");
    let base_url = if draft.sandbox || local {
        app.config.tracking_url.clone()
    } else {
        format!(
            "https://{}.{}",
            draft.domain.tracking_subdomain, draft.domain.name
        )
    };
    let unsubscribe_pages = format!(
        "{}/unsubscribe/",
        app.config.public_api_url.trim_end_matches('/')
    );
    let html = request
        .html
        .as_deref()
        .map(|html| {
            tracking::rewrite_html(
                html,
                &tracking::Rewrite {
                    id: draft.id,
                    opens: draft.domain.open_tracking,
                    clicks: draft.domain.click_tracking,
                    base_url: &base_url,
                    untracked_prefix: &unsubscribe_pages,
                    secret: &app.config.jwt_secret,
                    now: date,
                },
            )
        })
        .transpose()?;
    let mut headers = request.headers.clone();
    if let Some(id) = forwarded {
        headers.insert("X-Flare-Forwarded".into(), id.to_string());
    }
    let raw = mime::build(&mime::Message {
        message_id: &format!("{}@{}", draft.id, draft.domain.name),
        date,
        from: &draft.sender,
        to: &EmailRequest::mailboxes("to", &request.to)?,
        cc: &EmailRequest::mailboxes("cc", &request.cc)?,
        reply_to: &EmailRequest::mailboxes("reply_to", &request.reply_to)?,
        subject: request.subject.as_deref().unwrap_or_default(),
        html: html.as_deref(),
        text: request.text.as_deref(),
        headers: &headers,
        files,
    })?;
    let private_pem = app.cipher.decrypt(
        &draft.domain.dkim_private_cipher,
        &format!("{}/{}", tenant.org_id, tenant.environment_id),
    )?;
    Ok(dkim::sign(
        &raw,
        &SigningKey {
            domain: &draft.domain.name,
            selector: &draft.domain.dkim_selector,
            private_pem: &private_pem,
        },
    )?)
}

pub async fn commit(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    prepared: Prepared,
) -> Result<Outcome> {
    let tenant = principal.tenant;
    let Prepared {
        submission,
        hash,
        items,
        mut errors,
        created_at,
    } = prepared;
    if items.iter().any(|(_, item)| !item.draft.sandbox) {
        lock_policy(tx, tenant).await?;
    }
    let operation = operation(&submission);
    if let Some(key) = &submission.idempotency_key {
        let lock = format!(
            "{}/{}/{operation}/{key}",
            tenant.org_id, tenant.environment_id
        );
        advisory_lock(tx, &lock).await?;
        sqlx::query(
            "delete from idempotency where operation = $1 and key = $2 and expires_at <= now()",
        )
        .bind(operation)
        .bind(key)
        .execute(&mut **tx)
        .await?;
        if let Some(outcome) = stored_response(tx, principal, operation, key, &hash).await? {
            return Ok(outcome);
        }
    }
    let mut data = Vec::new();
    for (index, item) in items {
        sqlx::query("savepoint submission")
            .execute(&mut **tx)
            .await?;
        match insert(app, tx, principal, &submission, item, created_at).await {
            Ok(accepted) => data.push(accepted),
            Err(error) if submission.permissive && !error.is_internal() => {
                sqlx::query("rollback to savepoint submission")
                    .execute(&mut **tx)
                    .await?;
                errors.push(ItemError {
                    index,
                    message: error.message,
                });
            }
            Err(error) => return Err(error),
        }
    }
    errors.sort_by_key(|error| error.index);
    let outcome = Outcome { data, errors };
    if let Some(key) = &submission.idempotency_key {
        sqlx::query(
            "insert into idempotency(org_id, environment_id, operation, key, body_hash, response)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(operation)
        .bind(key)
        .bind(&hash)
        .bind(serde_json::to_value(&outcome)?)
        .execute(&mut **tx)
        .await?;
    }
    Ok(outcome)
}

async fn insert(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    submission: &Submission,
    item: Item,
    created_at: DateTime<Utc>,
) -> Result<Accepted> {
    let tenant = principal.tenant;
    let Item {
        draft,
        files,
        uploads,
        mime_key,
        size,
    } = item;
    let domain: Domain = sqlx::query_as("select id, name, status, sending, dkim_selector, dkim_private_cipher, open_tracking, click_tracking, tracking_subdomain from domains where name = $1 for share")
        .bind(&draft.domain.name)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| unverified(&draft.domain.name))?;
    if domain.id != draft.domain.id || domain.dkim_selector != draft.domain.dkim_selector {
        return Err(ApiError::conflict(
            "concurrent_domain_change",
            "The sending domain changed during this request. Try again.",
        ));
    }
    let marketing = submission
        .campaign
        .as_ref()
        .is_some_and(|campaign| campaign.broadcast_id.is_some());
    let admission = if draft.sandbox {
        None
    } else {
        if domain.status != "verified" || !domain.sending {
            return Err(unverified(&domain.name));
        }
        Some(admit(tx, principal, draft.request.traffic_class, marketing).await?)
    };
    let route = match &admission {
        Some(admission) => Some(routes::resolve(app, tx, tenant, domain.id, admission).await?),
        None => None,
    };
    let addresses: Vec<String> = draft
        .envelope
        .iter()
        .map(|recipient| recipient.address.clone())
        .collect();
    let suppressed = suppressed_recipients(tx, &addresses, draft.request.topic_id).await?;
    let deliverable: Vec<String> = addresses
        .iter()
        .filter(|address| !suppressed.contains(*address))
        .cloned()
        .collect();
    let status = if deliverable.is_empty() {
        "suppressed"
    } else if draft.scheduled_at.is_some() {
        "scheduled"
    } else {
        "queued"
    };
    for upload in &uploads {
        app.store.adopt(tx, upload).await?;
    }
    let mut stored = serde_json::to_value(&draft.request)?;
    stored["attachments"] = Value::Array(files);
    if !draft.store_content {
        for field in ["html", "text"] {
            if stored.get(field).is_some() {
                stored[field] = Value::Null;
            }
        }
    }
    let scheduled_at = draft.scheduled_at.unwrap_or(created_at);
    let class = admission
        .as_ref()
        .map(|admission| admission.traffic_class)
        .or(draft.request.traffic_class);
    let class = if marketing {
        Some("marketing")
    } else {
        class.map(|class| class.as_str())
    };
    let campaign = submission.campaign.as_ref();
    let inserted = sqlx::query(
        "insert into messages(id, org_id, environment_id, domain_id, request, mime_key, envelope_from,
            status, last_event, scheduled_at, next_attempt_at, created_at, subject, size_bytes,
            template_id, template_version, sandbox, traffic_class, policy_revision, submitting_key_id,
            route_snapshot, route_id, route_revision, broadcast_id, automation_run_id, contact_id,
            audience_topic_id, request_id, delivery_finished_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18,
            $19, $20, $21, $22, $23, $24, $25, $26, case when $8 = 'suppressed' then now() end)",
    )
    .bind(draft.id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(domain.id)
    .bind(stored)
    .bind(&mime_key)
    .bind(&draft.sender.address)
    .bind(status)
    .bind(scheduled_at)
    .bind(created_at)
    .bind(&draft.request.subject)
    .bind(size as i32)
    .bind(draft.template.map(|(id, _)| id))
    .bind(draft.template.map(|(_, version)| version))
    .bind(draft.sandbox)
    .bind(class)
    .bind(
        admission
            .as_ref()
            .map(|admission| admission.policy.revision),
    )
    .bind(if draft.sandbox {
        None
    } else {
        principal.key_id()
    })
    .bind(route.as_ref().map(|route| route.snapshot.clone()))
    .bind(route.as_ref().map(|route| route.id))
    .bind(route.as_ref().map(|route| route.revision))
    .bind(campaign.and_then(|campaign| campaign.broadcast_id))
    .bind(campaign.and_then(|campaign| campaign.automation_run_id))
    .bind(campaign.map(|campaign| campaign.contact_id))
    .bind(
        campaign
            .and_then(|campaign| campaign.topic_id)
            .or(draft.request.topic_id),
    )
    .bind(&submission.request_id)
    .execute(&mut **tx)
    .await;
    if let Err(error) = inserted {
        return Err(
            if violates(
                &error,
                "messages_org_id_environment_id_audience_topic_id_fkey",
            ) {
                ApiError::not_found("Topic")
            } else {
                error.into()
            },
        );
    }
    let kinds: Vec<&str> = draft
        .envelope
        .iter()
        .map(|recipient| recipient.kind)
        .collect();
    let statuses: Vec<&str> = addresses
        .iter()
        .map(|address| {
            if suppressed.contains(address) {
                "suppressed"
            } else {
                "queued"
            }
        })
        .collect();
    sqlx::query(
        "insert into message_recipients(org_id, environment_id, message_id, address, kind, status)
         select $1, $2, $3, r.address, r.kind, r.status
         from unnest($4::text[], $5::text[], $6::text[]) as r(address, kind, status)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(draft.id)
    .bind(&addresses)
    .bind(&kinds)
    .bind(&statuses)
    .execute(&mut **tx)
    .await?;
    for address in addresses
        .iter()
        .filter(|address| suppressed.contains(*address))
    {
        outbox::emit(
            tx,
            tenant,
            "email.suppressed",
            json!({"email_id": draft.id, "recipient": address}),
        )
        .await?;
    }
    if let Some(admission) = &admission
        && status == "queued"
    {
        reserve_quota(
            tx,
            tenant,
            draft.id,
            &deliverable,
            admission.policy.daily_limit,
        )
        .await?;
    }
    if status != "suppressed" {
        outbox::emit(
            tx,
            tenant,
            if status == "scheduled" {
                "email.scheduled"
            } else {
                "email.queued"
            },
            json!({"email_id": draft.id, "status": status, "scheduled_at": scheduled_at}),
        )
        .await?;
    }
    Ok(Accepted {
        id: draft.id,
        warnings: draft.request.warnings(),
    })
}

pub(crate) async fn suppressed_recipients(
    tx: &mut Tx,
    addresses: &[String],
    topic_id: Option<Uuid>,
) -> Result<HashSet<String>> {
    let rows: Vec<String> = sqlx::query_scalar(
        "select s.address from suppressions s where s.address = any($1)
         union
         select c.email from contacts c
         join audience_topics t on t.id = $2 and t.org_id = c.org_id and t.environment_id = c.environment_id
         left join contact_topic_preferences p on p.contact_id = c.id and p.topic_id = t.id
         where c.email = any($1) and c.deleted_at is null and not coalesce(p.enabled, t.default_opt_in)",
    )
    .bind(addresses)
    .bind(topic_id)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows.into_iter().collect())
}

pub async fn change_schedule(
    app: &App,
    principal: &Principal,
    id: Uuid,
    scheduled_at: Option<&str>,
) -> Result<()> {
    let tenant = principal.tenant;
    let at = scheduled_at
        .map(|value| {
            schedule::parse(value, Utc::now())
                .ok_or_else(|| ApiError::validation(schedule::REQUIREMENT))
        })
        .transpose()?;
    let mut tx = app.tenant(tenant).await?;
    lock_policy(&mut tx, tenant).await?;
    let message: Option<(Uuid, String, bool)> = sqlx::query_as(
        "select domain_id, status, delivery_started_at is not null from messages where id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (domain_id, status, started) = message.ok_or_else(|| ApiError::not_found("Email"))?;
    if !principal.can_send_from(domain_id) {
        return Err(ApiError::not_found("Email"));
    }
    if started || !matches!(status.as_str(), "queued" | "scheduled" | "held") {
        return Err(ApiError::validation(format!(
            "This email can no longer be changed because it is already {}.",
            if started { "being delivered" } else { &status }
        )));
    }
    let status = if at.is_some() {
        "scheduled"
    } else {
        "canceled"
    };
    sqlx::query(
        "update messages set status = $2, last_event = $2, scheduled_at = coalesce($3, scheduled_at),
            next_attempt_at = coalesce($3, now()), claim_id = null, lease_until = null, hold_reason = null,
            delivery_finished_at = case when $3 is null then now() end, updated_at = now()
         where id = $1",
    )
    .bind(id)
    .bind(status)
    .bind(at)
    .execute(&mut *tx)
    .await?;
    if at.is_some() {
        sqlx::query(
            "update sending_quota set state = 'released' where org_id = $1 and message_id = $2 and state = 'reserved'",
        )
        .bind(tenant.org_id)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query(
            "update message_recipients set status = 'canceled' where message_id = $1 and status = 'queued'",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        policy::release_unused_quota(&mut tx, tenant, id).await?;
    }
    outbox::emit(
        &mut tx,
        tenant,
        if at.is_some() {
            "email.scheduled"
        } else {
            "email.canceled"
        },
        json!({"email_id": id, "scheduled_at": at}),
    )
    .await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(())
}

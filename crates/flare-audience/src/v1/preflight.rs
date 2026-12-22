use super::{
    broadcasts::{Audience, LINK, header_key, summary},
    plain, refuse,
    templates::{Content, Preview},
};
use crate::{
    audit,
    broadcasts::{Broadcast, Person, check_rendering, recipient_values},
    input,
    properties::Definitions,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
};
use chrono::{Duration, SecondsFormat, Utc};
use flare_core::{
    Action, ApiError, App, Principal, Result,
    config::{Config, DeliveryMode},
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
    v1::{Body, Id, bad_request},
};
use flare_delivery::{
    Campaign, EnvironmentSettings, Submission, commit,
    policy::{admit, load_policy, lock_policy, recipients_used},
    prepare, routes,
};
use flare_mail::address::Mailbox;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, sync::LazyLock};
use url::{Host, Url};
use uuid::Uuid;

const OPERATION: &str = "campaign.test";
const TEST_LINK: &str = "https://example.test/preferences/test-email";
const NOTICE: &str = "<p><strong>Flare test email.</strong> Sample personalization; preference links are disabled.</p>";
const OPTIONAL_FOR_TESTS: [&str; 3] = ["audience", "links", "tracking"];

static BODY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<body(?:\s[^>]*)?>").expect("the pattern is valid"));

fn is_local(origin: &str) -> bool {
    let Ok(url) = Url::parse(origin) else {
        return false;
    };
    let local = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(address)) => address.is_loopback(),
        Some(Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    };
    url.username().is_empty()
        && url.password().is_none()
        && (url.scheme() == "https" || (url.scheme() == "http" && local))
}

fn links_work(config: &Config) -> bool {
    let origins = [&config.public_api_url, &config.web_origin];
    !config.production
        || origins.iter().all(|origin| origin.starts_with("https://"))
        || (config.mail_sandbox && origins.iter().all(|origin| is_local(origin)))
}

pub fn check_links(app: &App) -> Result<()> {
    if links_work(&app.config) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "validation_error",
        "Production broadcasts require HTTPS PUBLIC_API_URL and WEB_ORIGIN",
    ))
}

struct Saved {
    broadcast: Broadcast,
    revision: String,
    sandbox: bool,
}

impl Saved {
    async fn find(app: &App, tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Self> {
        let broadcast = Broadcast::share(tx, id).await?;
        let mut parts = json!({
            "id": id,
            "sender": broadcast.sender,
            "template_id": broadcast.template_id,
            "template_version": broadcast.template_version,
            "topic_id": broadcast.topic_id,
            "list_id": broadcast.list_id,
            "segment_id": broadcast.segment_id,
            "content": {
                "subject": broadcast.subject,
                "html": broadcast.html,
                "text_body": broadcast.text_body,
                "variables": broadcast.defaults,
            },
        });
        if !broadcast.variants.is_empty() {
            parts["variants"] = json!(broadcast.variants.0);
        }
        let settings = EnvironmentSettings::load(app, tx, principal.tenant).await?;
        Ok(Self {
            revision: sha256_hex(plain::canonical(&parts)),
            sandbox: app.config.mail_sandbox || settings.delivery_mode == DeliveryMode::Capture,
            broadcast,
        })
    }

    fn domain(&self) -> Result<String> {
        Mailbox::parse(&self.broadcast.sender)
            .map(|sender| sender.domain().to_owned())
            .map_err(|error| ApiError::validation(error.to_string()))
    }

    fn versions(&self) -> Vec<(String, Content)> {
        let broadcast = &self.broadcast;
        let shared = Content {
            subject: broadcast.subject.clone(),
            html: broadcast.html.clone(),
            text: broadcast.text_body.clone(),
            variables: broadcast.defaults.as_object().cloned().unwrap_or_default(),
        };
        if broadcast.variants.is_empty() {
            return vec![(String::new(), shared)];
        }
        let own = |variant: &crate::broadcasts::Variant| {
            let mut content = Content {
                subject: variant.subject.clone(),
                ..shared.clone()
            };
            if let Some(html) = variant.html.as_ref().filter(|html| !html.is_empty()) {
                content.html = html.clone();
                content.text = variant.text.clone();
            }
            (format!(" {}", variant.name), content)
        };
        broadcast.variants.iter().map(own).collect()
    }
}

fn sample_email(content: &Content, definitions: &Definitions, email: &str) -> Result<Preview> {
    content
        .check()
        .map_err(|_| ApiError::validation("Pinned email content is invalid"))?;
    if !content.html.contains(LINK) {
        return Err(ApiError::validation(format!(
            "Campaign HTML must include {LINK}"
        )));
    }
    let person = Person {
        contact_id: Uuid::new_v4(),
        email: email.into(),
        first_name: "Test".into(),
        last_name: "Recipient".into(),
        properties: json!({}),
        variant: None,
    };
    let values: Map<String, Value> = recipient_values(
        &content.variables,
        definitions.fallbacks(),
        &person,
        TEST_LINK,
    );
    content
        .preview(&values)
        .map_err(|_| ApiError::validation("Pinned email content could not be rendered"))
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Pass,
    Warning,
    Blocked,
}

#[derive(Serialize)]
struct Check {
    id: &'static str,
    status: Status,
    message: String,
    href: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<&'static str>,
}

fn verdict(
    id: &'static str,
    status: Status,
    message: impl Into<String>,
    href: impl Into<String>,
) -> Check {
    Check {
        id,
        status,
        message: message.into(),
        href: href.into(),
        code: None,
    }
}

#[derive(sqlx::FromRow)]
struct Domain {
    id: Uuid,
    ready: bool,
    open_tracking: bool,
    click_tracking: bool,
}

async fn authorize_sender(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    name: &str,
    domain: Option<&Domain>,
    sandbox: bool,
) -> Result<()> {
    let unverified = || {
        ApiError::forbidden(
            "validation_error",
            format!("Sender domain {name} is not verified for sending"),
        )
    };
    let domain = domain.ok_or_else(unverified)?;
    if !principal.can_send_from(domain.id) {
        return Err(ApiError::forbidden(
            "validation_error",
            "API key is scoped to another domain",
        ));
    }
    if !domain.ready {
        return Err(unverified().code("domain_unverified"));
    }
    if !sandbox {
        let admission = admit(tx, principal, None, true).await?;
        routes::resolve(app, tx, principal.tenant, domain.id, &admission).await?;
    }
    Ok(())
}

fn sender_check(outcome: Result<()>, sandbox: bool) -> Result<Check> {
    let error = match outcome {
        Ok(()) if sandbox => {
            let message = "Sender ownership and sandbox transport requirements pass.";
            return Ok(verdict("sender", Status::Pass, message, "/domains"));
        }
        Ok(()) => {
            let message = "The From address belongs to your verified domain.";
            return Ok(verdict("sender", Status::Pass, message, "/domains"));
        }
        Err(error) if error.is_internal() => return Err(error),
        Err(error) => error,
    };
    let code = error
        .code
        .or(Some(error.name).filter(|name| *name != "validation_error"));
    let message = if code == Some("sender_not_ready") {
        "The DNS records of your sending domain need a new check. Open the domain and verify it again.".into()
    } else {
        error.message
    };
    Ok(Check {
        code,
        ..verdict("sender", Status::Blocked, message, "/domains")
    })
}

fn approval_check(state: Option<&str>, marketing: bool, sandbox: bool) -> Check {
    let (status, message) = match state {
        _ if sandbox => (
            Status::Warning,
            "Mailpit sandbox: messages stay local. This does not prove real deliverability.",
        ),
        Some("approved") if marketing => {
            (Status::Pass, "Your workspace is approved for campaigns.")
        }
        Some("suspended") => (
            Status::Blocked,
            "Sending is paused for your workspace. Contact the platform team.",
        ),
        _ => (
            Status::Blocked,
            "The platform team still has to approve your workspace for campaigns.",
        ),
    };
    verdict("approval", status, message, "/emails")
}

async fn content_check(tx: &mut Tx, saved: &Saved) -> Result<Check> {
    let broadcast = &saved.broadcast;
    let template = format!("/templates/{}", broadcast.template_id);
    let definitions = Definitions::load(tx).await?;
    let previews: Result<Vec<Preview>> = saved
        .versions()
        .iter()
        .map(|(_, content)| sample_email(content, &definitions, "test@example.test"))
        .collect();
    let rendered = match previews {
        Ok(previews) => check_rendering(tx, broadcast).await.map(|()| previews),
        Err(error) => Err(error),
    };
    let previews = match rendered {
        Ok(previews) => previews,
        Err(error) if error.is_internal() => return Err(error),
        Err(error) => return Ok(verdict("content", Status::Blocked, error.message, template)),
    };
    let missing = previews
        .iter()
        .map(|preview| preview.missing_variable_count)
        .max()
        .unwrap_or_default();
    let has_text = previews
        .iter()
        .all(|preview| preview.text.as_ref().is_some_and(|text| !text.is_empty()));
    let (status, message) = if missing > 0 {
        let message = format!(
            "{missing} personal details have no fallback, so they stay empty for contacts without them."
        );
        (Status::Warning, message)
    } else if !has_text {
        let message = "The email is valid. Adding a plain-text version helps some mail apps.";
        (Status::Warning, message.into())
    } else {
        let message = "The email is valid and has an unsubscribe link.";
        (Status::Pass, message.into())
    };
    let href = format!("{template}?version={}", broadcast.template_version);
    Ok(verdict("content", status, message, href))
}

fn tracking_check(domain: &Domain, metric: Option<&str>) -> Check {
    let off: Vec<&str> = [
        ("open", domain.open_tracking),
        ("click", domain.click_tracking),
    ]
    .into_iter()
    .filter(|(_, tracked)| !tracked)
    .map(|(name, _)| name)
    .collect();
    let (status, message) = match metric.filter(|metric| off.contains(metric)) {
        Some(metric) => (
            Status::Blocked,
            format!(
                "The A/B test picks its winner by {metric}s, but {metric} tracking is off for this sending domain."
            ),
        ),
        None if off.is_empty() => (Status::Pass, "Opens and clicks are tracked.".into()),
        None => (
            Status::Warning,
            format!(
                "Results will not show {}s: tracking is off for this sending domain.",
                off.join("s or ")
            ),
        ),
    };
    verdict(
        "tracking",
        status,
        message,
        format!("/domains/{}", domain.id),
    )
}

fn now(after: Duration) -> String {
    (Utc::now() + after).to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub async fn check(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let saved = Saved::find(&app, &mut tx, &principal, id).await?;
    let (broadcast, sandbox) = (&saved.broadcast, saved.sandbox);
    let policy = load_policy(&mut tx, principal.tenant).await?;
    let limit = |limit: fn(&flare_delivery::policy::SendingPolicy) -> i32| {
        policy.as_ref().map(limit).unwrap_or_default()
    };
    let (daily, per_minute) = (
        limit(|policy| policy.daily_limit),
        limit(|policy| policy.per_minute_limit),
    );
    let used = recipients_used(&mut tx, principal.tenant).await?;
    let remaining = (i64::from(daily) - used).max(0);
    let allowed = principal.can(Action::Write);
    let mut checks = vec![verdict(
        "permission",
        if allowed {
            Status::Pass
        } else {
            Status::Blocked
        },
        if allowed {
            "You are allowed to send campaigns."
        } else {
            "Your role is view-only. Ask an owner or admin to send this campaign."
        },
        "/settings",
    )];
    checks.push(approval_check(
        policy.as_ref().map(|policy| policy.state.as_str()),
        policy
            .as_ref()
            .is_some_and(|policy| policy.marketing_enabled),
        sandbox,
    ));
    let name = saved.domain()?;
    let domain: Option<Domain> = sqlx::query_as(
        "select id, status = 'verified' and sending as ready, open_tracking, click_tracking
         from domains where name = $1",
    )
    .bind(&name)
    .fetch_optional(&mut *tx)
    .await?;
    let authorized =
        authorize_sender(&app, &mut tx, &principal, &name, domain.as_ref(), sandbox).await;
    checks.push(sender_check(authorized, sandbox)?);
    checks.push(content_check(&mut tx, &saved).await?);
    if let Some(domain) = &domain {
        let metric = broadcast.winner_metric.map(|metric| metric.as_str());
        checks.push(tracking_check(domain, metric));
    }
    let frozen = broadcast.status != "draft" && !broadcast.audience_pending;
    let audience: Option<Audience> = match summary(&mut tx, broadcast, frozen).await {
        Ok(audience) => {
            let (eligible, total) = (audience.eligible, audience.total);
            let people = if eligible == 1 {
                "person gets"
            } else {
                "people get"
            };
            checks.push(verdict(
                "audience",
                if eligible > 0 { Status::Pass } else { Status::Blocked },
                format!(
                    "{eligible} {people} this email. {} left out: unsubscribed, blocked or deleted.",
                    total - eligible
                ),
                "/audience",
            ));
            Some(audience)
        }
        Err(error) if error.is_internal() => return Err(error),
        Err(error) => {
            checks.push(verdict(
                "audience",
                Status::Blocked,
                error.message,
                "/audience",
            ));
            None
        }
    };
    let eligible = audience.as_ref().map_or(0, |audience| audience.eligible);
    checks.push(if sandbox {
        let message = "Isolated sandbox tests do not consume real sending allowance.";
        verdict("quota", Status::Pass, message, "/emails")
    } else {
        let status = match remaining {
            0 => Status::Blocked,
            _ if remaining < eligible => Status::Warning,
            _ => Status::Pass,
        };
        let message =
            format!("You can send {remaining} more emails today, up to {per_minute} per minute.");
        verdict("quota", status, message, "/emails")
    });
    checks.push(match check_links(&app) {
        Ok(()) => verdict(
            "links",
            Status::Pass,
            "Unsubscribe links work.",
            "/settings",
        ),
        Err(error) => verdict("links", Status::Blocked, error.message, "/settings"),
    });
    let blocked = |check: &Check| check.status == Status::Blocked;
    Ok(Json(json!({
        "revision": saved.revision,
        "sandbox": sandbox,
        "checked_at": now(Duration::zero()),
        "audience": audience,
        "quota": {"remaining": remaining, "daily_limit": daily, "per_minute_limit": per_minute},
        "ready": !checks.iter().any(blocked),
        "can_test": !checks.iter().any(|check| blocked(check) && !OPTIONAL_FOR_TESTS.contains(&check.id)),
        "checks": checks,
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Test {
    sandbox: bool,
    revision: String,
    recipients: Vec<String>,
}

impl Test {
    fn checked(mut self) -> Result<Self> {
        let digit = |byte: u8| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte);
        if self.revision.len() != 64 || !self.revision.bytes().all(digit) {
            return refuse("The `revision` must be the one of the preflight answer.");
        }
        if !(1..=3).contains(&self.recipients.len()) {
            return refuse("Send a test to between 1 and 3 `recipients`.");
        }
        self.recipients = self
            .recipients
            .iter()
            .map(|address| input::strict_email(address).map_err(bad_request))
            .collect::<Result<_>>()?;
        let distinct: HashSet<&String> = self.recipients.iter().collect();
        if distinct.len() != self.recipients.len() {
            return refuse("Use distinct recipient addresses");
        }
        Ok(self)
    }
}

async fn replayed(
    tx: &mut Tx,
    principal: &Principal,
    key: &str,
    hash: &str,
) -> Result<Option<Value>> {
    let stored: Option<(String, Value)> = sqlx::query_as(
        "select body_hash, response from idempotency
         where operation = $1 and key = $2 and expires_at > now()",
    )
    .bind(OPERATION)
    .bind(key)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((stored_hash, response)) = stored else {
        return Ok(None);
    };
    if stored_hash != hash {
        return Err(ApiError::conflict(
            "invalid_idempotent_request",
            "Idempotency key was used with a different test",
        ));
    }
    if let Some(domain) = principal.domain_id {
        let foreign: bool = sqlx::query_scalar(
            "select exists(select 1 from jsonb_array_elements($1->'data') as sent
                where not exists(select 1 from messages where id = (sent->>'id')::uuid and domain_id = $2))",
        )
        .bind(&response)
        .bind(domain)
        .fetch_one(&mut **tx)
        .await?;
        if foreign {
            return Err(ApiError::forbidden(
                "restricted_api_key",
                "API key cannot access this test sender",
            ));
        }
    }
    Ok(Some(response))
}

async fn test_contacts(
    tx: &mut Tx,
    topic: Option<Uuid>,
    recipients: &[String],
) -> Result<Vec<Option<Uuid>>> {
    let mut contacts = Vec::new();
    for address in recipients {
        let contact: Option<(Uuid, bool, bool)> = sqlx::query_as(
            "select contacts.id, contacts.unsubscribed or contacts.deleted_at is not null,
                $2::uuid is null or coalesce((select coalesce(p.enabled, t.default_opt_in) from audience_topics t
                    left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = contacts.id
                    where t.id = $2), false)
             from contacts where contacts.email = $1 for share of contacts",
        )
        .bind(address)
        .bind(topic)
        .fetch_optional(&mut **tx)
        .await?;
        contacts.push(match contact {
            None => None,
            Some((_, true, _)) => {
                return Err(ApiError::validation(
                    "A test recipient has opted out or was deleted",
                ));
            }
            Some((_, _, false)) => {
                return Err(ApiError::validation(
                    "A test recipient has not opted into this topic",
                ));
            }
            Some((id, _, _)) => Some(id),
        });
    }
    Ok(contacts)
}

async fn accept(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    id: Uuid,
    body: &Test,
) -> Result<(Saved, Vec<Option<Uuid>>)> {
    let saved = Saved::find(app, tx, principal, id).await?;
    let domain: Option<Uuid> = sqlx::query_scalar("select id from domains where name = $1")
        .bind(saved.domain()?)
        .fetch_optional(&mut **tx)
        .await?;
    if !domain.is_some_and(|domain| principal.can_send_from(domain)) {
        return Err(ApiError::forbidden(
            "restricted_api_key",
            "API key cannot send from this domain",
        ));
    }
    if body.sandbox != saved.sandbox {
        return Err(ApiError::conflict(
            "validation_error",
            "Delivery mode changed; refresh the checklist before sending a test",
        ));
    }
    if body.revision != saved.revision {
        return Err(ApiError::conflict(
            "validation_error",
            "Campaign changed; refresh the checklist before sending a test",
        ));
    }
    let contacts = test_contacts(tx, saved.broadcast.topic_id, &body.recipients).await?;
    Ok((saved, contacts))
}

fn with_notice(html: &str) -> String {
    let at = BODY.find(html).map_or(0, |tag| tag.end());
    format!("{}{NOTICE}{}", &html[..at], &html[at..])
}

fn test_request(saved: &Saved, to: &str, version: &str, email: Preview) -> Value {
    let id = saved.broadcast.id;
    let mut request = json!({
        "from": saved.broadcast.sender,
        "to": [to],
        "subject": format!("[TEST{version}] {}", email.subject),
        "html": with_notice(&email.html),
        "traffic_class": "marketing",
        "tags": [{"name": "campaign_test", "value": id}],
        "headers": {"X-Campaign-Test": id},
    });
    if let Some(text) = email.text {
        request["text"] = json!(format!(
            "Flare test email. Preference links are disabled.\n\n{text}"
        ));
    }
    request
}

pub async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    headers: HeaderMap,
    Body(body): Body<Test>,
) -> Result<(StatusCode, Json<Value>)> {
    let body = body.checked()?;
    let Some(key) = header_key(&headers)? else {
        return refuse("Send an `Idempotency-Key` header with every test.");
    };
    let hash = sha256_hex(plain::canonical(&json!({
        "id": id, "sandbox": body.sandbox, "revision": body.revision, "recipients": body.recipients,
    })));
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    if let Some(response) = replayed(&mut tx, &principal, key, &hash).await? {
        return Ok((StatusCode::CREATED, Json(response)));
    }
    let (saved, contacts) = accept(&app, &mut tx, &principal, id, &body).await?;
    let definitions = Definitions::load(&mut tx).await?;
    tx.commit().await?;
    let mut prepared = Vec::new();
    for (address, contact) in body.recipients.iter().zip(&contacts) {
        for (version, content) in saved.versions() {
            let email = sample_email(&content, &definitions, address)?;
            let submission = Submission {
                campaign: contact.map(|contact_id| Campaign {
                    broadcast_id: None,
                    automation_run_id: None,
                    contact_id,
                    topic_id: saved.broadcast.topic_id,
                }),
                ..Submission::default()
            };
            let request = test_request(&saved, address, &version, email);
            prepared.push(prepare(&app, &principal, vec![request], submission).await?);
        }
    }
    let mut tx = app.tenant(tenant).await?;
    lock_policy(&mut tx, tenant).await?;
    let lock = format!(
        "{}/{}/{OPERATION}/{key}",
        tenant.org_id, tenant.environment_id
    );
    advisory_lock(&mut tx, &lock).await?;
    sqlx::query(
        "delete from idempotency where operation = $1 and key = $2 and expires_at <= now()",
    )
    .bind(OPERATION)
    .bind(key)
    .execute(&mut *tx)
    .await?;
    if let Some(response) = replayed(&mut tx, &principal, key, &hash).await? {
        return Ok((StatusCode::CREATED, Json(response)));
    }
    if accept(&app, &mut tx, &principal, id, &body).await?.1 != contacts {
        return Err(ApiError::conflict(
            "validation_error",
            "The contacts of this test changed; send the test again",
        ));
    }
    let mut messages: Vec<Uuid> = Vec::new();
    for prepared in prepared {
        let outcome = commit(&app, &mut tx, &principal, prepared).await?;
        messages.extend(outcome.data.iter().map(|accepted| accepted.id));
    }
    let data: Value = sqlx::query_scalar(
        "select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'status', m.status) order by position), '[]')
         from unnest($1::uuid[]) with ordinality as sent(id, position) join messages m on m.id = sent.id",
    )
    .bind(&messages)
    .fetch_one(&mut *tx)
    .await?;
    let version = saved.broadcast.template_version;
    let response = json!({
        "data": data,
        "sandbox": saved.sandbox,
        "template_version": version,
        "revision": saved.revision,
        "replay_until": now(Duration::hours(24)),
    });
    sqlx::query(
        "insert into idempotency(org_id, environment_id, operation, key, body_hash, response)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(OPERATION)
    .bind(key)
    .bind(&hash)
    .bind(&response)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "broadcast.test_accepted",
        id,
        json!({"message_ids": messages, "template_version": version}),
    )
    .await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(response)))
}

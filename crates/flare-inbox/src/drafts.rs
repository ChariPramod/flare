use crate::{
    compose::{self, Outgoing, check_subject, custom_headers, has_body, prefixed},
    events::{self, Source},
    inboxes::{self, Inbox},
    input::{Segments, addresses, check_addresses, nullable},
    people,
    reply_text::{first_words, plain_text},
    thread_emails,
    threading::Placement,
    threads,
};
use anyhow::{Context, ensure};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result, Tenant,
    db::Tx,
    extract::parse_value,
    http::SafeRequest,
    idempotency::{self, Claim, Request},
    page::{Cursor, PageQuery},
};
use flare_delivery::{Submission, prepare};
use flare_mail::mime::{File, guess_content_type};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use std::{collections::HashMap, time::Duration};
use uuid::Uuid;

const MAX_RECIPIENTS: usize = 50;
const MAX_BODY: usize = 2_000_000;
const MAX_FILE_FIELD: usize = 255;
pub const MAX_FILES: usize = 100;
const DOWNLOAD_TIME: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Draft {
    pub id: Uuid,
    pub inbox_id: Uuid,
    pub thread_id: Option<Uuid>,
    pub reply_to_email_id: Option<Uuid>,
    pub to_addresses: Vec<String>,
    pub cc_addresses: Vec<String>,
    pub bcc_addresses: Vec<String>,
    pub subject: Option<String>,
    pub html: Option<String>,
    pub text_body: Option<String>,
    pub author: String,
    pub needs_approval: bool,
    pub created_by: Uuid,
    pub email_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const COLUMNS: &str = "select id, inbox_id, thread_id, reply_to_email_id, to_addresses, cc_addresses,
    bcc_addresses, subject, html, text_body, author, needs_approval, created_by, email_id, created_at,
    updated_at from inbox_drafts where true";

const PREVIEW_COLUMNS: &str =
    "select id, inbox_id, thread_id, reply_to_email_id, to_addresses, cc_addresses,
    bcc_addresses, subject, left(html, 20000) as html, left(text_body, 20000) as text_body, author,
    needs_approval, created_by, email_id, created_at, updated_at from inbox_drafts where true";

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct FileInfo {
    #[serde(skip_serializing)]
    draft_id: Uuid,
    pub id: Uuid,
    filename: String,
    content_type: String,
    size: i32,
}

#[derive(Debug, Deserialize)]
pub struct FileInput {
    filename: String,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default, alias = "contentType")]
    content_type: Option<String>,
    #[serde(default, alias = "contentId")]
    content_id: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Fields {
    #[serde(default, deserialize_with = "addresses")]
    pub to: Option<Vec<String>>,
    #[serde(default, deserialize_with = "addresses")]
    pub cc: Option<Vec<String>>,
    #[serde(default, deserialize_with = "addresses")]
    pub bcc: Option<Vec<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub subject: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub html: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub text: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    pub attachments: Option<Option<Vec<FileInput>>>,
}

#[derive(Debug, Deserialize)]
struct Create {
    #[serde(default)]
    thread_id: Option<Uuid>,
    #[serde(default)]
    reply_to_email_id: Option<Uuid>,
    #[serde(flatten)]
    fields: Fields,
}

#[derive(Debug, Default, Deserialize)]
struct Send {
    #[serde(default)]
    headers: Option<Map<String, Value>>,
}

#[derive(Debug, Default)]
pub struct New {
    pub reply_to: Option<(Uuid, Uuid)>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: Option<String>,
    pub html: Option<String>,
    pub text: Option<String>,
    pub by_agent: bool,
    pub needs_approval: bool,
}

impl Fields {
    fn is_untouched(&self) -> bool {
        self.to.is_none()
            && self.cc.is_none()
            && self.bcc.is_none()
            && self.subject.is_none()
            && self.html.is_none()
            && self.text.is_none()
            && self.attachments.is_none()
    }

    pub fn check(&self) -> Result<()> {
        for (field, values) in [("to", &self.to), ("cc", &self.cc), ("bcc", &self.bcc)] {
            check_addresses(field, values.as_deref().unwrap_or_default())?;
        }
        if let Some(Some(subject)) = &self.subject {
            check_subject(subject)?;
        }
        for (field, body) in [("html", &self.html), ("text", &self.text)] {
            if body.iter().flatten().any(|body| body.len() > MAX_BODY) {
                return Err(ApiError::validation(format!(
                    "The `{field}` can have at most {MAX_BODY} bytes."
                )));
            }
        }
        Ok(())
    }

    pub async fn take_files(&mut self, app: &App) -> Result<Option<Vec<File>>> {
        match self.attachments.take() {
            None => Ok(None),
            Some(files) => load_files(app, files.unwrap_or_default()).await.map(Some),
        }
    }
}

impl Draft {
    fn kind(&self) -> &'static str {
        if self.thread_id.is_some() {
            "reply"
        } else {
            "standalone"
        }
    }

    fn view(&self, files: &[FileInfo]) -> Value {
        json!({
            "object": "inbox_draft",
            "id": self.id,
            "type": self.kind(),
            "to": self.to_addresses,
            "cc": self.cc_addresses,
            "bcc": self.bcc_addresses,
            "subject": self.subject,
            "thread_id": self.thread_id,
            "reply_to_email_id": self.reply_to_email_id,
            "email_id": self.email_id,
            "author": self.author,
            "needs_approval": self.needs_approval,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "attachments": files,
        })
    }

    fn list_item(&self, files: &[FileInfo]) -> Value {
        json!({
            "id": self.id,
            "type": self.kind(),
            "to": self.to_addresses,
            "cc": self.cc_addresses,
            "bcc": self.bcc_addresses,
            "subject": self.subject,
            "snippet": self.snippet(),
            "thread_id": self.thread_id,
            "reply_to_email_id": self.reply_to_email_id,
            "author": self.author,
            "needs_approval": self.needs_approval,
            "updated_at": self.updated_at,
            "attachments": files,
        })
    }

    fn snippet(&self) -> Option<String> {
        let text = plain_text(self.text_body.as_deref(), self.html.as_deref())?;
        let snippet = first_words(&text);
        (!snippet.is_empty()).then_some(snippet)
    }

    pub fn require_unsent(&self) -> Result<()> {
        if self.email_id.is_some() {
            return Err(ApiError::conflict(
                "validation_error",
                "This draft was already sent.",
            ));
        }
        Ok(())
    }

    fn check_content(&self, has_files: bool) -> Result<()> {
        let recipients =
            self.to_addresses.len() + self.cc_addresses.len() + self.bcc_addresses.len();
        if recipients > MAX_RECIPIENTS {
            return Err(ApiError::validation(
                "A draft can have at most 50 recipients across `to`, `cc` and `bcc`.",
            ));
        }
        let filled = [&self.subject, &self.html, &self.text_body]
            .into_iter()
            .flatten()
            .any(|value| !value.is_empty());
        if recipients == 0 && !filled && !has_files {
            return Err(ApiError::validation(
                "At least one of `to`, `cc`, `bcc`, `subject`, `text`, `html` or `attachments` must be non-empty.",
            ));
        }
        Ok(())
    }
}

fn invalid_file(message: String) -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_attachment",
        message,
    )
}

pub fn too_many_files() -> ApiError {
    ApiError::validation("A draft can have at most 100 files.")
}

pub fn files_too_large(app: &App) -> ApiError {
    invalid_file(format!(
        "The files of a draft must total at most {} bytes.",
        app.config.attachment_max_bytes
    ))
}

fn single_line(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= MAX_FILE_FIELD && !value.contains(char::is_control)
}

fn is_mime_type(value: &str) -> bool {
    let token = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"!#$&-^_.+".contains(&byte))
    };
    let essence = value.split(';').next().unwrap_or_default().trim();
    single_line(value)
        && essence
            .split_once('/')
            .is_some_and(|(kind, subtype)| token(kind) && token(subtype))
}

pub async fn load_files(app: &App, inputs: Vec<FileInput>) -> Result<Vec<File>> {
    if inputs.len() > MAX_FILES {
        return Err(too_many_files());
    }
    tokio::time::timeout(DOWNLOAD_TIME, async {
        let mut remaining = app.config.attachment_max_bytes;
        let mut files = Vec::with_capacity(inputs.len());
        for (index, input) in inputs.into_iter().enumerate() {
            let file = load_file(app, index, input, remaining).await?;
            remaining = remaining
                .checked_sub(file.content.len())
                .ok_or_else(|| files_too_large(app))?;
            files.push(file);
        }
        Ok(files)
    })
    .await
    .map_err(|_| invalid_file("Downloading the attachments took more than 20 seconds.".into()))?
}

async fn load_file(app: &App, index: usize, input: FileInput, limit: usize) -> Result<File> {
    let invalid = |message: &str| invalid_file(format!("Attachment {index}: {message}"));
    if input.content_id.is_some() {
        return Err(invalid("a draft attachment cannot use `content_id`."));
    }
    if !single_line(&input.filename) {
        return Err(invalid("the `filename` is missing or invalid."));
    }
    let (content, downloaded_type) = match (&input.content, &input.path) {
        (Some(content), _) => {
            let content = STANDARD
                .decode(content.trim())
                .map_err(|_| invalid("the `content` is not valid base64."))?;
            (Bytes::from(content), None)
        }
        (None, Some(path)) => download(app, path, limit)
            .await
            .map_err(|error| invalid(&format!("{error:#}.")))?,
        (None, None) => return Err(invalid("provide `content` or `path`.")),
    };
    if content.is_empty() {
        return Err(invalid("the file is empty."));
    }
    let content_type = match (input.content_type, downloaded_type) {
        (Some(given), _) if !is_mime_type(&given) => {
            return Err(invalid("the `content_type` is not a valid MIME type."));
        }
        (Some(given), _) => given,
        (None, Some(found)) if is_mime_type(&found) => found,
        (None, _) => guess_content_type(&input.filename),
    };
    Ok(File {
        filename: input.filename,
        content_type,
        content_id: None,
        content,
    })
}

async fn download(app: &App, path: &str, limit: usize) -> anyhow::Result<(Bytes, Option<String>)> {
    let response = app
        .http
        .send(SafeRequest {
            method: Method::GET,
            url: path.parse().context("the URL is invalid")?,
            headers: HeaderMap::new(),
            body: Bytes::new(),
            timeout: DOWNLOAD_TIME,
            max_response_bytes: limit,
            truncate: false,
        })
        .await?;
    ensure!(
        response.status == 200,
        "the URL answered with status {}",
        response.status
    );
    let content_type = response
        .headers
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    Ok((response.body, content_type))
}

pub async fn files(tx: &mut Tx, drafts: &[Uuid]) -> sqlx::Result<Vec<FileInfo>> {
    sqlx::query_as(
        "select draft_id, id, filename, content_type, size from inbox_draft_files
         where draft_id = any($1) order by created_at, id",
    )
    .bind(drafts)
    .fetch_all(&mut **tx)
    .await
}

async fn store_files(
    tx: &mut Tx,
    tenant: Tenant,
    draft_id: Uuid,
    files: &[File],
) -> sqlx::Result<()> {
    sqlx::query("delete from inbox_draft_files where draft_id = $1")
        .bind(draft_id)
        .execute(&mut **tx)
        .await?;
    insert_files(tx, tenant, draft_id, files).await
}

pub async fn insert_files(
    tx: &mut Tx,
    tenant: Tenant,
    draft_id: Uuid,
    files: &[File],
) -> sqlx::Result<()> {
    for file in files {
        sqlx::query(
            "insert into inbox_draft_files(org_id, environment_id, draft_id, filename, content_type, size, content)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(draft_id)
        .bind(&file.filename)
        .bind(&file.content_type)
        .bind(file.content.len() as i32)
        .bind(&file.content[..])
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

pub async fn describe(tx: &mut Tx, draft: &Draft) -> sqlx::Result<Value> {
    Ok(draft.view(&files(tx, &[draft.id]).await?))
}

fn unknown_draft() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "Draft not found.")
}

pub async fn find(tx: &mut Tx, inbox_id: Uuid, id: Uuid, lock: bool) -> Result<Draft> {
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" and inbox_id = ").push_bind(inbox_id);
    query.push(" and id = ").push_bind(id);
    if lock {
        query.push(" for update");
    }
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(unknown_draft)
}

pub async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    inbox_id: Uuid,
    new: New,
    files: &[File],
) -> Result<Option<Draft>> {
    let tenant = principal.tenant;
    let (thread_id, email_id) = new.reply_to.unzip();
    let draft: Option<Draft> = sqlx::query_as(
        "insert into inbox_drafts(org_id, environment_id, inbox_id, thread_id, reply_to_email_id,
            to_addresses, cc_addresses, bcc_addresses, subject, html, text_body, author, needs_approval,
            created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         on conflict (inbox_id, reply_to_email_id) where email_id is null do nothing
         returning id, inbox_id, thread_id, reply_to_email_id, to_addresses, cc_addresses, bcc_addresses,
            subject, html, text_body, author, needs_approval, created_by, email_id, created_at, updated_at",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(inbox_id)
    .bind(thread_id)
    .bind(email_id)
    .bind(new.to)
    .bind(new.cc)
    .bind(new.bcc)
    .bind(new.subject)
    .bind(new.html)
    .bind(new.text)
    .bind(if new.by_agent { "agent" } else { "user" })
    .bind(new.needs_approval)
    .bind(principal.actor_id())
    .fetch_optional(&mut **tx)
    .await?;
    let Some(draft) = draft else {
        return Ok(None);
    };
    draft.check_content(!files.is_empty())?;
    store_files(tx, tenant, draft.id, files).await?;
    let source = if new.by_agent {
        Source::Agent
    } else {
        Source::of(principal)
    };
    events::draft(tx, tenant, "inbox.draft.created", source, &draft).await?;
    if let Some(thread_id) = draft.thread_id {
        threads::touch(tx, principal, thread_id).await?;
    }
    Ok(Some(draft))
}

async fn replace_files(
    tx: &mut Tx,
    principal: &Principal,
    inbox_id: Uuid,
    email_id: Uuid,
    files: Option<Vec<File>>,
) -> Result<Draft> {
    let mut query = QueryBuilder::new(COLUMNS);
    query
        .push(" and email_id is null and inbox_id = ")
        .push_bind(inbox_id);
    query.push(" and reply_to_email_id = ").push_bind(email_id);
    query.push(" for update");
    let draft: Draft = query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(changed)?;
    let Some(files) = files else {
        return Ok(draft);
    };
    draft.check_content(!files.is_empty())?;
    store_files(tx, principal.tenant, draft.id, &files).await?;
    let draft = touch(tx, &draft).await?;
    let source = Source::of(principal);
    events::draft(tx, principal.tenant, "inbox.draft.updated", source, &draft).await?;
    Ok(draft)
}

pub async fn touch(tx: &mut Tx, draft: &Draft) -> sqlx::Result<Draft> {
    sqlx::query_as(
        "update inbox_drafts set to_addresses = $2, cc_addresses = $3, bcc_addresses = $4, subject = $5,
            html = $6, text_body = $7, updated_at = clock_timestamp() where id = $1
         returning id, inbox_id, thread_id, reply_to_email_id, to_addresses, cc_addresses, bcc_addresses,
            subject, html, text_body, author, needs_approval, created_by, email_id, created_at, updated_at",
    )
    .bind(draft.id)
    .bind(&draft.to_addresses)
    .bind(&draft.cc_addresses)
    .bind(&draft.bcc_addresses)
    .bind(&draft.subject)
    .bind(&draft.html)
    .bind(&draft.text_body)
    .fetch_one(&mut **tx)
    .await
}

fn changed() -> ApiError {
    ApiError::conflict(
        "validation_error",
        "This draft changed during the request. Read it again and retry.",
    )
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let mut create: Create = parse_value(body.clone())?;
    create.fields.check()?;
    let reply_to = match (create.thread_id, create.reply_to_email_id) {
        (Some(thread), Some(email)) => Some((thread, email)),
        (None, None) => None,
        _ => {
            return Err(ApiError::validation(
                "Send `thread_id` and `reply_to_email_id` together, or neither.",
            ));
        }
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    tx.commit().await?;
    let identity = json!({"inbox": inbox.id, "body": body});
    let claim =
        match idempotency::begin(&app, &principal, &headers, "inbox.draft.create", &identity)
            .await?
        {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let files = create.fields.take_files(&app).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut new = New {
        reply_to,
        cc: create.fields.cc.unwrap_or_default(),
        bcc: create.fields.bcc.unwrap_or_default(),
        subject: create.fields.subject.flatten(),
        html: create.fields.html.flatten(),
        text: create.fields.text.flatten(),
        ..New::default()
    };
    match reply_to {
        Some(target) => {
            let default = reply_recipients(&app, &mut tx, &principal, &inbox, target).await?;
            new.to = create.fields.to.unwrap_or(default);
            if new.html.is_none() && new.text.is_none() {
                new.text = Some(String::new());
            }
        }
        None => new.to = create.fields.to.unwrap_or_default(),
    }
    let given = files.as_deref().unwrap_or_default();
    let (status, draft) = match insert(&mut tx, &principal, inbox.id, new, given).await? {
        Some(draft) => (StatusCode::CREATED, draft),
        None => {
            let (_, email_id) = reply_to.ok_or_else(changed)?;
            let draft = replace_files(&mut tx, &principal, inbox.id, email_id, files).await?;
            (StatusCode::OK, draft)
        }
    };
    let response = json!({"object": "inbox_draft", "id": draft.id});
    idempotency::finish(&mut tx, &principal, claim, status, &response).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((status, Json(response)).into_response())
}

pub async fn reply_recipients(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    inbox: &Inbox,
    (thread, email): (Uuid, Uuid),
) -> Result<Vec<String>> {
    let email = thread_emails::find(tx, inbox.id, thread, email).await?;
    let original = compose::original(app, tx, principal, inbox, &email, false).await?;
    Ok(original.to)
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    thread_id: Option<Uuid>,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Params(query): Params<ListQuery>,
) -> Result<Json<Listing<Value>>> {
    let thread_id = query.thread_id;
    let page = Page::try_from(PageQuery {
        limit: query.limit,
        after: query.after,
        before: query.before,
    })?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let (cursor, comparison, direction) = match page.cursor {
        Cursor::Start => (None, "<", "desc"),
        Cursor::After(id) => (Some(id), "<", "desc"),
        Cursor::Before(id) => (Some(id), ">", "asc"),
    };
    let mut query = QueryBuilder::new(PREVIEW_COLUMNS);
    query
        .push(" and email_id is null and inbox_id = ")
        .push_bind(inbox.id);
    if let Some(thread_id) = thread_id {
        query.push(" and thread_id = ").push_bind(thread_id);
    }
    if let Some(id) = cursor {
        let draft = find(&mut tx, inbox.id, id, false).await?;
        if draft.email_id.is_some() {
            return Err(unknown_draft());
        }
        query.push(" and (updated_at, id) ").push(comparison);
        query
            .push(" (")
            .push_bind(draft.updated_at)
            .push(", ")
            .push_bind(id);
        query.push(")");
    }
    query.push(" order by updated_at ").push(direction);
    query.push(", id ").push(direction);
    query.push(" limit ").push_bind(page.limit + 1);
    let rows: Vec<Draft> = query.build_query_as().fetch_all(&mut *tx).await?;
    let listing = page.finish(rows);
    let ids: Vec<Uuid> = listing.data.iter().map(|draft| draft.id).collect();
    let mut stored: HashMap<Uuid, Vec<FileInfo>> = HashMap::new();
    for file in files(&mut tx, &ids).await? {
        stored.entry(file.draft_id).or_default().push(file);
    }
    let writers: Vec<Uuid> = listing.data.iter().map(|draft| draft.created_by).collect();
    let authors = people::authors(&app, &mut tx, &writers).await?;
    tx.commit().await?;
    Ok(Json(listing.map(|draft| {
        let mut item = draft.list_item(&stored.remove(&draft.id).unwrap_or_default());
        item["created_by"] = json!(authors.get(&draft.created_by));
        item
    })))
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let draft = find(&mut tx, inbox.id, id, false).await?;
    let mut view = describe(&mut tx, &draft).await?;
    let authors = people::authors(&app, &mut tx, &[draft.created_by]).await?;
    tx.commit().await?;
    view["created_by"] = json!(authors.get(&draft.created_by));
    view["html"] = json!(draft.html);
    view["text"] = json!(draft.text_body);
    Ok(Json(view))
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
    Body(mut body): Body<Fields>,
) -> Result<Json<Value>> {
    if body.is_untouched() {
        return Err(ApiError::validation(
            "Provide at least one of `to`, `cc`, `bcc`, `subject`, `text`, `html` or `attachments`.",
        ));
    }
    body.check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let before = find(&mut tx, inbox.id, id, false).await?;
    before.require_unsent()?;
    tx.commit().await?;
    let new_files = body.take_files(&app).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut draft = find(&mut tx, inbox.id, id, true).await?;
    draft.require_unsent()?;
    if draft.updated_at != before.updated_at {
        return Err(changed());
    }
    draft.to_addresses = body.to.unwrap_or(draft.to_addresses);
    draft.cc_addresses = body.cc.unwrap_or(draft.cc_addresses);
    draft.bcc_addresses = body.bcc.unwrap_or(draft.bcc_addresses);
    draft.subject = body.subject.unwrap_or(draft.subject);
    if body.html.is_some() || body.text.is_some() {
        draft.html = body.html.flatten();
        draft.text_body = body.text.flatten();
    }
    let has_files = match &new_files {
        Some(files) => !files.is_empty(),
        None => !files(&mut tx, &[id]).await?.is_empty(),
    };
    draft.check_content(has_files)?;
    if let Some(files) = &new_files {
        store_files(&mut tx, principal.tenant, id, files).await?;
    }
    let draft = touch(&mut tx, &draft).await?;
    let source = Source::of(&principal);
    events::draft(
        &mut tx,
        principal.tenant,
        "inbox.draft.updated",
        source,
        &draft,
    )
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({"object": "inbox_draft", "id": id})))
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let draft = find(&mut tx, inbox.id, id, true).await?;
    draft.require_unsent()?;
    let source = Source::of(&principal);
    events::draft(
        &mut tx,
        principal.tenant,
        "inbox.draft.deleted",
        source,
        &draft,
    )
    .await?;
    sqlx::query("delete from inbox_drafts where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "inbox_draft", "id": id, "deleted": true}),
    ))
}

pub async fn send(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let options: Send = parse_value(body.clone())?;
    let extra = custom_headers(options.headers)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    tx.commit().await?;
    let identity = json!({"draft": id, "body": body});
    let claim = match idempotency::begin(&app, &principal, &headers, "inbox.draft.send", &identity)
        .await?
    {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let draft = find(&mut tx, inbox.id, id, false).await?;
    tx.commit().await?;
    draft.require_unsent()?;
    if draft.needs_approval && draft.created_by == principal.actor_id() {
        return Err(ApiError::forbidden(
            "approval_required",
            "This draft needs the approval of someone other than its author.",
        )
        .hint("Send it from the dashboard or with another API key, or turn on `auto_send` for the inbox agent."));
    }
    let source = Source::of(&principal);
    let response = deliver(&app, &principal, &inbox, &draft, extra, claim, source).await?;
    Ok(Json(response).into_response())
}

pub async fn deliver(
    app: &App,
    principal: &Principal,
    inbox: &Inbox,
    draft: &Draft,
    headers: Map<String, Value>,
    claim: Option<Claim>,
    source: Source,
) -> Result<Value> {
    let request = request(app, principal, inbox, draft, headers).await?;
    let prepared = prepare(app, principal, vec![request], Submission::default()).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let current = find(&mut tx, inbox.id, draft.id, true).await?;
    current.require_unsent()?;
    if current.updated_at != draft.updated_at {
        return Err(changed());
    }
    let placement = draft
        .thread_id
        .map_or(Placement::NewThread, Placement::Thread);
    let email = compose::send(
        app, &mut tx, principal, inbox.id, prepared, placement, source,
    )
    .await?;
    threads::touch(&mut tx, principal, email.thread_id).await?;
    sqlx::query("update inbox_drafts set email_id = $2, needs_approval = false, updated_at = clock_timestamp() where id = $1")
        .bind(draft.id)
        .bind(email.id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update inbox_draft_files set content = null where draft_id = $1")
        .bind(draft.id)
        .execute(&mut *tx)
        .await?;
    let sent = find(&mut tx, inbox.id, draft.id, false).await?;
    events::draft_sent(&mut tx, principal.tenant, source, &sent, &email).await?;
    let response = json!({"id": email.id});
    idempotency::finish(&mut tx, principal, claim, StatusCode::OK, &response).await?;
    tx.commit().await?;
    compose::announce(app);
    Ok(response)
}

async fn request(
    app: &App,
    principal: &Principal,
    inbox: &Inbox,
    draft: &Draft,
    mut headers: Map<String, Value>,
) -> Result<Value> {
    if draft.to_addresses.is_empty() {
        return Err(ApiError::validation(
            "The draft needs at least one `to` recipient before it can be sent.",
        ));
    }
    if !has_body(draft.html.as_deref(), draft.text_body.as_deref()) {
        return Err(ApiError::validation(
            "The draft needs `html` or `text` before it can be sent.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let mut subject = draft.subject.clone().unwrap_or_default();
    if let Some((thread, email)) = draft.thread_id.zip(draft.reply_to_email_id) {
        if subject.trim().is_empty() {
            let thread_subject = compose::thread_subject(&mut tx, inbox.id, thread).await?;
            subject = prefixed("Re:", thread_subject.as_deref());
        }
        let email = thread_emails::find(&mut tx, inbox.id, thread, email).await?;
        compose::original(app, &mut tx, principal, inbox, &email, false)
            .await?
            .thread_headers(&mut headers);
    } else if subject.trim().is_empty() {
        return Err(ApiError::validation(
            "The draft needs a `subject` before it can be sent.",
        ));
    }
    let stored: Vec<(String, String, Option<Vec<u8>>)> = sqlx::query_as(
        "select filename, content_type, content from inbox_draft_files where draft_id = $1
         order by created_at, id",
    )
    .bind(draft.id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let filled = |body: &Option<String>| body.clone().filter(|body| !body.trim().is_empty());
    Ok(Outgoing {
        from: inbox.sender(),
        to: draft.to_addresses.clone(),
        cc: draft.cc_addresses.clone(),
        bcc: draft.bcc_addresses.clone(),
        subject,
        html: filled(&draft.html),
        text: filled(&draft.text_body),
        attachments: stored
            .into_iter()
            .map(|(filename, content_type, content)| {
                json!({
                    "filename": filename,
                    "content_type": content_type,
                    "content": STANDARD.encode(content.unwrap_or_default()),
                })
            })
            .collect(),
        headers,
    }
    .request())
}

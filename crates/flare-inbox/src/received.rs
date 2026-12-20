use crate::{
    files::{self, Download, File},
    input::{Segments, list as values, period},
    limits::Limits,
    message::{self, decoded_headers},
    reply_text::new_text,
};
use axum::{Json, extract::State};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Page, Params, Principal, Result,
    db::Tx,
    page::{Cursor, PageQuery},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Received {
    pub id: Uuid,
    pub mail_from: String,
    pub rcpt_to: String,
    pub subject: Option<String>,
    pub headers: Option<Value>,
    pub body_key: Option<String>,
    pub status: String,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub sender_address: Option<String>,
    pub sender_name: Option<String>,
    pub to_addresses: Vec<String>,
    pub cc_addresses: Vec<String>,
    pub reply_to_addresses: Vec<String>,
    pub received_for: Vec<String>,
    pub message_id: Option<String>,
    pub reference_ids: Vec<String>,
    pub authentication: Option<Value>,
    pub spam: Option<Value>,
    pub automated: bool,
    pub simulated: bool,
}

const COLUMNS: &str = "select id, mail_from, rcpt_to, subject, headers, body_key, status, error, created_at, sender_address, sender_name, to_addresses, cc_addresses, reply_to_addresses,
    received_for, message_id, reference_ids, authentication, spam, automated, simulated
    from inbound_messages where true";

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct Attachment {
    pub id: Uuid,
    #[serde(skip_serializing)]
    pub inbound_id: Uuid,
    pub filename: String,
    pub size: i32,
    pub content_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_id: Option<String>,
    pub content_disposition: Option<String>,
    #[serde(skip_serializing)]
    pub object_key: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct Content {
    pub html: String,
    pub text: String,
    #[serde(default)]
    pub reply_to: Vec<String>,
}

impl Content {
    pub fn html(&self) -> Option<&str> {
        (!self.html.is_empty()).then_some(self.html.as_str())
    }

    pub fn text(&self) -> Option<&str> {
        (!self.text.is_empty()).then_some(self.text.as_str())
    }

    pub fn reply_text(&self) -> Option<String> {
        new_text(self.text(), self.html())
    }
}

impl Received {
    fn recover(mut self, limits: &Limits) -> Self {
        if self.sender_address.is_some() || self.status != "parsed" {
            return self;
        }
        let lines: Vec<&str> = self
            .headers
            .iter()
            .filter_map(Value::as_array)
            .flatten()
            .filter_map(|header| header["line"].as_str())
            .collect();
        let raw = format!("{}\r\n\r\n", lines.join("\r\n"));
        if let Ok(parsed) = message::parse(raw.as_bytes(), limits) {
            self.sender_address = parsed.sender_address;
            self.sender_name = parsed.sender_name;
            self.to_addresses = parsed.to;
            self.cc_addresses = parsed.cc;
            self.reply_to_addresses = parsed.reply_to;
            self.received_for = parsed.received_for;
            self.message_id = parsed.message_id;
            self.reference_ids = parsed.references;
        }
        self
    }

    pub fn sender(&self) -> &str {
        self.sender_address.as_deref().unwrap_or(&self.mail_from)
    }

    fn overview(&self, attachments: &[Attachment]) -> Value {
        json!({
            "id": self.id,
            "to": [self.rcpt_to],
            "from": self.sender(),
            "subject": self.subject,
            "message_id": self.message_id,
            "bcc": [],
            "cc": self.cc_addresses,
            "reply_to": self.reply_to_addresses,
            "created_at": self.created_at,
            "attachments": attachments,
            "status": self.status,
            "spam": self.spam,
        })
    }
}

pub async fn load(app: &App, tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<Received> {
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" and id = ").push_bind(id);
    if let Some(domain_id) = principal.domain_id {
        query.push(" and domain_id = ").push_bind(domain_id);
    }
    let row: Option<Received> = query.build_query_as().fetch_optional(&mut **tx).await?;
    row.map(|row| row.recover(&Limits::load(&app.config)))
        .ok_or_else(|| ApiError::not_found("Email"))
}

pub async fn attachments(tx: &mut Tx, ids: &[Uuid]) -> sqlx::Result<Vec<Attachment>> {
    sqlx::query_as(
        "select id, inbound_id, filename, size, content_type, content_id, content_disposition, object_key
         from inbound_attachments where inbound_id = any($1) order by created_at, id",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await
}

pub async fn content(app: &App, body_key: Option<&str>) -> Result<Content> {
    let Some(key) = body_key else {
        return Ok(Content::default());
    };
    let limit = Limits::load(&app.config).message_bytes * 6;
    Ok(serde_json::from_slice(&app.store.get(key, limit).await?)?)
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    to: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(params): Params<ListQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(PageQuery {
        limit: params.limit,
        after: params.after,
        before: params.before,
    })?;
    let recipients = values("to", params.to.as_deref())?;
    let period = period(params.start_date.as_deref(), params.end_date.as_deref())?;
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" and status <> 'pending'");
    if let Some(domain_id) = principal.domain_id {
        query.push(" and domain_id = ").push_bind(domain_id);
    }
    if !recipients.is_empty() {
        query
            .push(" and rcpt_to = any(")
            .push_bind(recipients)
            .push(")");
    }
    if let Some(from) = period.from {
        query.push(" and created_at >= ").push_bind(from);
    }
    if let Some(until) = period.until {
        query.push(" and created_at <= ").push_bind(until);
    }
    page.push(&mut query, "inbound_messages");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Received> = query.build_query_as().fetch_all(&mut *tx).await?;
    let listing = page.finish(rows);
    let ids: Vec<Uuid> = listing.data.iter().map(|row| row.id).collect();
    let mut files: HashMap<Uuid, Vec<Attachment>> = HashMap::new();
    for file in attachments(&mut tx, &ids).await? {
        files.entry(file.inbound_id).or_default().push(file);
    }
    tx.commit().await?;
    let limits = Limits::load(&app.config);
    Ok(Json(listing.map(|row| {
        let files = files.remove(&row.id).unwrap_or_default();
        row.recover(&limits).overview(&files)
    })))
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HtmlFormat {
    #[default]
    DataUri,
    Cid,
}

#[derive(Debug, Default, Deserialize)]
pub struct GetQuery {
    html_format: Option<HtmlFormat>,
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(query): Params<GetQuery>,
) -> Result<Json<Value>> {
    let format = query.html_format.unwrap_or_default();
    Ok(Json(describe(&app, &principal, id, format).await?))
}

pub async fn describe(
    app: &App,
    principal: &Principal,
    id: Uuid,
    format: HtmlFormat,
) -> Result<Value> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = load(app, &mut tx, principal, id).await?;
    let files = attachments(&mut tx, &[id]).await?;
    tx.commit().await?;
    let content = content(app, row.body_key.as_deref()).await?;
    let html = match (content.html(), format) {
        (Some(html), HtmlFormat::DataUri) => Some(embed(app, html, &files).await?),
        (html, _) => html.map(str::to_owned),
    };
    let mut email = row.overview(&files);
    let details = json!({
        "object": "email",
        "received_for": row.received_for,
        "authentication": row.authentication,
        "raw": files::link(app, principal.tenant, File::Raw(id))?,
        "html": html,
        "html_format": format,
        "text": content.text(),
        "headers": row.headers.as_ref().map(decoded_headers),
        "reply_text": content.reply_text(),
        "automated": row.automated,
        "simulated": row.simulated,
        "error": row.error,
    });
    if let (Some(email), Value::Object(details)) = (email.as_object_mut(), details) {
        email.extend(details);
    }
    Ok(email)
}

async fn embed(app: &App, html: &str, files: &[Attachment]) -> Result<String> {
    let mut html = html.to_owned();
    for file in files {
        let Some(id) = &file.content_id else {
            continue;
        };
        let references = [
            format!("cid:{id}"),
            format!("cid:{}", id.replace('@', "%40")),
        ];
        if !references.iter().any(|reference| html.contains(reference)) {
            continue;
        }
        let content = app.store.get(&file.object_key, file.size as usize).await?;
        let uri = data_uri(&file.content_type, &content);
        for reference in references {
            html = html.replace(&reference, &uri);
        }
    }
    Ok(html)
}

fn data_uri(content_type: &str, content: &Bytes) -> String {
    let safe = content_type
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"/+-.".contains(&byte));
    let content_type = if safe {
        content_type
    } else {
        "application/octet-stream"
    };
    format!("data:{content_type};base64,{}", STANDARD.encode(content))
}

#[derive(Clone, Debug, Serialize)]
pub struct Downloadable {
    #[serde(flatten)]
    file: Attachment,
    #[serde(flatten)]
    download: Download,
}

async fn downloadable(app: &App, principal: &Principal, id: Uuid) -> Result<Vec<Downloadable>> {
    let mut tx = app.tenant(principal.tenant).await?;
    load(app, &mut tx, principal, id).await?;
    let files = attachments(&mut tx, &[id]).await?;
    tx.commit().await?;
    files
        .into_iter()
        .map(|file| {
            Ok(Downloadable {
                download: files::link(app, principal.tenant, File::Attachment(file.id))?,
                file,
            })
        })
        .collect()
}

fn unknown_attachment() -> ApiError {
    ApiError::not_found("Attachment")
}

pub async fn list_attachments(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Downloadable>>> {
    let page = Page::try_from(query)?;
    let mut files = downloadable(&app, &principal, id).await?;
    let position = |id: Uuid| {
        files
            .iter()
            .position(|file| file.file.id == id)
            .ok_or_else(unknown_attachment)
    };
    match page.cursor {
        Cursor::Start => {}
        Cursor::After(id) => {
            files = files.split_off(position(id)? + 1);
        }
        Cursor::Before(id) => {
            files.truncate(position(id)?);
            files.reverse();
        }
    }
    files.truncate(page.limit as usize + 1);
    Ok(Json(page.finish(files)))
}

pub async fn get_attachment(
    State(app): State<App>,
    principal: Principal,
    Segments((email_id, id)): Segments<(Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let file = downloadable(&app, &principal, email_id)
        .await?
        .into_iter()
        .find(|file| file.file.id == id)
        .ok_or_else(unknown_attachment)?;
    let mut body = serde_json::to_value(file)?;
    body["object"] = "attachment".into();
    Ok(Json(body))
}

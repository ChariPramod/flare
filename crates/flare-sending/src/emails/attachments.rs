use super::model::{self, Stored};
use crate::{
    input::Ids,
    links::{self, Target},
};
use axum::{
    Json,
    body::Body,
    extract::{Path, State},
    http::{HeaderValue, Response, StatusCode, header},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Page, Params, Principal, Result,
    page::{Cursor, PageQuery},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

const LIFETIME: Duration = Duration::hours(1);

#[derive(Clone, Debug, Deserialize)]
pub struct File {
    pub filename: Option<String>,
    pub content_type: Option<String>,
    pub content_id: Option<String>,
    #[serde(default)]
    pub size: usize,
    pub key: String,
}

impl File {
    pub fn content_type(&self) -> &str {
        self.content_type
            .as_deref()
            .unwrap_or("application/octet-stream")
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Attachment {
    id: Uuid,
    filename: Option<String>,
    size: usize,
    content_type: String,
    content_disposition: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    content_id: Option<String>,
    pub download_url: String,
    expires_at: DateTime<Utc>,
}

pub fn files(email: &Stored) -> Vec<File> {
    email.row.request["attachments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|file| serde_json::from_value(file.clone()).ok())
        .collect()
}

fn attachment_id(email: Uuid, index: usize) -> Uuid {
    let mut bytes = *email.as_bytes();
    for (byte, offset) in bytes[8..].iter_mut().zip((index as u64 + 1).to_be_bytes()) {
        *byte = byte.wrapping_add(offset);
    }
    Uuid::from_bytes(bytes)
}

pub fn describe(app: &App, email: &Stored) -> Result<Vec<Attachment>> {
    let expires_at = Utc::now() + LIFETIME;
    files(email)
        .into_iter()
        .enumerate()
        .map(|(index, file)| {
            let target = Target::Attachment {
                email: email.row.id,
                index,
            };
            let token = links::sign(app, target, expires_at)?;
            Ok(Attachment {
                id: attachment_id(email.row.id, index),
                size: file.size,
                content_type: file.content_type().to_owned(),
                content_disposition: if file.content_id.is_some() {
                    "inline"
                } else {
                    "attachment"
                },
                filename: file.filename,
                content_id: file.content_id,
                download_url: links::url(app, &format!("/attachments/{token}")),
                expires_at,
            })
        })
        .collect()
}

fn paginate(page: &Page, files: Vec<Attachment>) -> Listing<Attachment> {
    let position = |id: Uuid| files.iter().position(|file| file.id == id);
    let limit = page.limit as usize;
    let (start, end, has_more) = match page.cursor {
        Cursor::Start => (0, limit, files.len() > limit),
        Cursor::After(id) => {
            let start = position(id).map_or(files.len(), |index| index + 1);
            (start, start + limit, files.len() > start + limit)
        }
        Cursor::Before(id) => {
            let end = position(id).unwrap_or(0);
            let start = end.saturating_sub(limit);
            (start, end, start > 0)
        }
    };
    let end = end.min(files.len());
    Listing {
        object: "list",
        has_more,
        data: files[start.min(end)..end].to_vec(),
    }
}

async fn all(app: &App, principal: &Principal, id: Uuid) -> Result<Vec<Attachment>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = model::load(&mut tx, principal, id).await?;
    tx.commit().await?;
    describe(app, &email)
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Attachment>>> {
    let page = Page::try_from(query)?;
    Ok(Json(paginate(&page, all(&app, &principal, id).await?)))
}

pub async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Ids(email_id, id): Ids,
) -> Result<Json<Value>> {
    let attachment = all(&app, &principal, email_id)
        .await?
        .into_iter()
        .find(|file| file.id == id)
        .ok_or_else(|| ApiError::not_found("Attachment"))?;
    let mut body = serde_json::to_value(attachment)?;
    body["object"] = "attachment".into();
    Ok(Json(body))
}

pub async fn download(State(app): State<App>, Path(token): Path<String>) -> Result<Response<Body>> {
    let missing = || ApiError::not_found("Attachment");
    let Target::Attachment { email, index } = links::open(&app, &token, Utc::now())? else {
        return Err(missing());
    };
    let email = model::find(&app.db, email).await?.ok_or_else(missing)?;
    let file = files(&email).into_iter().nth(index).ok_or_else(missing)?;
    if email.content_purged_at.is_some() {
        return Err(purged());
    }
    let content = app.store.get(&file.key, app.config.mime_max_bytes).await?;
    let mut response = Response::new(Body::from(content));
    let headers = response.headers_mut();
    let text = |value: &str, fallback: &'static str| {
        HeaderValue::from_str(value).unwrap_or(HeaderValue::from_static(fallback))
    };
    headers.insert(
        header::CONTENT_TYPE,
        text(file.content_type(), "application/octet-stream"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        text(
            &disposition(file.filename.as_deref().unwrap_or("attachment")),
            "attachment",
        ),
    );
    for (name, value) in [
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CACHE_CONTROL, "private, max-age=300"),
        (header::REFERRER_POLICY, "no-referrer"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    Ok(response)
}

pub fn purged() -> ApiError {
    ApiError::new(
        StatusCode::GONE,
        "content_expired",
        "The content of this email was deleted by the retention policy.",
    )
    .hint("Change `content_retention_days` with PATCH /settings to keep content longer.")
}

fn disposition(filename: &str) -> String {
    let encoded: String = filename
        .bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-' | b'_' => {
                char::from(byte).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect();
    format!("attachment; filename*=UTF-8''{encoded}")
}

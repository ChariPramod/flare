use axum::{
    body::Body,
    extract::{Path, State},
    http::{HeaderValue, Response, header},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use bytes::Bytes;
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Result, Tenant,
    crypto::{hmac_matches, hmac_sha256},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const SCOPE: &[u8] = b"flare-received-file-v1.";
const LIFETIME: Duration = Duration::hours(1);
const MAX_TOKEN: usize = 512;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum File {
    Raw(Uuid),
    Attachment(Uuid),
    Draft(Uuid),
}

#[derive(Debug, Deserialize, Serialize)]
struct Link {
    org: Uuid,
    env: Uuid,
    file: File,
    exp: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct Download {
    pub download_url: String,
    pub expires_at: DateTime<Utc>,
}

pub fn link(app: &App, tenant: Tenant, file: File) -> Result<Download> {
    let expires_at = Utc::now() + LIFETIME;
    Ok(Download {
        download_url: format!(
            "{}/inbound/files/{}",
            app.config.public_api_url.trim_end_matches('/'),
            sign(app, tenant, file, expires_at)?
        ),
        expires_at,
    })
}

fn sign(app: &App, tenant: Tenant, file: File, expires_at: DateTime<Utc>) -> Result<String> {
    let link = Link {
        org: tenant.org_id,
        env: tenant.environment_id,
        file,
        exp: expires_at.timestamp(),
    };
    let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&link)?);
    let secret = app.config.jwt_secret.as_bytes();
    let signature = hmac_sha256(secret, &[SCOPE, body.as_bytes()]);
    Ok(format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature)))
}

fn open(app: &App, token: &str) -> Option<Link> {
    if token.len() > MAX_TOKEN {
        return None;
    }
    let (body, signature) = token.split_once('.')?;
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    let secret = app.config.jwt_secret.as_bytes();
    if !hmac_matches(secret, &[SCOPE, body.as_bytes()], &signature) {
        return None;
    }
    let link: Link = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
    (link.exp >= Utc::now().timestamp()).then_some(link)
}

pub async fn download(State(app): State<App>, Path(token): Path<String>) -> Result<Response<Body>> {
    let missing = || {
        ApiError::not_found("File").hint("Download links expire after an hour. Request the email or attachment again to get a new one.")
    };
    let link = open(&app, &token).ok_or_else(missing)?;
    let tenant = Tenant {
        org_id: link.org,
        environment_id: link.env,
    };
    if let File::Draft(id) = link.file {
        return draft_file(&app, tenant, id).await?.ok_or_else(missing);
    }
    let mut tx = app.tenant(tenant).await?;
    let found: Option<(String, i32, String, String)> = match link.file {
        File::Raw(id) => {
            sqlx::query_as(
                "select raw_key, size, 'message/rfc822', id::text || '.eml' from inbound_messages where id = $1",
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
        }
        File::Attachment(id) => {
            sqlx::query_as(
                "select object_key, size, content_type, filename from inbound_attachments where id = $1",
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
        }
        File::Draft(_) => None,
    };
    tx.commit().await?;
    let (key, size, content_type, filename) = found.ok_or_else(missing)?;
    let content = app.store.get(&key, size as usize).await?;
    Ok(respond(content, &content_type, &filename))
}

async fn draft_file(app: &App, tenant: Tenant, id: Uuid) -> Result<Option<Response<Body>>> {
    let mut tx = app.tenant(tenant).await?;
    let found: Option<(Vec<u8>, String, String)> = sqlx::query_as(
        "select content, content_type, filename from inbox_draft_files
         where id = $1 and content is not null",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(found
        .map(|(content, content_type, filename)| respond(content.into(), &content_type, &filename)))
}

fn respond(content: Bytes, content_type: &str, filename: &str) -> Response<Body> {
    let mut response = Response::new(Body::from(content));
    let headers = response.headers_mut();
    let content_type = HeaderValue::from_str(content_type)
        .unwrap_or(HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, content_type);
    if let Ok(disposition) = HeaderValue::from_str(&disposition(filename)) {
        headers.insert(header::CONTENT_DISPOSITION, disposition);
    }
    for (name, value) in [
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CACHE_CONTROL, "private, no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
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

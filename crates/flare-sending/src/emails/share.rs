use super::{attachments, model};
use crate::{
    input, inspect,
    links::{self, Target},
};
use axum::{
    Json,
    extract::{Path, State},
    http::{HeaderName, HeaderValue, StatusCode, header},
    response::{Html, IntoResponse, Response},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Body, Id, Principal, Result};
use lol_html::{RewriteStrSettings, element, rewrite_str};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

const MAX_LIFETIME: Duration = Duration::hours(48);
const PAGE_POLICY: &str = "default-src 'none'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const BODY_POLICY: &str = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src 'self' https: http: data:; media-src https:; style-src 'unsafe-inline' https:; font-src https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const STYLE: &str = "body{margin:0;display:flex;flex-direction:column;height:100vh;font:15px/1.5 system-ui,sans-serif;color:#18181b;background:#f4f4f5}header{padding:16px 24px;background:#fff;border-bottom:1px solid #e4e4e7}h1{margin:0 0 4px;font-size:18px}p{margin:0;color:#52525b;overflow-wrap:anywhere}iframe{flex:1;width:100%;border:0;background:#fff}main{margin:auto;padding:24px;text-align:center}";

#[derive(Deserialize)]
pub struct Options {
    #[serde(alias = "expiresIn")]
    expires_in: Option<String>,
}

pub async fn share(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(options): Body<Options>,
) -> Result<Json<Value>> {
    let lifetime = match &options.expires_in {
        None => MAX_LIFETIME,
        Some(value) => input::duration(value)
            .filter(|lifetime| *lifetime > Duration::zero() && *lifetime <= MAX_LIFETIME)
            .ok_or_else(|| {
                ApiError::validation(
                    "The `expires_in` field must be a duration such as `10m`, `2 hours` or `1 day`, up to 48 hours.",
                )
            })?,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let known: bool = sqlx::query_scalar(
        "select exists(select 1 from messages where id = $1 and ($2::uuid is null or domain_id = $2))
            or exists(select 1 from inbound_messages where id = $1 and ($2::uuid is null or domain_id = $2))",
    )
    .bind(id)
    .bind(principal.domain_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    if !known {
        return Err(ApiError::not_found("Email"));
    }
    let expires_at = Utc::now() + lifetime;
    let token = links::sign(&app, Target::Share { email: id }, expires_at)?;
    Ok(Json(json!({
        "object": "email",
        "id": id,
        "url": links::url(&app, &format!("/shared/{token}")),
        "expires_at": expires_at,
    })))
}

struct Shared {
    subject: String,
    from: String,
    to: String,
    created_at: DateTime<Utc>,
    html: Option<String>,
    text: Option<String>,
    inline: Vec<(String, String)>,
}

async fn open(app: &App, token: &str) -> Result<Shared> {
    let Target::Share { email: id } = links::open(app, token, Utc::now())? else {
        return Err(ApiError::not_found("Email"));
    };
    if let Some(email) = model::find(&app.db, id).await? {
        let text = |field: &str| email.row.request[field].as_str().map(str::to_owned);
        let mut inline = Vec::new();
        if email.content_purged_at.is_none() {
            let urls = attachments::describe(app, &email)?;
            for (file, described) in attachments::files(&email).into_iter().zip(urls) {
                if let Some(content_id) = file.content_id {
                    let content_id = content_id.trim_matches(['<', '>']).to_owned();
                    inline.push((content_id, described.download_url));
                }
            }
        }
        return Ok(Shared {
            from: text("from").unwrap_or_default(),
            to: model::addresses(&email.row.request, "to").join(", "),
            html: text("html"),
            text: text("text"),
            subject: email.row.subject.unwrap_or_default(),
            created_at: email.row.created_at,
            inline,
        });
    }
    received(app, id).await
}

#[derive(sqlx::FromRow)]
struct Received {
    mail_from: String,
    rcpt_to: String,
    subject: Option<String>,
    raw_key: String,
    created_at: DateTime<Utc>,
}

async fn received(app: &App, id: Uuid) -> Result<Shared> {
    let row: Option<Received> = sqlx::query_as(
        "select mail_from, rcpt_to, subject, raw_key, created_at from inbound_messages where id = $1",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?;
    let Received {
        mail_from: from,
        rcpt_to: to,
        subject,
        raw_key,
        created_at,
    } = row.ok_or_else(|| ApiError::not_found("Email"))?;
    let raw = app.store.get(&raw_key, app.config.mime_max_bytes).await?;
    let bodies = inspect::bodies(&raw);
    Ok(Shared {
        subject: subject.unwrap_or_default(),
        from,
        to,
        created_at,
        html: bodies.html,
        text: bodies.text,
        inline: Vec::new(),
    })
}

fn secured(status: StatusCode, html: String, policy: &'static str) -> Response {
    let mut response = (status, Html(html)).into_response();
    for (name, value) in [
        (header::CONTENT_SECURITY_POLICY, policy),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CACHE_CONTROL, "private, no-store"),
        (HeaderName::from_static("x-robots-tag"), "noindex, nofollow"),
    ] {
        response
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
    response
}

fn document(title: &str, body: &str) -> String {
    format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>{}</title><style>{STYLE}</style></head><body>{body}</body></html>",
        escape(title)
    )
}

fn refusal(error: ApiError) -> Response {
    if error.is_internal() {
        return error.into_response();
    }
    let body = format!(
        "<main><h1>Email unavailable</h1><p>{}</p></main>",
        escape(&error.message)
    );
    secured(
        error.status,
        document("Email unavailable", &body),
        PAGE_POLICY,
    )
}

pub async fn page(State(app): State<App>, Path(token): Path<String>) -> Response {
    let shared = match open(&app, &token).await {
        Ok(shared) => shared,
        Err(error) => return refusal(error),
    };
    let body = format!(
        "<header><h1>{}</h1><p>From {}</p><p>To {}</p><p>{}</p></header><iframe title=\"Email content\" sandbox=\"allow-popups allow-popups-to-escape-sandbox\" referrerpolicy=\"no-referrer\" src=\"/shared/{token}/content\"></iframe>",
        escape(&shared.subject),
        escape(&shared.from),
        escape(&shared.to),
        shared.created_at.format("%e %B %Y, %H:%M UTC"),
    );
    secured(
        StatusCode::OK,
        document(&shared.subject, &body),
        PAGE_POLICY,
    )
}

pub async fn body(State(app): State<App>, Path(token): Path<String>) -> Response {
    let rendered = match open(&app, &token).await {
        Ok(shared) => render(&shared),
        Err(error) => Err(error),
    };
    match rendered {
        Ok(html) => secured(StatusCode::OK, html, BODY_POLICY),
        Err(error) => refusal(error),
    }
}

fn render(shared: &Shared) -> Result<String> {
    if let Some(html) = &shared.html {
        return rewrite(html, &shared.inline);
    }
    let text = shared
        .text
        .as_deref()
        .unwrap_or("The content of this email is not stored.");
    Ok(format!(
        "<!doctype html><meta charset=\"utf-8\"><pre style=\"white-space:pre-wrap;font:15px/1.5 system-ui,sans-serif;padding:16px\">{}</pre>",
        escape(text)
    ))
}

fn rewrite(html: &str, inline: &[(String, String)]) -> Result<String> {
    let handlers = vec![
        element!("a[href]", |anchor| {
            anchor.set_attribute("target", "_blank")?;
            anchor.set_attribute("rel", "noopener noreferrer")?;
            Ok(())
        }),
        element!("img[src]", |image| {
            let source = image.get_attribute("src").unwrap_or_default();
            if let Some(id) = source.trim().strip_prefix("cid:")
                && let Some((_, url)) = inline.iter().find(|(known, _)| known == id)
            {
                image.set_attribute("src", url)?;
            }
            Ok(())
        }),
    ];
    rewrite_str(
        html,
        RewriteStrSettings {
            element_content_handlers: handlers,
            ..RewriteStrSettings::new()
        },
    )
    .map_err(|error| ApiError::internal(anyhow::anyhow!("could not prepare the preview: {error}")))
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

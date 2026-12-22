use crate::{
    contacts, input,
    token::{Identity, PREVIEW},
    topics,
};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::Utc;
use flare_core::{
    ApiError, App, Result,
    cause::caused_by,
    consent::{self, Source},
    db::Tx,
    extract::parse_json,
    opt_outs, v1,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fmt::Write,
    sync::LazyLock,
};
use uuid::Uuid;

const MAX_BODY: usize = 64 * 1024;
pub const MAX_TOPICS: usize = 100;
const STYLE: &str = "body{font:16px/1.5 system-ui,sans-serif;color:#1c1c1e;background:#f5f5f7;margin:0;padding:2rem 1rem}main{max-width:32rem;margin:0 auto;background:#fff;border-radius:12px;padding:2rem}h1{font-size:1.4rem;margin-top:0}h2{font-size:1.1rem;margin-top:2rem}fieldset{border:0;padding:0;margin:0}label{display:block;padding:.6rem 0}input{width:1.1rem;height:1.1rem;vertical-align:-.15rem;margin-right:.5rem}small{display:block;color:#55555c;padding-left:1.7rem}button{font:inherit;font-weight:600;color:#fff;background:#1c1c1e;border:0;border-radius:8px;padding:.7rem 1.2rem;margin-top:.5rem;cursor:pointer}button:focus-visible,input:focus-visible{outline:3px solid #2f6fed;outline-offset:2px}[role=status]{background:#e7f5ec;border-radius:8px;padding:.7rem 1rem}@media(prefers-color-scheme:dark){body{color:#f2f2f4;background:#111113}main{background:#1c1c1f}small{color:#b0b0b8}button{color:#111113;background:#f2f2f4}[role=status]{background:#173a26}}";

static POLICY: LazyLock<String> = LazyLock::new(|| {
    format!(
        "default-src 'none'; style-src 'sha256-{}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        STANDARD.encode(Sha256::digest(STYLE))
    )
});

pub fn router() -> Router<App> {
    Router::new()
        .route("/unsubscribe/{token}", get(show).post(submit))
        .route("/v1/preferences/{token}", get(read).patch(change))
        .route("/v1/preferences/{token}/unsubscribe", post(one_click))
        .layer(DefaultBodyLimit::max(MAX_BODY))
}

fn identify(app: &App, token: &str) -> Result<Identity> {
    Identity::read(token, &app.config.jwt_secret, Utc::now()).ok_or_else(|| {
        ApiError::new(
            StatusCode::UNAUTHORIZED,
            "invalid_preference_link",
            "The preference link is not valid or has expired.",
        )
    })
}

#[derive(sqlx::FromRow)]
struct Reader {
    email: String,
    unsubscribed: bool,
    deleted: bool,
}

async fn reader(tx: &mut Tx, identity: &Identity) -> Result<Reader> {
    sqlx::query_as(
        "select email, unsubscribed, deleted_at is not null as deleted from contacts where id = $1 for update",
    )
    .bind(identity.contact_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Contact"))
}

#[derive(Serialize, sqlx::FromRow)]
struct Topic {
    id: Uuid,
    name: String,
    description: String,
    enabled: bool,
}

async fn visible_topics(tx: &mut Tx, contact: Uuid) -> Result<Vec<Topic>> {
    Ok(sqlx::query_as(
        "select t.id, t.name, t.description, coalesce(p.enabled, t.default_opt_in) as enabled
         from audience_topics t left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = $1
         where t.visibility = 'public' or p.enabled order by t.name, t.id",
    )
    .bind(contact)
    .fetch_all(&mut **tx)
    .await?)
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(default, deserialize_with = "input::given")]
    unsubscribed: Option<bool>,
    #[serde(default)]
    topics: BTreeMap<Uuid, bool>,
}

async fn apply(app: &App, identity: &Identity, change: Change) -> Result<()> {
    let cause = format!("contact:{}", identity.contact_id);
    caused_by(cause, save(app, identity, change)).await
}

async fn save(app: &App, identity: &Identity, change: Change) -> Result<()> {
    let tenant = identity.tenant();
    let mut tx = app.tenant(tenant).await?;
    consent::given_by(&mut tx, Source::Recipient).await?;
    let reader = reader(&mut tx, identity).await?;
    if reader.deleted && change.unsubscribed != Some(true) {
        return Err(ApiError::not_found("Contact"));
    }
    let mut left = false;
    if let Some(unsubscribed) = change.unsubscribed
        && unsubscribed != reader.unsubscribed
    {
        sqlx::query("update contacts set unsubscribed = $2, updated_at = now() where id = $1")
            .bind(identity.contact_id)
            .bind(unsubscribed)
            .execute(&mut *tx)
            .await?;
        if !reader.deleted {
            contacts::emit(&mut tx, tenant, "contact.updated", &[identity.contact_id]).await?;
        }
        if !unsubscribed {
            opt_outs::forget(app, &mut tx, tenant, &reader.email).await?;
        }
        left = unsubscribed;
    }
    if !change.topics.is_empty() && !reader.deleted {
        let current = visible_topics(&mut tx, identity.contact_id).await?;
        let mut choices = BTreeMap::new();
        for (id, enabled) in change.topics {
            let topic = current
                .iter()
                .find(|topic| topic.id == id)
                .ok_or_else(|| ApiError::validation("Audience topic not found"))?;
            if topic.enabled != enabled {
                choices.insert(id, enabled);
                left |= !enabled;
            }
        }
        topics::choose(
            &mut tx,
            tenant,
            identity.contact_id,
            &reader.email,
            &choices,
        )
        .await?;
    }
    if left {
        note_departure(&mut tx, identity).await?;
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(())
}

async fn note_departure(tx: &mut Tx, identity: &Identity) -> Result<()> {
    let message: Option<(Uuid, Option<Uuid>)> = sqlx::query_as(
        "select id, broadcast_id from messages
         where contact_id = $1 and ($2::uuid is null or broadcast_id = $2)
         order by created_at desc limit 1",
    )
    .bind(identity.contact_id)
    .bind(identity.broadcast_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((message, broadcast)) = message else {
        return Ok(());
    };
    sqlx::query(
        "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient)
         select org_id, environment_id, message_id, 'preferences', 'unsubscribed/' || message_id, 'unsubscribed', address
         from message_recipients where message_id = $1 order by kind desc, address limit 1
         on conflict (source, source_id) do nothing",
    )
    .bind(message)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update broadcast_recipients set unsubscribed_at = coalesce(unsubscribed_at, now())
         where broadcast_id = $1 and contact_id = $2",
    )
    .bind(broadcast)
    .bind(identity.contact_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn read(State(app): State<App>, Path(token): Path<String>) -> Result<Json<Value>> {
    let identity = identify(&app, &token)?;
    let mut tx = app.tenant(identity.tenant()).await?;
    let reader = reader(&mut tx, &identity).await?;
    if reader.deleted {
        return Err(ApiError::not_found("Contact"));
    }
    let topics = visible_topics(&mut tx, identity.contact_id).await?;
    Ok(Json(json!({
        "email": reader.email, "unsubscribed": reader.unsubscribed, "topics": topics,
    })))
}

async fn change(
    State(app): State<App>,
    Path(token): Path<String>,
    body: Result<v1::Body<Change>>,
) -> Result<Json<Value>> {
    let identity = identify(&app, &token)?;
    let v1::Body(change) = body?;
    if change.topics.len() > MAX_TOPICS {
        return Err(v1::bad_request(ApiError::validation(format!(
            "Change at most {MAX_TOPICS} topics at a time."
        ))));
    }
    apply(&app, &identity, change).await?;
    Ok(Json(json!({"success": true})))
}

fn unsubscribe_all() -> Change {
    Change {
        unsubscribed: Some(true),
        ..Change::default()
    }
}

async fn one_click(
    State(app): State<App>,
    Path(token): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>)> {
    if !is_one_click(&headers, &body) {
        return Err(v1::bad_request(ApiError::validation(
            "Send `List-Unsubscribe=One-Click` to unsubscribe.",
        )));
    }
    apply(&app, &identify(&app, &token)?, unsubscribe_all()).await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}

fn content_type(headers: &HeaderMap) -> &str {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
}

fn fields(body: &[u8]) -> Vec<(String, String)> {
    url::form_urlencoded::parse(body).into_owned().collect()
}

fn is_one_click(headers: &HeaderMap, body: &[u8]) -> bool {
    let kind = content_type(headers);
    if kind.starts_with("multipart/form-data") {
        let text = String::from_utf8_lossy(body);
        return text.contains("name=\"List-Unsubscribe\"") && text.contains("One-Click");
    }
    if kind.starts_with("application/json") {
        return parse_json::<Value>(body)
            .is_ok_and(|value| value["List-Unsubscribe"] == "One-Click");
    }
    fields(body)
        .iter()
        .any(|(name, value)| name == "List-Unsubscribe" && value == "One-Click")
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn masked(email: &str) -> String {
    match email.split_once('@') {
        Some((local, domain)) => {
            let first: String = local.chars().take(1).collect();
            format!("{first}***@{domain}")
        }
        None => String::new(),
    }
}

fn page(status: StatusCode, title: &str, body: &str) -> Response {
    let html = format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex\"><title>{title}</title><style>{STYLE}</style></head><body><main><h1>{title}</h1>{body}</main></body></html>"
    );
    (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CONTENT_SECURITY_POLICY, POLICY.as_str()),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        html,
    )
        .into_response()
}

fn failure(error: ApiError) -> Response {
    if error.is_internal() {
        tracing::error!(%error, "preference page failed");
        return page(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Something went wrong",
            "<p>Please try again in a few minutes.</p>",
        );
    }
    page(
        StatusCode::NOT_FOUND,
        "This link is not valid",
        "<p>The link is incomplete or has expired. Use the unsubscribe link in a more recent email.</p>",
    )
}

fn preview() -> Response {
    page(
        StatusCode::OK,
        "Unsubscribe",
        "<p>This link comes from a test email, so it changes nothing. In the real broadcast every person gets a personal link.</p>",
    )
}

async fn render(app: &App, identity: &Identity, notice: Option<&str>) -> Result<Response> {
    let mut tx = app.tenant(identity.tenant()).await?;
    let reader = reader(&mut tx, identity).await?;
    if reader.deleted {
        return Err(ApiError::not_found("Contact"));
    }
    let topics = visible_topics(&mut tx, identity.contact_id).await?;
    drop(tx);
    let sender: String = sqlx::query_scalar("select name from organizations where id = $1")
        .bind(identity.tenant().org_id)
        .fetch_one(&app.db)
        .await?;
    let (email, sender) = (escape(&masked(&reader.email)), escape(&sender));
    let mut body = String::new();
    if let Some(notice) = notice {
        let _ = write!(body, "<p role=\"status\">{notice}</p>");
    }
    if reader.unsubscribed {
        let _ = write!(
            body,
            "<p>{email} no longer receives marketing email from {sender}.</p><form method=\"post\"><button name=\"action\" value=\"resubscribe\">Subscribe again</button></form>"
        );
        return Ok(page(StatusCode::OK, "You are unsubscribed", &body));
    }
    let _ = write!(
        body,
        "<p>{email} receives marketing email from {sender}.</p><form method=\"post\"><button name=\"action\" value=\"unsubscribe\">Unsubscribe from all</button></form>"
    );
    if !topics.is_empty() {
        body.push_str("<h2>Or choose what you receive</h2><form method=\"post\"><fieldset><legend>Topics</legend>");
        for topic in &topics {
            let checked = if topic.enabled { " checked" } else { "" };
            let _ = write!(
                body,
                "<input type=\"hidden\" name=\"shown\" value=\"{0}\"><label><input type=\"checkbox\" name=\"topic\" value=\"{0}\"{checked}>{1}<small>{2}</small></label>",
                topic.id,
                escape(&topic.name),
                escape(&topic.description)
            );
        }
        body.push_str(
            "</fieldset><button name=\"action\" value=\"save\">Save preferences</button></form>",
        );
    }
    Ok(page(StatusCode::OK, "Email preferences", &body))
}

async fn show(State(app): State<App>, Path(token): Path<String>) -> Response {
    if token == PREVIEW {
        return preview();
    }
    let result = match identify(&app, &token) {
        Ok(identity) => render(&app, &identity, None).await,
        Err(error) => Err(error),
    };
    result.unwrap_or_else(failure)
}

async fn submit(
    State(app): State<App>,
    Path(token): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if token == PREVIEW {
        return preview();
    }
    answer(&app, &token, &headers, &body)
        .await
        .unwrap_or_else(failure)
}

async fn answer(app: &App, token: &str, headers: &HeaderMap, body: &[u8]) -> Result<Response> {
    let identity = identify(app, token)?;
    if is_one_click(headers, body) {
        apply(app, &identity, unsubscribe_all()).await?;
        return Ok((StatusCode::OK, "You are unsubscribed.").into_response());
    }
    let fields = fields(body);
    let values = |wanted: &str| -> HashSet<Uuid> {
        fields
            .iter()
            .filter(|(name, _)| name == wanted)
            .filter_map(|(_, value)| value.parse().ok())
            .collect()
    };
    let action = fields
        .iter()
        .find(|(name, _)| name == "action")
        .map(|(_, value)| value.as_str());
    let (change, notice) = match action {
        Some("unsubscribe") => (unsubscribe_all(), None),
        Some("resubscribe") => (
            Change {
                unsubscribed: Some(false),
                ..Change::default()
            },
            Some("You are subscribed again."),
        ),
        Some("save") => {
            let chosen = values("topic");
            let topics = values("shown")
                .into_iter()
                .map(|id| (id, chosen.contains(&id)))
                .collect();
            (
                Change {
                    unsubscribed: None,
                    topics,
                },
                Some("Your preferences are saved."),
            )
        }
        _ => return render(app, &identity, None).await,
    };
    apply(app, &identity, change).await?;
    render(app, &identity, notice).await
}

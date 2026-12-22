use axum::{
    Extension, Json, Router,
    body::{Body as RequestBody, HttpBody, to_bytes},
    extract::{ConnectInfo, Request, State},
    http::{Extensions, HeaderMap, HeaderValue, Method, StatusCode, header},
    response::Response,
    routing::{get, post},
};
use flare_core::{ApiError, App, Body, Id, Principal, Result, client::VerifiedAddress, db::Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::net::SocketAddr;
use tower::ServiceExt;
use url::form_urlencoded;
use uuid::Uuid;

const MAX_RESPONSE: u64 = 1024 * 1024;
const KEPT: &[&str] = &[
    "authorization",
    "x-org-id",
    "x-environment-id",
    "x-forwarded-for",
    "user-agent",
];
const MARKERS: &[&str] = &["[NOT STORED", "[REDACTED]", "[TRUNCATED]"];

#[derive(Clone)]
pub struct Replay(pub Router);

pub fn router() -> Router<App> {
    Router::new()
        .route("/logs/{id}/curl", get(curl))
        .route("/logs/{id}/replay", post(replay))
}

#[derive(sqlx::FromRow)]
struct Logged {
    method: String,
    path: String,
    status: i32,
    request_body: Option<Value>,
    idempotency_key: Option<String>,
}

impl Logged {
    async fn load(tx: &mut Tx, id: Uuid) -> Result<Self> {
        sqlx::query_as(
            "select method, path, status, request_body, idempotency_key from request_logs where id = $1",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Log"))
    }

    fn body(&self) -> Value {
        self.part("body")
    }

    fn part(&self, name: &str) -> Value {
        self.request_body
            .as_ref()
            .and_then(|request| request.get(name))
            .cloned()
            .unwrap_or_default()
    }

    fn target(&self) -> String {
        let query = self.part("query");
        let pairs: Vec<(&str, &str)> = query
            .as_object()
            .into_iter()
            .flatten()
            .filter_map(|(name, value)| Some((name.as_str(), value.as_str()?)))
            .collect();
        if pairs.is_empty() {
            return self.path.clone();
        }
        let query = form_urlencoded::Serializer::new(String::new())
            .extend_pairs(pairs)
            .finish();
        format!("{}?{query}", self.path)
    }

    fn creates(&self) -> bool {
        self.method == "POST"
    }
}

fn is_marker(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|text| MARKERS.iter().any(|marker| text.contains(marker)))
}

fn missing(value: &Value, name: &str, found: &mut Vec<String>) {
    let inside = |part: &str| match name {
        "" => part.to_owned(),
        _ => format!("{name}.{part}"),
    };
    match value {
        Value::Array(items) => {
            for (index, item) in items.iter().enumerate() {
                missing(item, &inside(&index.to_string()), found);
            }
        }
        Value::Object(fields) => {
            for (field, item) in fields {
                missing(item, &inside(field), found);
            }
        }
        _ if is_marker(value) => found.push(match name {
            "" => "body".to_owned(),
            _ => name.to_owned(),
        }),
        _ => {}
    }
}

fn unknown(logged: &Logged, body: &Value) -> Vec<String> {
    let mut found = Vec::new();
    missing(body, "", &mut found);
    missing(&logged.part("query"), "query", &mut found);
    if logged.path.contains("/:") || is_marker(&logged.path.clone().into()) {
        found.push("path".to_owned());
    }
    found
}

fn placeholders(value: &Value, name: &str) -> Value {
    match value {
        Value::Array(items) => items.iter().map(|item| placeholders(item, name)).collect(),
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(field, item)| (field.clone(), placeholders(item, field)))
                .collect(),
        ),
        _ if is_marker(value) => format!("<{name}>").into(),
        _ => value.clone(),
    }
}

fn quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

async fn curl(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let logged = Logged::load(&mut tx, id).await?;
    tx.commit().await?;
    let body = logged.body();
    let missing = unknown(&logged, &body);
    let base = app.config.public_api_url.trim_end_matches('/');
    let mut parts = vec![
        format!(
            "curl -X {} {}",
            logged.method,
            quote(&format!("{base}{}", logged.target()))
        ),
        r#"-H "Authorization: Bearer $FLARE_API_KEY""#.to_owned(),
    ];
    if let Some(key) = &logged.idempotency_key {
        parts.push(format!("-H {}", quote(&format!("Idempotency-Key: {key}"))));
    }
    if !body.is_null() {
        parts.push("-H 'Content-Type: application/json'".to_owned());
        parts.push(format!(
            "-d {}",
            quote(&serde_json::to_string_pretty(&placeholders(&body, "body"))?)
        ));
    }
    let repeats = logged.creates() && logged.status < 400 && logged.idempotency_key.is_none();
    Ok(Json(json!({
        "object": "log_curl",
        "id": id,
        "curl": parts.join(" \\\n  "),
        "missing": missing,
        "warning": repeats.then_some(
            "This request succeeded and had no `Idempotency-Key`. Running it again repeats what it did."
        ),
    })))
}

#[derive(Deserialize)]
struct Input {
    body: Option<Value>,
    #[serde(default)]
    new_idempotency_key: bool,
}

fn merged(stored: Value, given: Option<Value>) -> Value {
    match (stored, given) {
        (Value::Object(mut stored), Some(Value::Object(given))) => {
            stored.extend(given);
            Value::Object(stored)
        }
        (stored, None) => stored,
        (_, Some(given)) => given,
    }
}

fn check(logged: &Logged, input: &Input) -> Result<()> {
    if logged.status < 400 {
        return Err(
            ApiError::validation("This request succeeded, so there is nothing to replay.")
                .hint("Use GET /logs/{id}/curl to copy it instead."),
        );
    }
    if logged.path.starts_with("/v1/") || logged.path.starts_with("/logs") {
        return Err(ApiError::validation(format!(
            "Requests to `{}` cannot be replayed.",
            logged.path
        ))
        .hint("Send the request again from your own code."));
    }
    let unsure = logged.creates() && logged.status >= 500 && logged.idempotency_key.is_none();
    if unsure && !input.new_idempotency_key {
        return Err(ApiError::conflict(
            "outcome_unknown",
            "The server failed and the request had no `Idempotency-Key`, so it may have worked in part.",
        )
        .hint("Check first whether the email or the item exists. If it does not, send `\"new_idempotency_key\": true`."));
    }
    Ok(())
}

async fn already_done(tx: &mut Tx, logged: &Logged, key: &str) -> Result<()> {
    let done: Option<Uuid> = sqlx::query_scalar(
        "select id from request_logs where idempotency_key = $1 and method = $2 and path = $3
            and status < 300 limit 1",
    )
    .bind(key)
    .bind(&logged.method)
    .bind(&logged.path)
    .fetch_optional(&mut **tx)
    .await?;
    match done {
        Some(id) => Err(ApiError::conflict(
            "already_succeeded",
            format!("This request already worked on a later try, see log `{id}`."),
        )
        .hint("Send `\"new_idempotency_key\": true` to repeat it on purpose.")),
        None => Ok(()),
    }
}

async fn replay(
    State(app): State<App>,
    principal: Principal,
    Extension(Replay(api)): Extension<Replay>,
    extensions: Extensions,
    Id(id): Id,
    headers: HeaderMap,
    Body(input): Body<Input>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let logged = Logged::load(&mut tx, id).await?;
    check(&logged, &input)?;
    let key = match (&logged.idempotency_key, input.new_idempotency_key) {
        (_, true) => format!("replay/{}", Uuid::new_v4()),
        (Some(key), false) => key.clone(),
        (None, false) => format!("replay/{id}"),
    };
    already_done(&mut tx, &logged, &key).await?;
    tx.commit().await?;
    let body = merged(logged.body(), input.body);
    let missing = unknown(&logged, &body);
    if !missing.is_empty() {
        return Err(ApiError::validation(format!(
            "Flare does not store content or secrets, so it does not have: {}.",
            missing.join(", ")
        ))
        .hint("Send the missing fields in `body`. They are added to the stored request."));
    }
    let log_id = Uuid::new_v4();
    let mut request = Request::builder()
        .method(Method::from_bytes(logged.method.as_bytes()).map_err(ApiError::internal)?)
        .uri(logged.target())
        .header("x-request-id", log_id.to_string())
        .header(
            "idempotency-key",
            HeaderValue::from_str(&key).map_err(ApiError::internal)?,
        );
    for name in KEPT {
        for value in headers.get_all(*name) {
            request = request.header(*name, value);
        }
    }
    if let Some(connection) = extensions.get::<ConnectInfo<SocketAddr>>() {
        request = request.extension(*connection);
    }
    if let Some(verified) = extensions.get::<VerifiedAddress>() {
        request = request.extension(*verified);
    }
    let request = match body.is_null() {
        true => request.body(RequestBody::empty()),
        false => {
            let bytes = serde_json::to_vec(&body)?;
            request
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, bytes.len())
                .body(RequestBody::from(bytes))
        }
    }
    .map_err(ApiError::internal)?;
    let response = match api.oneshot(request).await {
        Ok(response) => response,
        Err(never) => match never {},
    };
    let status = response.status();
    Ok(Json(json!({
        "object": "log_replay",
        "id": id,
        "log_id": log_id,
        "idempotency_key": key,
        "succeeded": status.is_success(),
        "response_status": status.as_u16(),
        "response": answer(response).await?,
    })))
}

async fn answer(response: Response) -> Result<Value> {
    let size = response.body().size_hint().exact();
    if response.status() == StatusCode::NO_CONTENT || size.is_none_or(|size| size > MAX_RESPONSE) {
        return Ok(Value::Null);
    }
    let bytes = to_bytes(response.into_body(), MAX_RESPONSE as usize)
        .await
        .map_err(ApiError::internal)?;
    Ok(serde_json::from_slice(&bytes)
        .unwrap_or_else(|_| String::from_utf8_lossy(&bytes).into_owned().into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_values_are_named_and_replaced() {
        let body = json!({"to": "ada@example.org", "html": "[NOT STORED: 12 characters]",
            "attachments": [{"filename": "a.pdf", "content": "[REDACTED]"}]});
        let mut found = Vec::new();
        missing(&body, "", &mut found);
        assert_eq!(found, ["attachments.0.content", "html"]);
        let shown = placeholders(&body, "body");
        assert_eq!(shown["html"], "<html>");
        assert_eq!(shown["attachments"][0]["content"], "<content>");
        assert_eq!(quote("it's"), r"'it'\''s'");
    }

    #[test]
    fn given_fields_complete_the_stored_body() {
        let stored = json!({"to": "a", "html": "[NOT STORED: 1 characters]"});
        let body = merged(stored, Some(json!({"html": "x"})));
        assert_eq!(body, json!({"to": "a", "html": "x"}));
        assert_eq!(merged(json!([1]), Some(json!([2]))), json!([2]));
        assert_eq!(merged(json!({"a": 1}), None), json!({"a": 1}));
    }
}

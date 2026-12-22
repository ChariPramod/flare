use crate::{
    audit, deliver,
    events::{Event, check_filters, unknown_filters},
    headers::Headers,
    samples,
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, Role, Tenant,
    crypto::new_webhook_secret,
    db::{Tx, advisory_lock},
    http::is_public,
    page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder, types::Json as Jsonb};
use std::{collections::BTreeMap, net::IpAddr};
use url::{Host, Url};
use uuid::Uuid;

const MAX_ENDPOINTS: i64 = 25;
const MAX_URL: usize = 2000;
const MAX_NAME: usize = 120;
const MAX_TAGS: usize = 10;
const MAX_TAG: usize = 256;

pub fn router() -> Router<App> {
    Router::new()
        .route("/webhooks", get(list).post(create))
        .route("/webhooks/event-types", get(event_types))
        .route("/webhooks/{id}", get(retrieve).patch(update).delete(remove))
        .route("/webhooks/{id}/signing-secret/rotate", post(rotate))
        .route("/webhooks/{id}/test", post(test))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Enabled,
    Disabled,
}

#[derive(Deserialize)]
struct Create {
    endpoint: String,
    events: Vec<String>,
    name: Option<String>,
    status: Option<Status>,
    #[serde(default)]
    domain_ids: Vec<Uuid>,
    #[serde(default)]
    tags: BTreeMap<String, String>,
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Update {
    endpoint: Option<String>,
    events: Option<Vec<String>>,
    name: Option<String>,
    status: Option<Status>,
    domain_ids: Option<Vec<Uuid>>,
    tags: Option<BTreeMap<String, String>>,
    headers: Option<BTreeMap<String, String>>,
}

#[derive(Deserialize)]
struct Test {
    #[serde(rename = "type", default = "default_test")]
    kind: String,
}

fn default_test() -> String {
    "email.delivered".into()
}

pub struct New {
    pub name: String,
    pub url: String,
    pub events: Vec<String>,
    pub enabled: bool,
    pub domain_ids: Vec<Uuid>,
    pub tags: BTreeMap<String, String>,
    pub headers: Headers,
}

#[derive(Default)]
pub struct Change {
    pub name: Option<String>,
    pub url: Option<String>,
    pub events: Option<Vec<String>>,
    pub enabled: Option<bool>,
    pub domain_ids: Option<Vec<Uuid>>,
    pub tags: Option<BTreeMap<String, String>>,
    pub headers: Option<Headers>,
}

#[derive(sqlx::FromRow)]
pub struct Endpoint {
    pub id: Uuid,
    pub name: String,
    pub url: String,
    pub events: Jsonb<Vec<String>>,
    pub enabled: bool,
    secret_cipher: String,
    headers_cipher: Option<String>,
    previous_secret_until: Option<DateTime<Utc>>,
    disabled_reason: Option<String>,
    domain_ids: Vec<Uuid>,
    tags: Jsonb<BTreeMap<String, String>>,
    created_at: DateTime<Utc>,
}

const COLUMNS: &str =
    "select id, name, url, events, enabled, secret_cipher, headers_cipher, previous_secret_until,
    disabled_reason, domain_ids, tags, created_at from webhook_endpoints where true";

#[derive(Serialize)]
struct Summary {
    id: Uuid,
    endpoint: String,
    events: Vec<String>,
    status: Status,
    created_at: DateTime<Utc>,
    name: String,
    domain_ids: Vec<Uuid>,
    tags: BTreeMap<String, String>,
    disabled_reason: Option<String>,
    header_names: Vec<String>,
}

impl Summary {
    fn new(app: &App, tenant: Tenant, row: Endpoint) -> anyhow::Result<Self> {
        let headers = Headers::open(app, tenant, row.id, row.headers_cipher.as_deref())?;
        Ok(Self {
            header_names: headers.names(),
            id: row.id,
            endpoint: row.url,
            events: row.events.0,
            status: if row.enabled {
                Status::Enabled
            } else {
                Status::Disabled
            },
            created_at: row.created_at,
            name: row.name,
            domain_ids: row.domain_ids,
            tags: row.tags.0,
            disabled_reason: row.disabled_reason,
        })
    }
}

pub fn not_found() -> ApiError {
    ApiError::not_found("Webhook")
}

async fn find(tx: &mut Tx, id: Uuid, lock: bool) -> Result<Endpoint> {
    let mut query = QueryBuilder::<Postgres>::new(COLUMNS);
    query.push(" and id = ").push_bind(id);
    if lock {
        query.push(" for update");
    }
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(not_found)
}

pub fn check_url(app: &App, field: &str, value: &str) -> Result<()> {
    let invalid = |message: &str| {
        ApiError::validation(format!("Invalid `{field}` field: {message}")).hint(
            "Use a public HTTPS URL. To get the events on your own machine, run `flare listen --forward-to http://localhost:3000`.",
        )
    };
    if value.len() > MAX_URL {
        return Err(invalid("the URL is too long."));
    }
    let url = Url::parse(value).map_err(|_| invalid("it is not a valid URL."))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(invalid("the URL must start with `https://` or `http://`."));
    }
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(invalid(
            "the URL must not contain credentials or a fragment.",
        ));
    }
    let origin = url.origin().ascii_serialization();
    let trusted = app
        .config
        .webhook_allowed_origins
        .iter()
        .any(|allowed| allowed.trim_end_matches('/') == origin);
    if trusted {
        return Ok(());
    }
    if !matches!(url.port_or_known_default(), Some(80 | 443)) {
        return Err(invalid("the URL must use port 80 or 443."));
    }
    let public = match url.host() {
        Some(Host::Domain(name)) => {
            let name = name.trim_end_matches('.');
            name != "localhost" && !name.ends_with(".localhost") && name.contains('.')
        }
        Some(Host::Ipv4(ip)) => is_public(IpAddr::V4(ip)),
        Some(Host::Ipv6(ip)) => is_public(IpAddr::V6(ip)),
        None => false,
    };
    if public {
        Ok(())
    } else {
        Err(invalid("the URL must be reachable from the internet."))
    }
}

pub fn check_name(name: &str) -> Result<()> {
    if name.trim().is_empty() || name.chars().count() > MAX_NAME {
        return Err(ApiError::validation(format!(
            "The `name` needs between 1 and {MAX_NAME} characters."
        )));
    }
    Ok(())
}

fn check_tags(tags: &BTreeMap<String, String>) -> Result<()> {
    let fits = |text: &String| !text.is_empty() && text.len() <= MAX_TAG;
    if tags.len() > MAX_TAGS || !tags.iter().all(|(name, value)| fits(name) && fits(value)) {
        return Err(ApiError::validation(format!(
            "The `tags` filter takes up to {MAX_TAGS} tags of at most {MAX_TAG} characters."
        )));
    }
    Ok(())
}

async fn check_domains(tx: &mut Tx, ids: &[Uuid]) -> Result<()> {
    let known: Vec<Uuid> = sqlx::query_scalar("select id from domains where id = any($1)")
        .bind(ids)
        .fetch_all(&mut **tx)
        .await?;
    match ids.iter().find(|id| !known.contains(id)) {
        Some(id) => Err(ApiError::validation(format!(
            "The domain `{id}` in `domain_ids` does not exist."
        ))),
        None => Ok(()),
    }
}

fn host(value: &str) -> String {
    Url::parse(value)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .unwrap_or_else(|| "Webhook".into())
        .chars()
        .take(MAX_NAME)
        .collect()
}

fn with_warnings(mut body: Value, events: &[String]) -> Value {
    let warnings = unknown_filters(events);
    if !warnings.is_empty() {
        body["warnings"] = json!(warnings);
    }
    body
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    check_url(&app, "endpoint", &input.endpoint)?;
    check_filters(&input.events)?;
    check_tags(&input.tags)?;
    let name = input.name.unwrap_or_else(|| host(&input.endpoint));
    check_name(&name)?;
    let headers = Headers::parse(input.headers)?;
    let endpoint = New {
        name: name.trim().to_owned(),
        url: input.endpoint,
        events: input.events,
        enabled: input.status != Some(Status::Disabled),
        domain_ids: input.domain_ids,
        tags: input.tags,
        headers,
    };
    let (id, secret) = insert(&app, &principal, &endpoint).await?;
    let body = json!({"object": "webhook", "id": id, "signing_secret": secret});
    Ok((
        StatusCode::CREATED,
        Json(with_warnings(body, &endpoint.events)),
    ))
}

pub async fn insert(app: &App, principal: &Principal, endpoint: &New) -> Result<(Uuid, String)> {
    let tenant = principal.tenant;
    let id = Uuid::new_v4();
    let secret = new_webhook_secret();
    let mut tx = app.tenant(tenant).await?;
    let lock = format!("{}/{}/webhooks", tenant.org_id, tenant.environment_id);
    advisory_lock(&mut tx, &lock).await?;
    check_domains(&mut tx, &endpoint.domain_ids).await?;
    let count: i64 = sqlx::query_scalar("select count(*) from webhook_endpoints")
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_ENDPOINTS {
        return Err(ApiError::validation(format!(
            "An environment can have up to {MAX_ENDPOINTS} webhooks."
        ))
        .hint("Remove webhooks you no longer use with DELETE /webhooks/{id}."));
    }
    sqlx::query(
        "insert into webhook_endpoints(id, org_id, environment_id, name, url, events, enabled,
            secret_cipher, domain_ids, tags, headers_cipher)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&endpoint.name)
    .bind(&endpoint.url)
    .bind(Jsonb(&endpoint.events))
    .bind(endpoint.enabled)
    .bind(
        app.cipher
            .encrypt(&secret, &deliver::secret_scope(tenant, id))?,
    )
    .bind(&endpoint.domain_ids)
    .bind(Jsonb(&endpoint.tags))
    .bind(endpoint.headers.seal(app, tenant, id)?)
    .execute(&mut *tx)
    .await?;
    audit::record(&mut tx, principal, "webhook.created", id).await?;
    tx.commit().await?;
    Ok((id, secret))
}

async fn event_types(_: Principal) -> Json<Listing<Value>> {
    let types = samples::described().filter_map(|(kind, description)| {
        let sample = Event {
            id: Uuid::new_v4(),
            kind: kind.to_owned(),
            data: samples::sample(kind)?,
            created_at: Utc::now(),
            target_endpoint_id: None,
            domain_id: None,
            tags: serde_json::Map::new(),
            actor: None,
        };
        Some(json!({"type": kind, "description": description, "sample": sample.payload()}))
    });
    Json(Listing::all(types.collect()))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(query)?;
    let mut query = QueryBuilder::new(COLUMNS);
    page.push(&mut query, "webhook_endpoints");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Endpoint> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let Listing { has_more, data, .. } = page.finish(rows);
    let data = data
        .into_iter()
        .map(|row| Summary::new(&app, principal.tenant, row))
        .collect::<anyhow::Result<_>>()?;
    Ok(Json(Listing {
        object: "list",
        has_more,
        data,
    }))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = find(&mut tx, id, false).await?;
    tx.commit().await?;
    let secret = app.cipher.decrypt(
        &row.secret_cipher,
        &deliver::secret_scope(principal.tenant, id),
    )?;
    let previous = row
        .previous_secret_until
        .filter(|until| *until > Utc::now());
    let mut body = serde_json::to_value(Summary::new(&app, principal.tenant, row)?)?;
    body["object"] = "webhook".into();
    body["previous_secret_expires_at"] = json!(previous);
    if principal.role != Role::Viewer {
        body["signing_secret"] = secret.into();
    }
    Ok(Json(body))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Update>,
) -> Result<Json<Value>> {
    if let Some(endpoint) = &input.endpoint {
        check_url(&app, "endpoint", endpoint)?;
    }
    if let Some(events) = &input.events {
        check_filters(events)?;
    }
    if let Some(name) = &input.name {
        check_name(name)?;
    }
    if let Some(tags) = &input.tags {
        check_tags(tags)?;
    }
    let change = Change {
        name: input.name.map(|name| name.trim().to_owned()),
        url: input.endpoint,
        events: input.events,
        enabled: input.status.map(|status| status == Status::Enabled),
        domain_ids: input.domain_ids,
        tags: input.tags,
        headers: input.headers.map(Headers::parse).transpose()?,
    };
    let saved = apply(&app, &principal, id, change).await?;
    let body = json!({"object": "webhook", "id": id});
    Ok(Json(with_warnings(body, &saved.events)))
}

pub async fn apply(app: &App, principal: &Principal, id: Uuid, change: Change) -> Result<Endpoint> {
    let mut tx = app.tenant(principal.tenant).await?;
    if let Some(ids) = &change.domain_ids {
        check_domains(&mut tx, ids).await?;
    }
    let old = find(&mut tx, id, true).await?;
    let moved = change
        .url
        .as_deref()
        .is_some_and(|url| origin(url) != origin(&old.url));
    if moved && old.headers_cipher.is_some() && change.headers.is_none() {
        return Err(ApiError::validation(
            "This webhook has custom headers, and the new `endpoint` is on another server.",
        )
        .hint("Send `headers` again with the new URL, or `\"headers\": {}` to remove them. Flare does not pass stored values to a new server by itself."));
    }
    let headers = match &change.headers {
        Some(headers) => headers.seal(app, principal.tenant, id)?,
        None => old.headers_cipher,
    };
    let saved: Endpoint = sqlx::query_as(
        "update webhook_endpoints set name = $2, url = $3, events = $4, enabled = $5,
            disabled_reason = case when $5 then null else disabled_reason end,
            failing_since = case when url = $3 then failing_since end,
            domain_ids = $6, tags = $7, headers_cipher = $8, updated_at = now()
         where id = $1 returning *",
    )
    .bind(id)
    .bind(change.name.unwrap_or(old.name))
    .bind(change.url.unwrap_or(old.url))
    .bind(change.events.map_or(old.events, Jsonb))
    .bind(change.enabled.unwrap_or(old.enabled))
    .bind(change.domain_ids.unwrap_or(old.domain_ids))
    .bind(change.tags.map_or(old.tags, Jsonb))
    .bind(headers)
    .fetch_one(&mut *tx)
    .await?;
    if saved.enabled {
        resolve_alert(&mut tx, id).await?;
    }
    audit::record(&mut tx, principal, "webhook.updated", id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(saved)
}

fn origin(url: &str) -> Option<String> {
    Some(Url::parse(url).ok()?.origin().ascii_serialization())
}

pub async fn resolve_alert(tx: &mut Tx, id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "update operation_alerts set resolved_at = now(), email_pending = false
         where resource_id = $1 and kind = 'webhook.disabled' and resolved_at is null",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, id, true).await?;
    resolve_alert(&mut tx, id).await?;
    for statement in [
        "delete from webhook_attempts a using webhook_deliveries d
         where a.delivery_id = d.id and d.endpoint_id = $1",
        "delete from webhook_deliveries where endpoint_id = $1",
        "update event_outbox set target_endpoint_id = null, dispatched_at = coalesce(dispatched_at, now())
         where target_endpoint_id = $1",
        "delete from webhook_endpoints where id = $1",
    ] {
        sqlx::query(statement).bind(id).execute(&mut *tx).await?;
    }
    audit::record(&mut tx, &principal, "webhook.deleted", id).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "webhook", "id": id, "deleted": true}),
    ))
}

async fn rotate(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let (secret, until) = rotate_secret(&app, &principal, id).await?;
    Ok(Json(json!({
        "object": "webhook",
        "id": id,
        "signing_secret": secret,
        "previous_secret_expires_at": until,
    })))
}

pub async fn rotate_secret(
    app: &App,
    principal: &Principal,
    id: Uuid,
) -> Result<(String, DateTime<Utc>)> {
    let secret = new_webhook_secret();
    let cipher = app
        .cipher
        .encrypt(&secret, &deliver::secret_scope(principal.tenant, id))?;
    let mut tx = app.tenant(principal.tenant).await?;
    let until: DateTime<Utc> = sqlx::query_scalar(
        "update webhook_endpoints set previous_secret_cipher = secret_cipher,
            previous_secret_until = now() + interval '24 hours', secret_cipher = $2, updated_at = now()
         where id = $1 returning previous_secret_until",
    )
    .bind(id)
    .bind(cipher)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(not_found)?;
    audit::record(&mut tx, principal, "webhook.secret_rotated", id).await?;
    tx.commit().await?;
    Ok((secret, until))
}

async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Test>,
) -> Result<Json<Value>> {
    let data = samples::sample(&input.kind).ok_or_else(|| {
        let kinds: Vec<&str> = samples::kinds().collect();
        ApiError::validation(format!("There is no sample for `{}`.", input.kind))
            .hint(format!("Use one of: {}.", kinds.join(", ")))
    })?;
    let event = Event {
        id: Uuid::new_v4(),
        kind: input.kind,
        data,
        created_at: Utc::now(),
        target_endpoint_id: Some(id),
        domain_id: None,
        tags: serde_json::Map::new(),
        actor: None,
    };
    let outcome = deliver::deliver_test(&app, principal.tenant, id, &event)
        .await?
        .ok_or_else(not_found)?;
    Ok(Json(json!({
        "object": "webhook_test",
        "id": event.id,
        "type": event.kind,
        "delivered": outcome.error.is_none(),
        "http_status_code": outcome.status,
        "response": outcome.response,
        "error": outcome.error,
        "latency_ms": outcome.latency_ms,
        "payload": event.payload(),
    })))
}

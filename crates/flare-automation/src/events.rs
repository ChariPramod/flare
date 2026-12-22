use crate::{
    audit, contacts, received,
    schema::{Schema, check_event_name, check_text},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result, Tenant, crypto::sha256_hex,
    db::Tx, error::violates, page::PageQuery,
};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

pub const MAX_PAYLOAD: usize = 64 * 1024;
const MAX_KEY: usize = 256;
const OPERATION: &str = "events.send";
const SELECT: &str =
    "select event_definitions.id, event_definitions.name, event_definitions.schema,
    event_definitions.created_at, event_definitions.updated_at from event_definitions where true";

pub fn router() -> Router<App> {
    Router::new()
        .route("/events", post(create).get(list))
        .route("/events/send", post(send))
        .route("/events/received", get(received::list))
        .route(
            "/events/{identifier}",
            get(retrieve).patch(update).delete(remove),
        )
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Definition {
    id: Uuid,
    name: String,
    schema: Option<Value>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Detail {
    object: &'static str,
    #[serde(flatten)]
    definition: Definition,
}

async fn find(tx: &mut Tx, identifier: &str) -> Result<Definition> {
    let mut query = QueryBuilder::new(SELECT);
    match identifier.parse::<Uuid>() {
        Ok(id) => query.push(" and event_definitions.id = ").push_bind(id),
        Err(_) => query
            .push(" and event_definitions.name = ")
            .push_bind(identifier.to_owned()),
    };
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Event"))
}

#[derive(Deserialize)]
struct CreateInput {
    name: String,
    #[serde(default)]
    schema: Value,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<CreateInput>,
) -> Result<Response> {
    check_event_name(&input.name).map_err(ApiError::validation)?;
    let schema = Schema::parse(&input.schema)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into event_definitions(org_id, environment_id, name, schema) values ($1, $2, $3, $4) returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&input.name)
    .bind(schema.map(|schema| json!(schema)))
    .fetch_one(&mut *tx)
    .await
    .map_err(|error| {
        if violates(&error, "event_definitions_org_id_environment_id_name_key") {
            ApiError::conflict(
                "validation_error",
                format!("An event named \"{}\" already exists.", input.name),
            )
        } else {
            error.into()
        }
    })?;
    audit::record(&mut tx, &principal, "event.created", id).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "event", "id": id})),
    )
        .into_response())
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Definition>>> {
    let page = Page::try_from(query)?;
    let mut query = QueryBuilder::new(SELECT);
    page.push(&mut query, "event_definitions");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(identifier): Path<String>,
) -> Result<Json<Detail>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let definition = find(&mut tx, &identifier).await?;
    tx.commit().await?;
    Ok(Json(Detail {
        object: "event",
        definition,
    }))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Path(identifier): Path<String>,
    Body(input): Body<Map<String, Value>>,
) -> Result<Json<Value>> {
    let schema = input
        .get("schema")
        .ok_or_else(|| ApiError::missing_field("schema"))?;
    let schema = Schema::parse(schema)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let definition = find(&mut tx, &identifier).await?;
    sqlx::query("update event_definitions set schema = $2, updated_at = now() where id = $1")
        .bind(definition.id)
        .bind(schema.map(|schema| json!(schema)))
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, &principal, "event.updated", definition.id).await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "event", "id": definition.id})))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path(identifier): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let definition = find(&mut tx, &identifier).await?;
    sqlx::query("delete from event_definitions where id = $1")
        .bind(definition.id)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, &principal, "event.deleted", definition.id).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "event", "id": definition.id, "deleted": true}),
    ))
}

#[derive(Deserialize)]
struct SendInput {
    event: String,
    contact_id: Option<Uuid>,
    email: Option<String>,
    payload: Option<Map<String, Value>>,
}

enum Recipient {
    Id(Uuid),
    Email(String),
}

impl Recipient {
    fn of(input: &SendInput) -> Result<Self> {
        match (input.contact_id, &input.email) {
            (Some(id), None) => Ok(Self::Id(id)),
            (None, Some(email)) => Mailbox::parse(email)
                .map(|mailbox| Self::Email(mailbox.address.to_lowercase()))
                .map_err(|error| ApiError::validation(format!("Invalid `email` field. {error}"))),
            _ => Err(ApiError::validation(
                "Provide either `contact_id` or `email`, and not both.",
            )),
        }
    }

    fn scope(&self) -> String {
        match self {
            Self::Id(id) => id.to_string(),
            Self::Email(email) => email.clone(),
        }
    }
}

fn idempotency_key(
    headers: &HeaderMap,
    event: &str,
    recipient: &Recipient,
) -> Result<Option<String>> {
    let Some(value) = headers.get("idempotency-key") else {
        return Ok(None);
    };
    let key = value.to_str().unwrap_or_default();
    if key.is_empty() || key.len() > MAX_KEY {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "invalid_idempotency_key",
            "Idempotency keys must have between 1 and 256 characters.",
        ));
    }
    Ok(Some(sha256_hex(
        json!([event, recipient.scope(), key]).to_string(),
    )))
}

async fn send(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(input): Body<SendInput>,
) -> Result<Response> {
    check_event_name(&input.event).map_err(ApiError::validation)?;
    let recipient = Recipient::of(&input)?;
    let key = idempotency_key(&headers, &input.event, &recipient)?;
    let mut payload = input.payload.unwrap_or_default();
    check_text("payload", &payload, MAX_PAYLOAD)?;
    let mut tx = app.tenant(principal.tenant).await?;
    if let Some(key) = &key
        && let Some(stored) = replay(&mut tx, &principal, key).await?
    {
        return Ok(accepted(stored, Some("true")));
    }
    let schema: Option<Option<Value>> =
        sqlx::query_scalar("select schema from event_definitions where name = $1")
            .bind(&input.event)
            .fetch_optional(&mut *tx)
            .await?;
    if let Some(schema) = schema.flatten() {
        Schema::deserialize(schema)?.coerce(&input.event, &mut payload)?;
    }
    let contact_id = match recipient {
        Recipient::Email(email) => {
            contacts::find_or_create(&app, &mut tx, principal.tenant, &email, &principal).await?
        }
        Recipient::Id(id) => contacts::load(&mut tx, id)
            .await?
            .filter(|contact| contact.deleted_at.is_none())
            .map(|contact| contact.id)
            .ok_or_else(|| ApiError::not_found("Contact"))?,
    };
    let id = record(
        &mut tx,
        principal.tenant,
        contact_id,
        &input.event,
        &format!("api:{}", Uuid::new_v4()),
        Value::Object(payload),
    )
    .await?;
    let response = json!({"object": "event", "event": input.event, "id": id});
    if let Some(key) = &key {
        store_response(&mut tx, &principal, key, &response).await?;
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(accepted(response, key.map(|_| "false")))
}

fn accepted(body: Value, replayed: Option<&'static str>) -> Response {
    let mut response = (StatusCode::ACCEPTED, Json(body)).into_response();
    if let Some(replayed) = replayed {
        response.headers_mut().insert(
            "idempotent-replayed",
            axum::http::HeaderValue::from_static(replayed),
        );
    }
    response
}

pub async fn record(
    tx: &mut Tx,
    tenant: Tenant,
    contact_id: Uuid,
    name: &str,
    external_id: &str,
    payload: Value,
) -> sqlx::Result<Uuid> {
    sqlx::query_scalar(
        "insert into automation_events(org_id, environment_id, contact_id, name, external_id, data, created_at)
         values ($1, $2, $3, $4, $5, $6, clock_timestamp()) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(contact_id)
    .bind(name)
    .bind(external_id)
    .bind(payload)
    .fetch_one(&mut **tx)
    .await
}

async fn replay(tx: &mut Tx, principal: &Principal, key: &str) -> Result<Option<Value>> {
    let tenant = principal.tenant;
    let free: bool =
        sqlx::query_scalar("select pg_try_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(format!(
                "{}/{}/{OPERATION}/{key}",
                tenant.org_id, tenant.environment_id
            ))
            .fetch_one(&mut **tx)
            .await?;
    if !free {
        return Err(ApiError::conflict(
            "concurrent_idempotent_requests",
            "Another request with this idempotency key is still running.",
        ));
    }
    sqlx::query(
        "delete from idempotency where operation = $1 and key = $2 and expires_at <= now()",
    )
    .bind(OPERATION)
    .bind(key)
    .execute(&mut **tx)
    .await?;
    Ok(
        sqlx::query_scalar("select response from idempotency where operation = $1 and key = $2")
            .bind(OPERATION)
            .bind(key)
            .fetch_optional(&mut **tx)
            .await?,
    )
}

async fn store_response(
    tx: &mut Tx,
    principal: &Principal,
    key: &str,
    response: &Value,
) -> sqlx::Result<()> {
    sqlx::query(
        "insert into idempotency(org_id, environment_id, operation, key, body_hash, response)
         values ($1, $2, $3, $4, $4, $5)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(OPERATION)
    .bind(key)
    .bind(response)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

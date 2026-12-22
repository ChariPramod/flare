mod audience;
mod compose;
mod engine;
mod model;
mod preflight;
mod report;

pub use engine::run;

use crate::{audit, input};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Params, Principal, Result,
    config::DeliveryMode,
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
    extract::parse_value,
    outbox,
    page::PageQuery,
};
use flare_delivery::{EnvironmentSettings, policy::lock_policy};
use flare_mail::{address::Mailbox, schedule};
use model::{Broadcast, Draft, Input, public_status, save_content};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{QueryBuilder, types::Json as Stored};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/broadcasts", get(list).post(create))
        .route(
            "/broadcasts/{id}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/broadcasts/{id}/send", post(send))
        .route("/broadcasts/{id}/cancel", post(cancel))
        .route("/broadcasts/{id}/duplicate", post(duplicate))
        .route("/broadcasts/{id}/test", post(preflight::test))
        .route("/broadcasts/{id}/preflight", get(preflight::check))
        .route("/broadcasts/{id}/recipients", get(report::recipients))
        .route("/broadcasts/{id}/clicked-links", get(report::clicked_links))
        .route("/broadcasts/{id}/statistics", get(report::statistics))
}

async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    draft: &Draft,
    creation: Option<(&str, &str)>,
    source: Option<Uuid>,
) -> Result<Uuid> {
    let id = Uuid::new_v4();
    let (template, version) =
        save_content(tx, principal, id, &draft.name, &draft.content, source).await?;
    sqlx::query(
        "insert into broadcasts(id, org_id, environment_id, name, sender, template_id, template_version, list_id,
            segment_id, topic_id, rate_per_second, reply_to, preview_text, variants, test_percent, winner_metric,
            decide_after_seconds, creation_key, creation_hash, design)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19,
            (select design from broadcasts where id = $20))",
    )
    .bind(id)
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&draft.name)
    .bind(&draft.from)
    .bind(template)
    .bind(version)
    .bind(draft.list_id)
    .bind(draft.segment_id)
    .bind(draft.topic_id)
    .bind(draft.rate_per_second)
    .bind(&draft.reply_to)
    .bind(&draft.preview_text)
    .bind(Stored(&draft.variants))
    .bind(draft.test_percent)
    .bind(draft.winner_metric)
    .bind(draft.decide_after_seconds)
    .bind(creation.map(|(key, _)| key))
    .bind(creation.map(|(_, hash)| hash))
    .bind(source)
    .execute(&mut **tx)
    .await?;
    audit::record(
        tx,
        principal,
        "broadcast.created",
        id,
        json!({"name": draft.name}),
    )
    .await?;
    outbox::emit(
        tx,
        principal.tenant,
        "broadcast.created",
        json!({"id": id, "name": draft.name}),
    )
    .await?;
    Ok(id)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    let key = headers
        .get("idempotency-key")
        .map(|key| key.to_str().unwrap_or_default())
        .map(|key| {
            if key.is_empty() || key.len() > 200 {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "invalid_idempotency_key",
                    "Idempotency keys of broadcasts must have between 1 and 200 characters.",
                ));
            }
            Ok(key)
        })
        .transpose()?;
    let hash = sha256_hex(body.to_string());
    let input: Input = parse_value(body)?;
    if input.scheduled_at.is_some() && !input.send {
        return Err(ApiError::validation(
            "`scheduled_at` needs `send: true`. Leave it out to save a draft.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    if let Some(key) = key {
        let tenant = principal.tenant;
        let lock = format!(
            "{}/{}/broadcast/{key}",
            tenant.org_id, tenant.environment_id
        );
        advisory_lock(&mut tx, &lock).await?;
        let previous: Option<(Uuid, String)> =
            sqlx::query_as("select id, creation_hash from broadcasts where creation_key = $1")
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some((id, previous)) = previous {
            if previous != hash {
                return Err(ApiError::conflict(
                    "invalid_idempotent_request",
                    "This idempotency key was already used with another request body.",
                ));
            }
            return Ok((
                StatusCode::CREATED,
                Json(json!({"object": "broadcast", "id": id})),
            ));
        }
    }
    let scheduled_at = input.scheduled_at.clone();
    let sending = input.send;
    let draft = Draft::create(&mut tx, input).await?;
    let creation = key.map(|key| (key, hash.as_str()));
    let id = insert(&mut tx, &principal, &draft, creation, None).await?;
    if sending {
        launch(&app, &mut tx, &principal, id, scheduled_at.as_deref()).await?;
    }
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "broadcast", "id": id})),
    ))
}

#[derive(sqlx::FromRow)]
struct Summary {
    id: Uuid,
    name: String,
    audience: Option<Uuid>,
    status: String,
    created_at: DateTime<Utc>,
    scheduled_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 100)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, name, coalesce(list_id, segment_id) as audience, status, created_at, scheduled_at, finished_at
         from broadcasts where true",
    );
    page.push(&mut query, "broadcasts");
    let rows: Vec<Summary> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(|row| {
        json!({
            "id": row.id,
            "name": row.name,
            "audience_id": row.audience,
            "segment_id": row.audience,
            "status": public_status(&row.status, row.scheduled_at),
            "created_at": row.created_at,
            "scheduled_at": row.scheduled_at,
            "sent_at": row.finished_at.filter(|_| row.status == "sent"),
        })
    })))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    Ok(Json(Broadcast::find(&mut tx, id).await?.json()))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Input>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::lock(&mut tx, id).await?;
    broadcast.require_draft()?;
    let before = Draft::from(&broadcast);
    let mut draft = before.clone();
    draft.apply(&mut tx, body).await?;
    let (template, version) = if draft.content == before.content {
        (broadcast.template_id, broadcast.template_version)
    } else {
        save_content(&mut tx, &principal, id, &draft.name, &draft.content, None).await?
    };
    sqlx::query(
        "update broadcasts set name = $2, sender = $3, template_id = $4, template_version = $5, list_id = $6,
            segment_id = $7, topic_id = $8, rate_per_second = $9, reply_to = $10, preview_text = $11,
            variants = $12, test_percent = $13, winner_metric = $14, decide_after_seconds = $15, updated_at = now(),
            design = case when $16 then design end
         where id = $1",
    )
    .bind(id)
    .bind(&draft.name)
    .bind(&draft.from)
    .bind(template)
    .bind(version)
    .bind(draft.list_id)
    .bind(draft.segment_id)
    .bind(draft.topic_id)
    .bind(draft.rate_per_second)
    .bind(&draft.reply_to)
    .bind(&draft.preview_text)
    .bind(Stored(&draft.variants))
    .bind(draft.test_percent)
    .bind(draft.winner_metric)
    .bind(draft.decide_after_seconds)
    .bind(draft.content == before.content)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "broadcast", "id": id})))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::lock(&mut tx, id).await?;
    broadcast.require_draft()?;
    sqlx::query("delete from broadcast_recipients where broadcast_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("delete from broadcasts where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        &principal,
        "broadcast.deleted",
        id,
        json!({"name": broadcast.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "broadcast", "id": id, "deleted": true}),
    ))
}

async fn duplicate(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut draft = Draft::from(&Broadcast::find(&mut tx, id).await?);
    let name: String = draft.name.chars().take(190).collect();
    draft.name = format!("{name} (copy)");
    let id = insert(&mut tx, &principal, &draft, None, Some(id)).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "broadcast", "id": id})),
    ))
}

async fn require_sender(app: &App, tx: &mut Tx, principal: &Principal, from: &str) -> Result<()> {
    let sender = Mailbox::parse(from).map_err(|error| ApiError::validation(error.to_string()))?;
    let domain: Option<(Uuid, bool)> =
        sqlx::query_as("select id, status = 'verified' and sending from domains where name = $1")
            .bind(sender.domain())
            .fetch_optional(&mut **tx)
            .await?;
    let captured = EnvironmentSettings::load(app, tx, principal.tenant)
        .await?
        .delivery_mode
        == DeliveryMode::Capture;
    match domain {
        Some((id, ready)) if ready || captured => principal.require_send(id),
        None if captured && principal.domain_id.is_none() => Ok(()),
        _ => Err(ApiError::forbidden(
            "validation_error",
            format!("The `{}` domain is not verified.", sender.domain()),
        )),
    }
}

async fn launch(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    id: Uuid,
    scheduled_at: Option<&str>,
) -> Result<()> {
    let at = scheduled_at
        .map(|value| {
            schedule::parse(value, Utc::now())
                .ok_or_else(|| ApiError::validation(schedule::REQUIREMENT))
        })
        .transpose()?;
    let broadcast = Broadcast::lock(tx, id).await?;
    broadcast.require_draft()?;
    let empty = |variant: &model::Variant| variant.html.is_none() && variant.text.is_none();
    if broadcast.html().is_none()
        && broadcast.text_body.is_none()
        && (broadcast.variants.is_empty() || broadcast.variants.iter().any(empty))
    {
        return Err(ApiError::validation(
            "The broadcast has no content. Add `html` or `text` before sending it.",
        ));
    }
    if let Some(message) = audience::deleted_choice(tx, &broadcast).await? {
        return Err(ApiError::validation(message));
    }
    require_sender(app, tx, principal, &broadcast.sender).await?;
    let at: DateTime<Utc> = sqlx::query_scalar(
        "update broadcasts set status = 'scheduled', scheduled_at = coalesce($2, now()), next_dispatch_at = coalesce($2, now()),
            audience_pending = true, error = null, updated_at = now() where id = $1 returning scheduled_at",
    )
    .bind(id)
    .bind(at)
    .fetch_one(&mut **tx)
    .await?;
    audit::record(
        tx,
        principal,
        "broadcast.scheduled",
        id,
        json!({"scheduled_at": at}),
    )
    .await?;
    outbox::emit(
        tx,
        principal.tenant,
        "broadcast.scheduled",
        json!({"id": id, "scheduled_at": at}),
    )
    .await?;
    Ok(())
}

#[derive(Deserialize)]
struct Send {
    scheduled_at: Option<String>,
}

async fn send(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Send>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    launch(&app, &mut tx, &principal, id, body.scheduled_at.as_deref()).await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "broadcast", "id": id})))
}

async fn cancel(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let broadcast = Broadcast::lock(&mut tx, id).await?;
    let waiting = broadcast.status == "scheduled"
        && public_status(&broadcast.status, broadcast.scheduled_at) == "scheduled";
    match broadcast.status.as_str() {
        "canceled" => return Ok(Json(json!({"object": "broadcast", "id": id}))),
        "scheduled" if waiting => {
            sqlx::query("delete from broadcast_recipients where broadcast_id = $1")
                .bind(id)
                .execute(&mut *tx)
                .await?;
            sqlx::query(
                "update broadcasts set status = 'draft', scheduled_at = null, next_dispatch_at = null,
                    audience_pending = false, updated_at = now() where id = $1",
            )
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        "scheduled" | "sending" => stop(&mut tx, &principal, id).await?,
        _ => {
            return Err(ApiError::validation(format!(
                "Only scheduled or sending broadcasts can be canceled. This one is {}.",
                public_status(&broadcast.status, broadcast.scheduled_at)
            )));
        }
    }
    audit::record(&mut tx, &principal, "broadcast.canceled", id, json!({})).await?;
    outbox::emit(
        &mut tx,
        principal.tenant,
        "broadcast.canceled",
        json!({"id": id}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "broadcast", "id": id})))
}

async fn stop(tx: &mut Tx, principal: &Principal, id: Uuid) -> Result<()> {
    sqlx::query(
        "update broadcasts set status = 'canceled', finished_at = now(), next_dispatch_at = null, updated_at = now()
         where id = $1",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update broadcast_recipients set status = 'canceled' where broadcast_id = $1 and status = 'pending'",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    let messages: Vec<Uuid> = sqlx::query_scalar(
        "with waiting as materialized (
            select id from messages where broadcast_id = $1 and status in ('queued', 'scheduled', 'held')
                and delivery_started_at is null and claim_id is null for update skip locked)
         update messages set status = 'canceled', last_event = 'canceled', hold_reason = null,
            delivery_finished_at = now(), updated_at = now() where id in (select id from waiting) returning id",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    sqlx::query(
        "update message_recipients set status = 'canceled' where message_id = any($1) and status = 'queued'",
    )
    .bind(&messages)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update sending_quota set state = 'released' where org_id = $1 and message_id = any($2) and state = 'reserved'",
    )
    .bind(principal.tenant.org_id)
    .bind(&messages)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data)
         select $1, $2, 'email.canceled', jsonb_build_object('email_id', message) from unnest($3::uuid[]) as message",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&messages)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

use crate::{audit, input};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, auth::Actor,
    crypto::new_api_key, db::Tx, page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_NAME: usize = 120;
const ALL: i64 = 1000;
const DEFAULT_OVERLAP: Duration = Duration::hours(24);
const MAX_OVERLAP: Duration = Duration::days(30);
const SELECT: &str = "select id, name, prefix, permission, domain_id, can_manage_keys, rate_limit, rate_burst, created_at,
    last_used_at, expires_at from api_keys where revoked_at is null";

pub fn router() -> Router<App> {
    Router::new()
        .route("/api-keys", post(create).get(list))
        .route("/api-keys/{id}", get(retrieve).patch(update).delete(revoke))
        .route("/api-keys/{id}/rotate", post(rotate))
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Permission {
    #[default]
    FullAccess,
    SendingAccess,
}

impl Permission {
    fn as_str(self) -> &'static str {
        match self {
            Self::FullAccess => "full_access",
            Self::SendingAccess => "sending_access",
        }
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct ApiKey {
    id: Uuid,
    name: String,
    prefix: String,
    permission: String,
    domain_id: Option<Uuid>,
    can_manage_keys: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
}

fn check_name(name: &str) -> Result<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME {
        return Err(ApiError::validation(format!(
            "The `name` field must have between 1 and {MAX_NAME} characters."
        )));
    }
    Ok(name.to_owned())
}

fn check_rates(app: &App, limit: Option<i32>, burst: Option<i32>) -> Result<()> {
    let highest = app.config.rate_max;
    for (field, value) in [("rate_limit", limit), ("rate_burst", burst)] {
        if value.is_some_and(|value| !(1..=highest).contains(&value)) {
            return Err(ApiError::validation(format!(
                "The `{field}` field must be between 1 and {highest} requests per second."
            ))
            .hint("The operator of the server sets the highest rate with API_RATE_MAX."));
        }
    }
    Ok(())
}

fn check_expiry(expires_at: Option<DateTime<Utc>>) -> Result<()> {
    if expires_at.is_some_and(|at| at <= Utc::now()) {
        return Err(ApiError::validation(
            "The `expires_at` field must be in the future.",
        ));
    }
    Ok(())
}

fn require_session(principal: &Principal) -> Result<()> {
    match principal.actor {
        Actor::Session { .. } => Ok(()),
        Actor::ApiKey { .. } => Err(ApiError::forbidden(
            "invalid_permission",
            "Only a dashboard session can issue a key with these rights.",
        )
        .hint("Create or rotate this key from the dashboard.")),
    }
}

#[derive(Deserialize)]
struct Create {
    name: String,
    #[serde(default)]
    permission: Option<Permission>,
    #[serde(default, alias = "domainId")]
    domain_id: Option<Uuid>,
    #[serde(default)]
    can_manage_keys: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    expires_at: Option<DateTime<Utc>>,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require_key_management()?;
    let name = check_name(&input.name)?;
    check_rates(&app, input.rate_limit, input.rate_burst)?;
    check_expiry(input.expires_at)?;
    let permission = input.permission.unwrap_or_default();
    if input.domain_id.is_some() && permission != Permission::SendingAccess {
        return Err(ApiError::validation(
            "Only keys with the `sending_access` permission can be restricted to a domain.",
        ));
    }
    if input.can_manage_keys {
        require_session(&principal)?;
        if permission != Permission::FullAccess {
            return Err(ApiError::validation(
                "Only keys with the `full_access` permission can manage API keys.",
            ));
        }
    }
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    if let Some(domain_id) = input.domain_id {
        let known: bool = sqlx::query_scalar("select exists(select 1 from domains where id = $1)")
            .bind(domain_id)
            .fetch_one(&mut *tx)
            .await?;
        if !known {
            return Err(ApiError::not_found("Domain"));
        }
    }
    let key = new_api_key();
    let created_by = match principal.actor {
        Actor::Session { user_id, .. } => Some(user_id),
        Actor::ApiKey { .. } => None,
    };
    let id: Uuid = sqlx::query_scalar(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id, created_by,
            rate_limit, rate_burst, can_manage_keys, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&name)
    .bind(&key.hash)
    .bind(&key.prefix)
    .bind(permission.as_str())
    .bind(input.domain_id)
    .bind(created_by)
    .bind(input.rate_limit)
    .bind(input.rate_burst)
    .bind(input.can_manage_keys)
    .bind(input.expires_at)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "api_key.created",
        Some(id),
        json!({
            "permission": permission.as_str(),
            "domain_id": input.domain_id,
            "can_manage_keys": input.can_manage_keys,
        }),
    )
    .await?;
    let created = load(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issued(&created, &key.token)?)))
}

fn issued(key: &ApiKey, token: &str) -> Result<Value> {
    let mut body = serde_json::to_value(key)?;
    body["object"] = "api_key".into();
    body["token"] = token.into();
    Ok(body)
}

async fn load(tx: &mut Tx, id: Uuid) -> Result<ApiKey> {
    let mut query = QueryBuilder::new(SELECT);
    query.push(" and id = ").push_bind(id);
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("API key"))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<ApiKey>>> {
    principal.require_key_management()?;
    let everything = query.limit.is_none();
    let mut page = Page::try_from(query)?;
    if everything {
        page.limit = ALL;
    }
    let mut query = QueryBuilder::new(SELECT);
    page.push(&mut query, "api_keys");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let key = load(&mut tx, id).await?;
    tx.commit().await?;
    let mut body = serde_json::to_value(key)?;
    body["object"] = "api_key".into();
    Ok(Json(body))
}

#[derive(Deserialize)]
struct Update {
    name: Option<String>,
    #[serde(default, deserialize_with = "input::nullable")]
    rate_limit: Option<Option<i32>>,
    #[serde(default, deserialize_with = "input::nullable")]
    rate_burst: Option<Option<i32>>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Update>,
) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let name = input.name.as_deref().map(check_name).transpose()?;
    check_rates(&app, input.rate_limit.flatten(), input.rate_burst.flatten())?;
    if name.is_none() && input.rate_limit.is_none() && input.rate_burst.is_none() {
        return Err(ApiError::missing_field("name")
            .hint("You can change `name`, `rate_limit` and `rate_burst`."));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let updated = sqlx::query(
        "update api_keys set name = coalesce($2, name),
            rate_limit = case when $3 then $4 else rate_limit end,
            rate_burst = case when $5 then $6 else rate_burst end
         where id = $1 and revoked_at is null",
    )
    .bind(id)
    .bind(&name)
    .bind(input.rate_limit.is_some())
    .bind(input.rate_limit.flatten())
    .bind(input.rate_burst.is_some())
    .bind(input.rate_burst.flatten())
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if updated == 0 {
        return Err(ApiError::not_found("API key"));
    }
    audit::record(
        &mut tx,
        &principal,
        "api_key.updated",
        Some(id),
        json!({"name": name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "api_key", "id": id})))
}

async fn revoke(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let revoked =
        sqlx::query("update api_keys set revoked_at = now() where id = $1 and revoked_at is null")
            .bind(id)
            .execute(&mut *tx)
            .await?
            .rows_affected();
    if revoked == 0 {
        return Err(ApiError::not_found("API key"));
    }
    audit::record(&mut tx, &principal, "api_key.revoked", Some(id), json!({})).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "api_key", "id": id, "deleted": true}),
    ))
}

#[derive(Deserialize)]
struct Rotate {
    overlap: Option<String>,
    expires_at: Option<DateTime<Utc>>,
}

async fn rotate(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Rotate>,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require_key_management()?;
    check_expiry(input.expires_at)?;
    let overlap = match &input.overlap {
        None => DEFAULT_OVERLAP,
        Some(value) => input::duration(value)
            .filter(|overlap| *overlap <= MAX_OVERLAP)
            .ok_or_else(|| {
                ApiError::validation(
                    "The `overlap` field must be a duration such as `0s`, `30m`, `24h` or `7 days`, up to 30 days.",
                )
            })?,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let current = load(&mut tx, id).await?;
    let (replaced, bound, publishes): (bool, bool, bool) = sqlx::query_as(
        "select replaced_by is not null, mail_traffic_class is not null or critical_sending, allow_publish
         from api_keys where id = $1 for update",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if current.can_manage_keys || publishes {
        require_session(&principal)?;
    }
    if replaced {
        return Err(ApiError::conflict(
            "api_key_already_rotated",
            "This API key was already rotated.",
        )
        .hint("Rotate the key that replaced it, or revoke this one."));
    }
    if bound {
        return Err(ApiError::forbidden(
            "operator_approval_required",
            "This API key has operator-approved sending rights that a new key cannot inherit.",
        )
        .hint("Create a new key, ask your operator to approve it, then revoke this one."));
    }
    let key = new_api_key();
    let new_id: Uuid = sqlx::query_scalar(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id, created_by,
            rate_limit, rate_burst, allow_publish, can_manage_keys, expires_at)
         select org_id, environment_id, name, $2, $3, permission, domain_id, created_by, rate_limit, rate_burst,
            allow_publish, can_manage_keys, coalesce($4, now() + (expires_at - created_at))
         from api_keys where id = $1 returning id",
    )
    .bind(id)
    .bind(&key.hash)
    .bind(&key.prefix)
    .bind(input.expires_at)
    .fetch_one(&mut *tx)
    .await?;
    let previous_expires_at: DateTime<Utc> = sqlx::query_scalar(
        "update api_keys set replaced_by = $2, expires_at = least(expires_at, now() + make_interval(secs => $3))
         where id = $1 returning expires_at",
    )
    .bind(id)
    .bind(new_id)
    .bind(overlap.num_seconds() as f64)
    .fetch_one(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "api_key.rotated",
        Some(id),
        json!({"replaced_by": new_id}),
    )
    .await?;
    let created = load(&mut tx, new_id).await?;
    tx.commit().await?;
    let mut body = issued(&created, &key.token)?;
    body["previous"] = json!({"id": id, "expires_at": previous_expires_at});
    Ok((StatusCode::CREATED, Json(body)))
}

pub async fn revoke_expired(app: App) -> anyhow::Result<u64> {
    sqlx::query(
        "update api_keys set revoked_at = expires_at where revoked_at is null and expires_at <= now()",
    )
    .execute(&app.db)
    .await?;
    Ok(0)
}

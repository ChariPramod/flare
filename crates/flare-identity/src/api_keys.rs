use crate::{
    audit,
    input::{bad, given, person},
    usage,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    http::StatusCode,
    routing::{delete, get, post},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result,
    auth::{Action, Actor, stored_key_hash},
    client,
    crypto::new_api_key,
    db::Tx,
    input::{duration, nullable},
    page::PageQuery,
    v1,
};
use ipnet::IpNet;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_NAME: usize = 120;
const MAX_ADDRESSES: usize = 100;
const ALL: i64 = 1000;
const DEFAULT_OVERLAP: Duration = Duration::hours(24);
const MAX_OVERLAP: Duration = Duration::days(30);
const SELECT: &str = "select id, name, prefix, permission, domain_id, can_manage_keys, allow_publish, rate_limit, rate_burst,
    allowed_ips, created_at, last_used_at, last_used_ip, expires_at, replaced_by,
    case when expires_at <= least(revoked_at, now()) then expires_at else revoked_at end as revoked_at,
    case when expires_at <= least(revoked_at, now()) then 'expired'
        when revoked_at is not null then 'revoked' else 'active' end as status
    from api_keys where ";

pub fn router() -> Router<App> {
    Router::new()
        .route("/api-keys", post(create).get(list))
        .route("/api-keys/{id}", get(retrieve).patch(update).delete(revoke))
        .route("/api-keys/{id}/rotate", post(rotate))
        .route("/api-keys/{id}/usage", get(usage::usage))
        .route("/v1/api-keys", get(list_v1).post(create_v1))
        .route("/v1/api-keys/{id}", delete(revoke_v1))
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Permission {
    #[default]
    FullAccess,
    SendingAccess,
    ReadOnly,
}

impl Permission {
    fn as_str(self) -> &'static str {
        match self {
            Self::FullAccess => "full_access",
            Self::SendingAccess => "sending_access",
            Self::ReadOnly => "read_only",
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
    allow_publish: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    allowed_ips: Vec<String>,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    last_used_ip: Option<String>,
    expires_at: Option<DateTime<Utc>>,
    status: String,
    revoked_at: Option<DateTime<Utc>>,
    replaced_by: Option<Uuid>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Shown {
    #[default]
    Active,
    Revoked,
    All,
}

impl Shown {
    fn condition(self) -> &'static str {
        match self {
            Self::Active => "revoked_at is null and (expires_at is null or expires_at > now())",
            Self::Revoked => "(revoked_at is not null or expires_at <= now())",
            Self::All => "true",
        }
    }
}

#[derive(Deserialize)]
struct Filter {
    #[serde(default)]
    status: Shown,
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

fn check_addresses(addresses: &[String]) -> Result<Vec<String>> {
    if addresses.len() > MAX_ADDRESSES {
        return Err(ApiError::validation(format!(
            "The `allowed_ips` can have at most {MAX_ADDRESSES} entries."
        )));
    }
    let mut networks = addresses
        .iter()
        .map(|address| {
            client::network(address).ok_or_else(|| {
                ApiError::validation(format!(
                    "The `allowed_ips` entry {address:?} is not an IP address or a CIDR range."
                ))
                .hint("Use an address such as `203.0.113.9` or a range such as `203.0.113.0/24`.")
            })
        })
        .collect::<Result<Vec<_>>>()?;
    networks.sort();
    networks.dedup();
    Ok(networks
        .iter()
        .map(
            |network| match network.prefix_len() == network.max_prefix_len() {
                true => network.addr().to_string(),
                false => network.to_string(),
            },
        )
        .collect())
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

struct Reach {
    networks: Vec<IpNet>,
    expires_at: Option<DateTime<Utc>>,
}

impl Reach {
    async fn of(tx: &mut Tx, principal: &Principal) -> Result<Self> {
        let own: Option<(Vec<String>, Option<DateTime<Utc>>)> =
            sqlx::query_as("select allowed_ips, expires_at from api_keys where id = $1")
                .bind(principal.key_id())
                .fetch_optional(&mut **tx)
                .await?;
        let (addresses, expires_at) = own.unwrap_or_default();
        Ok(Self {
            networks: networks(&addresses),
            expires_at,
        })
    }

    fn check_addresses(&self, addresses: &[String]) -> Result<()> {
        let inside = |wanted: &IpNet| self.networks.iter().any(|own| own.contains(wanted));
        if self.networks.is_empty()
            || (!addresses.is_empty() && networks(addresses).iter().all(inside))
        {
            return Ok(());
        }
        Err(ApiError::forbidden(
            "invalid_permission",
            "This API key works from a list of addresses, and cannot give another key more than that.",
        )
        .hint("Set `allowed_ips` to addresses on the list of this key, or use the dashboard."))
    }

    fn check_expiry(&self, expires_at: Option<DateTime<Utc>>) -> Result<()> {
        if self
            .expires_at
            .is_none_or(|own| expires_at.is_some_and(|at| at <= own))
        {
            return Ok(());
        }
        Err(ApiError::forbidden(
            "invalid_permission",
            "This API key expires, and cannot make a key that works longer than itself.",
        )
        .hint("Set `expires_at` to the expiry of this key or earlier, or use the dashboard."))
    }
}

fn networks(addresses: &[String]) -> Vec<IpNet> {
    addresses
        .iter()
        .filter_map(|address| client::network(address))
        .collect()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
    #[serde(default)]
    permission: Option<Permission>,
    #[serde(default, alias = "domainId")]
    domain_id: Option<Uuid>,
    #[serde(default)]
    can_manage_keys: bool,
    #[serde(default)]
    allow_publish: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    #[serde(default)]
    allowed_ips: Vec<String>,
    expires_at: Option<DateTime<Utc>>,
}

struct NewKey {
    name: String,
    permission: Permission,
    domain_id: Option<Uuid>,
    can_manage_keys: bool,
    allow_publish: bool,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    allowed_ips: Vec<String>,
    expires_at: Option<DateTime<Utc>>,
}

async fn insert(tx: &mut Tx, principal: &Principal, new: &NewKey) -> Result<(Uuid, String)> {
    let key = new_api_key();
    let created_by = match principal.actor {
        Actor::Session { user_id, .. } => Some(user_id),
        Actor::ApiKey { .. } => None,
    };
    let restricted = new.permission == Permission::ReadOnly || !new.allowed_ips.is_empty();
    let id = sqlx::query_scalar(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id, created_by,
            rate_limit, rate_burst, can_manage_keys, allow_publish, allowed_ips, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&new.name)
    .bind(stored_key_hash(&key.hash, restricted))
    .bind(&key.prefix)
    .bind(new.permission.as_str())
    .bind(new.domain_id)
    .bind(created_by)
    .bind(new.rate_limit)
    .bind(new.rate_burst)
    .bind(new.can_manage_keys)
    .bind(new.allow_publish)
    .bind(&new.allowed_ips)
    .bind(new.expires_at)
    .fetch_one(&mut **tx)
    .await?;
    Ok((id, key.token))
}

async fn knows_domain(tx: &mut Tx, domain_id: Option<Uuid>) -> sqlx::Result<bool> {
    match domain_id {
        None => Ok(true),
        Some(id) => {
            sqlx::query_scalar("select exists(select 1 from domains where id = $1)")
                .bind(id)
                .fetch_one(&mut **tx)
                .await
        }
    }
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
    if input.allow_publish {
        require_session(&principal)?;
        principal.require(Action::Publish)?;
        if permission != Permission::FullAccess {
            return Err(ApiError::validation(
                "Only keys with the `full_access` permission can publish.",
            ));
        }
    }
    let new = NewKey {
        name,
        permission,
        domain_id: input.domain_id,
        can_manage_keys: input.can_manage_keys,
        allow_publish: input.allow_publish,
        rate_limit: input.rate_limit,
        rate_burst: input.rate_burst,
        allowed_ips: check_addresses(&input.allowed_ips)?,
        expires_at: input.expires_at,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let reach = Reach::of(&mut tx, &principal).await?;
    reach.check_addresses(&new.allowed_ips)?;
    reach.check_expiry(new.expires_at)?;
    if !knows_domain(&mut tx, new.domain_id).await? {
        return Err(ApiError::not_found("Domain"));
    }
    let (id, token) = insert(&mut tx, &principal, &new).await?;
    audit::record(
        &mut tx,
        &principal,
        "api_key.created",
        id,
        json!({
            "permission": permission.as_str(),
            "domain_id": input.domain_id,
            "can_manage_keys": new.can_manage_keys,
            "allow_publish": new.allow_publish,
            "allowed_ips": new.allowed_ips,
        }),
    )
    .await?;
    let created = load(&mut tx, id, Shown::Active).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(issued(&created, &token)?)))
}

fn issued(key: &ApiKey, token: &str) -> Result<Value> {
    let mut body = serde_json::to_value(key)?;
    body["object"] = "api_key".into();
    body["token"] = token.into();
    Ok(body)
}

async fn load(tx: &mut Tx, id: Uuid, shown: Shown) -> Result<ApiKey> {
    let mut query = QueryBuilder::new(SELECT);
    query
        .push(shown.condition())
        .push(" and id = ")
        .push_bind(id);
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
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<ApiKey>>> {
    principal.require_key_management()?;
    let everything = query.limit.is_none();
    let mut page = Page::try_from(query)?;
    if everything {
        page.limit = ALL;
    }
    let mut query = QueryBuilder::new(SELECT);
    query.push(filter.status.condition());
    page.push(&mut query, "api_keys");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let key = load(&mut tx, id, Shown::All).await?;
    tx.commit().await?;
    let mut body = serde_json::to_value(key)?;
    body["object"] = "api_key".into();
    Ok(Json(body))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    name: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    rate_limit: Option<Option<i32>>,
    #[serde(default, deserialize_with = "nullable")]
    rate_burst: Option<Option<i32>>,
    allowed_ips: Option<Vec<String>>,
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
    let addresses = input
        .allowed_ips
        .as_deref()
        .map(check_addresses)
        .transpose()?;
    if name.is_none()
        && input.rate_limit.is_none()
        && input.rate_burst.is_none()
        && addresses.is_none()
    {
        return Err(ApiError::missing_field("name")
            .hint("You can change `name`, `rate_limit`, `rate_burst` and `allowed_ips`."));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    if let Some(addresses) = &addresses {
        Reach::of(&mut tx, &principal)
            .await?
            .check_addresses(addresses)?;
    }
    let updated = sqlx::query(
        "update api_keys set name = coalesce($2, name),
            rate_limit = case when $3 then $4 else rate_limit end,
            rate_burst = case when $5 then $6 else rate_burst end,
            allowed_ips = coalesce($7, allowed_ips),
            token_hash = case
                when permission = 'read_only' or cardinality(coalesce($7, allowed_ips)) > 0
                then 'restricted:' || replace(token_hash, 'restricted:', '')
                else replace(token_hash, 'restricted:', '')
            end
         where id = $1 and revoked_at is null and (expires_at is null or expires_at > now())",
    )
    .bind(id)
    .bind(&name)
    .bind(input.rate_limit.is_some())
    .bind(input.rate_limit.flatten())
    .bind(input.rate_burst.is_some())
    .bind(input.rate_burst.flatten())
    .bind(&addresses)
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
        id,
        json!({"name": name, "allowed_ips": addresses}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "api_key", "id": id})))
}

async fn revoke(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require_key_management()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let revoked = sqlx::query(
        "update api_keys set revoked_at = now()
         where id = $1 and revoked_at is null and (expires_at is null or expires_at > now())",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if revoked == 0 {
        return Err(ApiError::not_found("API key"));
    }
    audit::record(&mut tx, &principal, "api_key.revoked", id, json!({})).await?;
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
        Some(value) => duration(value)
            .filter(|overlap| *overlap <= MAX_OVERLAP)
            .ok_or_else(|| {
                ApiError::validation(
                    "The `overlap` field must be a duration such as `0s`, `30m`, `24h` or `7 days`, up to 30 days.",
                )
            })?,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let current = load(&mut tx, id, Shown::Active).await?;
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
    if publishes {
        principal.require(Action::Publish)?;
    }
    let expires_at = input.expires_at.or(current
        .expires_at
        .map(|at| Utc::now() + (at - current.created_at)));
    let reach = Reach::of(&mut tx, &principal).await?;
    reach.check_addresses(&current.allowed_ips)?;
    reach.check_expiry(expires_at)?;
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
    let restricted = current.permission == "read_only" || !current.allowed_ips.is_empty();
    let new_id: Uuid = sqlx::query_scalar(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id, created_by,
            rate_limit, rate_burst, allow_publish, can_manage_keys, allowed_ips, expires_at)
         select org_id, environment_id, name, $2, $3, permission, domain_id, created_by, rate_limit, rate_burst,
            allow_publish, can_manage_keys, allowed_ips, $4
         from api_keys where id = $1 returning id",
    )
    .bind(id)
    .bind(stored_key_hash(&key.hash, restricted))
    .bind(&key.prefix)
    .bind(expires_at)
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
        id,
        json!({"replaced_by": new_id}),
    )
    .await?;
    let created = load(&mut tx, new_id, Shown::Active).await?;
    tx.commit().await?;
    let mut body = issued(&created, &key.token)?;
    body["previous"] = json!({"id": id, "expires_at": previous_expires_at});
    Ok((StatusCode::CREATED, Json(body)))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct KeyV1 {
    id: Uuid,
    name: String,
    prefix: String,
    permission: String,
    domain_id: Option<Uuid>,
    rate_limit: Option<i32>,
    rate_burst: Option<i32>,
    allow_publish: bool,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
}

fn require_v1(principal: &Principal) -> Result<()> {
    principal.require(Action::ManageKeys)?;
    person(principal).map(|_| ())
}

async fn list_v1(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<KeyV1>>> {
    require_v1(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let keys = sqlx::query_as(
        "select id, name, prefix, permission, domain_id, rate_limit, rate_burst, allow_publish, created_at,
            last_used_at, revoked_at from api_keys order by created_at desc",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(keys))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateV1 {
    name: String,
    permission: Permission,
    #[serde(default, deserialize_with = "given")]
    domain_id: Option<Uuid>,
    #[serde(default)]
    allow_publish: bool,
    #[serde(default, deserialize_with = "given")]
    rate_limit: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    rate_burst: Option<i32>,
}

async fn create_v1(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    v1::Body(input): v1::Body<CreateV1>,
) -> Result<(StatusCode, Json<Value>)> {
    require_v1(&principal)?;
    let name = check_name(&input.name).map_err(v1::bad_request)?;
    check_rates(&app, input.rate_limit, input.rate_burst).map_err(v1::bad_request)?;
    if input.permission == Permission::ReadOnly {
        return Err(bad("Create `read_only` keys with `POST /api-keys`."));
    }
    if input.domain_id.is_some() && input.permission != Permission::SendingAccess {
        return Err(bad("Only sending keys may be domain scoped"));
    }
    if input.allow_publish
        && (!principal.can(Action::Publish) || input.permission != Permission::FullAccess)
    {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Only an authorized owner/admin session may delegate publication to an unscoped full-access key",
        ));
    }
    let new = NewKey {
        name,
        permission: input.permission,
        domain_id: input.domain_id,
        can_manage_keys: false,
        allow_publish: input.allow_publish,
        rate_limit: input.rate_limit,
        rate_burst: input.rate_burst,
        allowed_ips: Vec::new(),
        expires_at: None,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    if !knows_domain(&mut tx, new.domain_id).await? {
        return Err(bad("Domain does not exist in this environment"));
    }
    let (id, token) = insert(&mut tx, &principal, &new).await?;
    let detail = json!({"allow_publish": new.allow_publish});
    audit::record(&mut tx, &principal, "api_key.created", id, detail).await?;
    let created = load(&mut tx, id, Shown::Active).await?;
    tx.commit().await?;
    let body = json!({
        "id": id,
        "name": created.name,
        "prefix": created.prefix,
        "permission": created.permission,
        "domain_id": created.domain_id,
        "rate_limit": created.rate_limit,
        "rate_burst": created.rate_burst,
        "allow_publish": new.allow_publish,
        "created_at": created.created_at,
        "token": token,
    });
    Ok((StatusCode::CREATED, Json(body)))
}

async fn revoke_v1(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    v1::Id(id): v1::Id,
) -> Result<Json<Value>> {
    require_v1(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let revoked =
        sqlx::query("update api_keys set revoked_at = coalesce(revoked_at, now()) where id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
    if revoked.rows_affected() == 0 {
        return Err(ApiError::not_found("API key"));
    }
    audit::record(&mut tx, &principal, "api_key.revoked", id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "revoked": true})))
}

pub async fn revoke_expired(app: App) -> anyhow::Result<u64> {
    sqlx::query(
        "update api_keys set revoked_at = expires_at where revoked_at is null and expires_at <= now()",
    )
    .execute(&app.db)
    .await?;
    Ok(0)
}

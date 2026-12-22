mod claim;
mod diagnose;
mod dmarc;
mod health;
mod model;
mod records;
mod reports;
mod rotate;
mod verification;
mod zone;

use crate::audit;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result, Tenant, config::is_region,
    db::Tx, dkim_keys::DkimPair, outbox, page::PageQuery,
};
use flare_mail::address::domain_name;
use model::COLUMNS;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{QueryBuilder, types::Json as Jsonb};
use uuid::Uuid;

pub use model::{Domain, load};
pub use verification::{check_due, owned_elsewhere};

const ALL: i64 = 1000;
const DEFAULT_REGION: &str = "us-east-1";

pub fn router() -> Router<App> {
    Router::new()
        .route("/domains", post(create).get(list))
        .route("/domains/claim", post(claim::create))
        .route("/domains/{id}", get(retrieve).patch(update).delete(remove))
        .route("/domains/{id}/verify", post(verify))
        .route("/domains/{id}/claim", get(claim::retrieve))
        .route("/domains/{id}/claim/verify", post(claim::verify))
        .route("/domains/{id}/dns", get(zone::export))
        .route("/domains/{id}/zone-file", get(zone::file))
        .route("/domains/{id}/dmarc", get(reports::show))
        .route("/domains/{id}/dmarc/reports", post(reports::upload))
        .route("/domains/{id}/health", get(health::health))
        .route("/domains/{id}/dkim/rotate", post(rotate::rotate))
        .route("/domains/{id}/forge", post(forge))
        .route("/domains/{id}/connect-link", get(connect_link))
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Switch {
    Enabled,
    Disabled,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Tls {
    Opportunistic,
    Enforced,
}

#[derive(Default, Deserialize)]
pub struct Capabilities {
    pub sending: Option<Switch>,
    pub receiving: Option<Switch>,
}

#[derive(Deserialize)]
pub struct Settings {
    #[serde(alias = "openTracking")]
    pub open_tracking: Option<bool>,
    #[serde(alias = "clickTracking")]
    pub click_tracking: Option<bool>,
    #[serde(alias = "trackingSubdomain")]
    pub tracking_subdomain: Option<String>,
    #[serde(alias = "customReturnPath")]
    pub custom_return_path: Option<String>,
    pub tls: Option<Tls>,
    #[serde(default)]
    pub capabilities: Capabilities,
}

#[derive(Deserialize)]
pub struct Create {
    pub name: String,
    pub region: Option<String>,
    #[serde(flatten)]
    pub settings: Settings,
}

pub struct New {
    pub name: String,
    region: String,
    keys: Keys,
    settings: Settings,
}

struct Keys {
    selector: String,
    public: String,
    cipher: String,
}

async fn generate_keys(app: &App, tenant: Tenant) -> Result<Keys> {
    let pair = tokio::task::spawn_blocking(DkimPair::generate_rsa)
        .await
        .map_err(ApiError::internal)??;
    Ok(Keys {
        selector: format!("flare{}", &Uuid::new_v4().simple().to_string()[..12]),
        public: pair.public_key,
        cipher: app.cipher.encrypt(
            &pair.private_pem,
            &format!("{}/{}", tenant.org_id, tenant.environment_id),
        )?,
    })
}

fn label(field: &str, value: &str) -> Result<String> {
    let value = value.trim().to_ascii_lowercase();
    let valid = (1..=63).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        && !value.starts_with('-')
        && !value.ends_with('-');
    if !valid {
        return Err(ApiError::validation(format!(
            "The `{field}` field must be one host label, such as `send`, without dots."
        )));
    }
    Ok(value)
}

fn check_name(value: &str) -> Result<String> {
    let name = domain_name(value.trim().trim_end_matches('.')).map_err(|_| {
        ApiError::validation("The `name` field must be a domain name such as `example.com`.")
            .hint("Leave out `https://`, paths and email addresses.")
    })?;
    if psl::domain_str(&name).is_none() {
        return Err(ApiError::validation(format!(
            "`{name}` is a public suffix, so nobody can own it. Add a domain below it."
        )));
    }
    Ok(name)
}

impl Settings {
    pub fn apply(self, domain: &mut Domain, default_return_path: &str) -> Result<()> {
        if let Some(value) = self.custom_return_path {
            domain.return_path = Some(label("custom_return_path", &value)?);
        }
        if let Some(value) = self.tracking_subdomain {
            domain.tracking_subdomain = label("tracking_subdomain", &value)?;
        }
        if let Some(value) = self.open_tracking {
            domain.open_tracking = value;
        }
        if let Some(value) = self.click_tracking {
            domain.click_tracking = value;
        }
        if let Some(value) = self.tls {
            domain.enforce_tls = value == Tls::Enforced;
        }
        if let Some(value) = self.capabilities.sending {
            domain.sending = value == Switch::Enabled;
        }
        if let Some(value) = self.capabilities.receiving {
            domain.receiving = value == Switch::Enabled;
        }
        if !domain.sending && !domain.receiving {
            return Err(ApiError::validation(
                "At least one of the `sending` and `receiving` capabilities must be enabled.",
            ));
        }
        let return_path = domain.return_path.as_deref().unwrap_or(default_return_path);
        if domain.tracked() && return_path == domain.tracking_subdomain {
            return Err(ApiError::validation(
                "The `tracking_subdomain` and `custom_return_path` fields must be different.",
            ));
        }
        Ok(())
    }
}

fn choose_region(here: Option<&str>, asked: Option<String>) -> Result<String> {
    let region = asked.unwrap_or_else(|| here.unwrap_or(DEFAULT_REGION).into());
    if !is_region(&region) {
        return Err(ApiError::validation(
            "The `region` field must be a region name such as `us-east-1`.",
        ));
    }
    match here {
        Some(here) if here != region => Err(ApiError::validation(format!(
            "Mail is sent from `{here}` here. Use that `region`, or leave it out."
        ))),
        _ => Ok(region),
    }
}

pub async fn prepare(app: &App, principal: &Principal, input: Create) -> Result<New> {
    let name = check_name(&input.name)?;
    let region = choose_region(app.config.region.as_deref(), input.region)?;
    Ok(New {
        name,
        region,
        keys: generate_keys(app, principal.tenant).await?,
        settings: input.settings,
    })
}

pub async fn insert(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    new: New,
) -> Result<Option<Domain>> {
    let tenant = principal.tenant;
    let mut query = QueryBuilder::new(
        "insert into domains(org_id, environment_id, name, region, dkim_selector, dkim_public, dkim_private_cipher) values (",
    );
    let mut values = query.separated(", ");
    values
        .push_bind(tenant.org_id)
        .push_bind(tenant.environment_id)
        .push_bind(&new.name)
        .push_bind(&new.region)
        .push_bind(&new.keys.selector)
        .push_bind(&new.keys.public)
        .push_bind(&new.keys.cipher);
    query
        .push(
            ") on conflict (org_id, environment_id, name) do update set region = excluded.region,
                dkim_selector = excluded.dkim_selector, dkim_public = excluded.dkim_public,
                dkim_private_cipher = excluded.dkim_private_cipher, created_at = now()
             where domains.records = '[]' and domains.status = 'not_started' returning ",
        )
        .push(COLUMNS);
    let inserted: Option<Domain> = query.build_query_as().fetch_optional(&mut **tx).await?;
    let Some(mut domain) = inserted else {
        return Ok(None);
    };
    new.settings
        .apply(&mut domain, &app.config.return_path_prefix)?;
    let domain = save(app, tx, &domain).await?;
    outbox::emit(tx, tenant, "domain.created", domain.event(&app.config)).await?;
    audit::record(
        tx,
        principal,
        "domain.created",
        Some(domain.id),
        json!({"name": domain.name}),
    )
    .await?;
    Ok(Some(domain))
}

pub async fn save(app: &App, tx: &mut Tx, domain: &Domain) -> Result<Domain> {
    let mut query = QueryBuilder::new("update domains set sending = ");
    query
        .push_bind(domain.sending)
        .push(", receiving = ")
        .push_bind(domain.receiving)
        .push(", open_tracking = ")
        .push_bind(domain.open_tracking)
        .push(", click_tracking = ")
        .push_bind(domain.click_tracking)
        .push(", tracking_subdomain = ")
        .push_bind(&domain.tracking_subdomain)
        .push(", enforce_tls = ")
        .push_bind(domain.enforce_tls)
        .push(", return_path = ")
        .push_bind(&domain.return_path)
        .push(", records = ")
        .push_bind(Jsonb(domain.current_records(&app.config)))
        .push(", next_check_at = now() where domains.id = ")
        .push_bind(domain.id)
        .push(" returning ")
        .push(COLUMNS);
    Ok(query.build_query_as().fetch_one(&mut **tx).await?)
}

pub fn registered(name: &str) -> ApiError {
    ApiError::forbidden(
        "validation_error",
        format!("The `{name}` domain has been registered already."),
    )
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let new = prepare(&app, &principal, input).await?;
    let name = new.name.clone();
    let mut tx = app.db.begin().await?;
    if verification::owned_elsewhere(&mut tx, &name, principal.tenant.org_id).await? {
        return Err(registered(&name).hint(
            "Another account has verified it. If you own the domain, prove it with POST /domains/claim.",
        ));
    }
    flare_core::db::enter_tenant(&mut tx, principal.tenant).await?;
    let domain = insert(&app, &mut tx, &principal, new)
        .await?
        .ok_or_else(|| {
            registered(&name).hint("It is already in this environment. Find it with GET /domains.")
        })?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(domain.details(&app.config))))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let everything = query.limit.is_none();
    let mut page = Page::try_from(query)?;
    if everything {
        page.limit = ALL;
    }
    let mut query = QueryBuilder::new("select ");
    query.push(COLUMNS).push(" from domains where true");
    page.push(&mut query, "domains");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Domain> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(
        page.finish(rows).map(|domain| domain.summary(&app.config)),
    ))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let domain = model::get(&app, principal.tenant, id).await?;
    Ok(Json(domain.details(&app.config)))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(settings): Body<Settings>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut domain = model::load(&mut tx, id, true).await?;
    settings.apply(&mut domain, &app.config.return_path_prefix)?;
    let domain = save(&app, &mut tx, &domain).await?;
    let event = domain.event(&app.config);
    outbox::emit(&mut tx, principal.tenant, "domain.updated", event).await?;
    audit::record(
        &mut tx,
        &principal,
        "domain.updated",
        Some(id),
        json!({"name": domain.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(domain.details(&app.config)))
}

#[derive(Deserialize)]
struct Verify {
    #[serde(default)]
    scope: Vec<String>,
}

async fn verify(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Verify>,
) -> Result<Json<Value>> {
    let domain = model::get(&app, principal.tenant, id).await?;
    if !input.scope.is_empty() {
        return Err(ApiError::conflict(
            "forge_not_enabled",
            "Forge is not enabled for this domain.",
        )
        .hint("Leave out `scope` to check all records."));
    }
    let checked = match verification::check(&app, &domain, true).await? {
        Some(checked) => checked,
        None => model::get(&app, principal.tenant, id).await?,
    };
    Ok(Json(checked.details(&app.config)))
}

async fn undelivered(tx: &mut Tx, id: Uuid) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "select exists(select 1 from messages where domain_id = $1 and not sandbox and delivery_finished_at is null
            and status not in ('canceled', 'suppressed', 'failed'))",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await
}

async fn release(app: &App, tx: &mut Tx, domain: &Domain, actor: &str) -> Result<()> {
    sqlx::query(
        "update domains set deleted_at = now(), name = id || '.deleted', status = 'not_started', verified_at = null,
            dkim_private_cipher = '', next_dkim_selector = null, next_dkim_public = null, next_dkim_private_cipher = null
         where id = $1",
    )
    .bind(domain.id)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update api_keys set revoked_at = now() where domain_id = $1 and revoked_at is null",
    )
    .bind(domain.id)
    .execute(&mut **tx)
    .await?;
    sqlx::query("update domain_claims set status = 'canceled' where domain_id = $1 and status in ('pending', 'blocked')")
        .bind(domain.id)
        .execute(&mut **tx)
        .await?;
    let tenant = domain.tenant();
    outbox::emit(tx, tenant, "domain.deleted", domain.event(&app.config)).await?;
    audit::record_as(
        tx,
        tenant,
        actor,
        "domain.deleted",
        Some(domain.id),
        json!({"name": domain.name}),
    )
    .await?;
    Ok(())
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut query = QueryBuilder::new("select ");
    query
        .push(COLUMNS)
        .push(" from domains where deleted_at is null and domains.id = ")
        .push_bind(id)
        .push(" and org_id = ")
        .push_bind(principal.tenant.org_id)
        .push(" and environment_id = ")
        .push_bind(principal.tenant.environment_id)
        .push(" for update");
    let mut tx = app.db.begin().await?;
    let domain: Domain = query
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Domain"))?;
    if undelivered(&mut tx, id).await? {
        return Err(ApiError::conflict(
            "domain_in_use",
            "Emails from this domain are still waiting to be delivered.",
        )
        .hint(
            "Cancel scheduled emails, or wait until the queue is empty, then delete the domain.",
        ));
    }
    release(&app, &mut tx, &domain, &principal.actor_id().to_string()).await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "domain", "id": id, "deleted": true})))
}

async fn forge(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    model::get(&app, principal.tenant, id).await?;
    Err(ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "forge_unavailable",
        "Forge is a Resend service and is not available here.",
    )
    .hint("Flare already signs with your own DKIM key. Change it at any time with POST /domains/{id}/dkim/rotate."))
}

async fn connect_link(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    model::get(&app, principal.tenant, id).await?;
    Err(ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "connect_link_unavailable",
        "Domain Connect links are not available here.",
    )
    .hint("GET /domains/{id}/dns returns a zone file to import and a link to your DNS provider."))
}

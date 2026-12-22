use axum::{Extension, Json, Router, extract::State, routing::get};
use flare_core::{
    App, Principal, Result,
    auth::{Action, Actor, Tenant},
};
use flare_delivery::EnvironmentSettings;
use serde::Serialize;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/v1/environments", get(list))
}

#[derive(Serialize)]
struct Environment {
    id: Uuid,
    name: String,
    production: bool,
    #[serde(flatten)]
    usage: Option<Usage>,
}

#[derive(Serialize)]
struct Usage {
    delivery_mode: &'static str,
    redirect_to: Option<String>,
    store_content: bool,
    content_retention_days: Option<i32>,
    default_from: Option<String>,
    default_reply_to: Option<String>,
    log_bodies: bool,
    log_retention_days: Option<i32>,
    verified_domains: i64,
    active_api_keys: i64,
    counts: Counts,
}

#[derive(Serialize, sqlx::FromRow)]
struct Counts {
    domains: i64,
    verified_domains: i64,
    api_keys: i64,
    webhooks: i64,
    templates: i64,
    contacts: i64,
    workflows: i64,
}

async fn list(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Environment>>> {
    principal.require(Action::Read)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let names: Vec<(Uuid, String, bool)> = sqlx::query_as(
        "select id, coalesce(label, name), name = 'Production' from environments order by name",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let sees_all = matches!(principal.actor, Actor::Session { .. });
    let mut environments = Vec::with_capacity(names.len());
    for (id, name, production) in names {
        let tenant = Tenant {
            environment_id: id,
            ..principal.tenant
        };
        let usage = if sees_all || tenant == principal.tenant {
            Some(usage_of(&app, tenant).await?)
        } else {
            None
        };
        environments.push(Environment {
            id,
            name,
            production,
            usage,
        });
    }
    Ok(Json(environments))
}

async fn usage_of(app: &App, tenant: Tenant) -> Result<Usage> {
    let mut tx = app.tenant(tenant).await?;
    let settings = EnvironmentSettings::load(app, &mut tx, tenant).await?;
    let counts: Counts = sqlx::query_as(
        "select (select count(*) from domains where environment_id = $1) as domains,
           (select count(*) from domains where environment_id = $1 and status = 'verified') as verified_domains,
           (select count(*) from api_keys where environment_id = $1 and revoked_at is null
              and (expires_at is null or expires_at > now())) as api_keys,
           (select count(*) from webhook_endpoints where environment_id = $1) as webhooks,
           (select count(*) from email_templates where environment_id = $1 and not archived) as templates,
           (select count(*) from contacts where environment_id = $1) as contacts,
           (select count(*) from workflows where environment_id = $1) as workflows",
    )
    .bind(tenant.environment_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Usage {
        delivery_mode: settings.delivery_mode.as_str(),
        redirect_to: settings.redirect_to,
        store_content: settings.store_content,
        content_retention_days: settings.content_retention_days,
        default_from: settings.default_from,
        default_reply_to: settings.default_reply_to,
        log_bodies: settings.log_bodies,
        log_retention_days: settings.log_retention_days,
        verified_domains: counts.verified_domains,
        active_api_keys: counts.api_keys,
        counts,
    })
}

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
    #[serde(flatten)]
    usage: Option<Usage>,
}

#[derive(Serialize)]
struct Usage {
    delivery_mode: &'static str,
    redirect_to: Option<String>,
    verified_domains: i64,
    active_api_keys: i64,
}

async fn list(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Environment>>> {
    principal.require(Action::Read)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let names: Vec<(Uuid, String)> =
        sqlx::query_as("select id, name from environments order by name")
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    let sees_all = matches!(principal.actor, Actor::Session { .. });
    let mut environments = Vec::with_capacity(names.len());
    for (id, name) in names {
        let tenant = Tenant {
            environment_id: id,
            ..principal.tenant
        };
        let usage = if sees_all || tenant == principal.tenant {
            Some(usage_of(&app, tenant).await?)
        } else {
            None
        };
        environments.push(Environment { id, name, usage });
    }
    Ok(Json(environments))
}

async fn usage_of(app: &App, tenant: Tenant) -> Result<Usage> {
    let mut tx = app.tenant(tenant).await?;
    let settings = EnvironmentSettings::load(app, &mut tx, tenant).await?;
    let (verified_domains, active_api_keys) = sqlx::query_as(
        "select (select count(*) from domains where status = 'verified' and environment_id = $1),
           (select count(*) from api_keys where revoked_at is null and environment_id = $1
              and (expires_at is null or expires_at > now()))",
    )
    .bind(tenant.environment_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Usage {
        delivery_mode: settings.delivery_mode.as_str(),
        redirect_to: settings.redirect_to,
        verified_domains,
        active_api_keys,
    })
}

use crate::organizations::read_only;
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    extract::{Id, Params},
    page::{Listing, Page, PageQuery},
};
use serde::Serialize;
use sqlx::{FromRow, QueryBuilder};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/operator/organizations/{id}/api-keys", get(list))
}

#[derive(Serialize, FromRow)]
struct Key {
    #[sqlx(skip)]
    object: ApiKey,
    id: Uuid,
    name: String,
    prefix: String,
    environment: String,
    permission: String,
    domain: Option<String>,
    traffic_class: Option<String>,
    critical_sending: bool,
    created_at: DateTime<Utc>,
    last_used_at: Option<DateTime<Utc>>,
    expires_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "snake_case")]
enum ApiKey {
    #[default]
    ApiKey,
}

async fn list(
    State(app): State<App>,
    Id(org_id): Id,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Key>>> {
    let page = Page::try_from(query)?;
    let mut tx = read_only(&app).await?;
    let known: bool =
        sqlx::query_scalar("select exists(select 1 from organizations where id = $1)")
            .bind(org_id)
            .fetch_one(&mut *tx)
            .await?;
    if !known {
        return Err(ApiError::not_found("Organization"));
    }
    let mut keys = QueryBuilder::new(
        "select api_keys.id, api_keys.name, api_keys.prefix, e.name as environment,
            api_keys.permission, d.name as domain, api_keys.mail_traffic_class as traffic_class,
            api_keys.critical_sending, api_keys.created_at, api_keys.last_used_at,
            api_keys.expires_at, api_keys.revoked_at
         from api_keys join environments e on e.id = api_keys.environment_id
            and e.org_id = api_keys.org_id
         left join domains d on d.id = api_keys.domain_id and d.org_id = api_keys.org_id
         where api_keys.org_id = ",
    );
    keys.push_bind(org_id);
    page.push(&mut keys, "api_keys");
    let keys = keys.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(keys)))
}

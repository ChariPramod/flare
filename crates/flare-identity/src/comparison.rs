use crate::input::person;
use axum::{Extension, Json, Router, extract::State, routing::get};
use flare_core::{App, Principal, Result};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

const MOST_NAMES: usize = 200;
const KINDS: [&str; 7] = [
    "domain", "api-key", "webhook", "template", "workflow", "layout", "topic",
];
const OBJECTS: &str = "select environment_id, 'domain' as kind, id::text as id, name, status from domains where org_id = $1
    union all select environment_id, 'api-key', id::text, name, 'active' from api_keys
        where org_id = $1 and revoked_at is null and (expires_at is null or expires_at > now())
    union all select environment_id, 'webhook', id::text, url, case when enabled then 'enabled' else 'disabled' end
        from webhook_endpoints where org_id = $1
    union all select environment_id, 'template', id::text,
            case when identifier = 'tpl-' || id then name else identifier end,
            case when current_version > 0 then 'published' else 'draft' end
        from email_templates where org_id = $1 and not archived and identifier !~ '^campaign-[0-9a-f-]{36}$'
    union all select environment_id, 'workflow', identifier, identifier,
            case when coalesce((definition ->> 'active')::boolean, true) then 'active' else 'inactive' end
        from workflows where org_id = $1
    union all select environment_id, 'layout', identifier, identifier, null from layouts where org_id = $1
    union all select environment_id, 'topic', key, key, null from topics where org_id = $1";

pub fn router() -> Router<App> {
    Router::new().route("/v1/environments/comparison", get(compare))
}

#[derive(Serialize, sqlx::FromRow)]
struct Environment {
    id: Uuid,
    name: String,
    production: bool,
}

#[derive(sqlx::FromRow)]
struct Object {
    environment_id: Uuid,
    id: String,
    name: String,
    status: Option<String>,
}

async fn compare(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Value>> {
    person(&principal)?;
    let org_id = principal.tenant.org_id;
    let environments: Vec<Environment> = sqlx::query_as(
        "select id, coalesce(label, name) as name, name = 'Production' as production
         from environments where org_id = $1 order by environments.name",
    )
    .bind(org_id)
    .fetch_all(&app.db)
    .await?;
    let mut data = Vec::new();
    let mut truncated = Vec::new();
    for kind in KINDS {
        let objects: Vec<Object> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "with objects as ({OBJECTS}), names as (select distinct name from objects where kind = $2
                order by name limit $3)
             select environment_id, id, name, status from objects join names using (name) where kind = $2 order by id"
        )))
        .bind(org_id)
        .bind(kind)
        .bind(MOST_NAMES as i64 + 1)
        .fetch_all(&app.db)
        .await?;
        let mut rows: BTreeMap<String, Map<String, Value>> = BTreeMap::new();
        for object in objects {
            rows.entry(object.name).or_default().insert(
                object.environment_id.to_string(),
                json!({"id": object.id, "status": object.status}),
            );
        }
        if rows.len() > MOST_NAMES {
            truncated.push(kind);
        }
        data.extend(
            rows.into_iter()
                .take(MOST_NAMES)
                .map(|(name, found)| json!({"kind": kind, "name": name, "in": found})),
        );
    }
    Ok(Json(
        json!({"environments": environments, "data": data, "truncated": truncated}),
    ))
}

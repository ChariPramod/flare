use axum::{Json, extract::State};
use chrono::{DateTime, Utc};
use flare_core::{App, Listing, Page, Params, Principal, Result, page::PageQuery};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

#[derive(Deserialize)]
pub struct Filter {
    event: Option<String>,
    contact_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
struct Received {
    id: Uuid,
    name: String,
    contact_id: Uuid,
    email: Option<String>,
    data: Value,
    created_at: DateTime<Utc>,
    runs: Value,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(page)?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select automation_events.id, automation_events.name, automation_events.contact_id, automation_events.data,
            automation_events.created_at, (select c.email from contacts c where c.id = automation_events.contact_id) as email,
            coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'automation_id', r.automation_id,
                'automation_name', a.name, 'status', case when r.status in ('queued', 'waiting') then 'running'
                    when r.status = 'canceled' then 'cancelled' else r.status end) order by r.created_at, r.id)
                from automation_runs r join automations a on a.id = r.automation_id
                where r.org_id = automation_events.org_id and r.environment_id = automation_events.environment_id
                    and r.event_id = automation_events.id), '[]') as runs
         from automation_events where true",
    );
    if let Some(event) = &filter.event {
        query
            .push(" and automation_events.name = ")
            .push_bind(event);
    }
    if let Some(contact) = filter.contact_id {
        query
            .push(" and automation_events.contact_id = ")
            .push_bind(contact);
    }
    page.push(&mut query, "automation_events");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Received> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(|row| {
        json!({
            "id": row.id,
            "event": row.name,
            "contact": {"id": row.contact_id, "email": row.email},
            "payload": row.data,
            "created_at": row.created_at,
            "runs": row.runs,
        })
    })))
}

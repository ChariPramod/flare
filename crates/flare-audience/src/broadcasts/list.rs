use super::{
    audience::{push_follow_up, push_segment, refusal},
    model::{When, public_status, waiting},
    report,
    search::{Filter, Search},
};
use crate::{authors::Authors, input, segments};
use axum::{Json, extract::State};
use chrono::{DateTime, Utc};
use flare_core::{App, Listing, Params, Principal, Result, db::Tx, page::PageQuery};
use serde::Serialize;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, Postgres, QueryBuilder, postgres::PgRow};
use std::collections::HashMap;
use uuid::Uuid;

const COUNTING: &str = "2s";
const TIMED_OUT: &str = "57014";

#[derive(sqlx::FromRow)]
struct Summary {
    id: Uuid,
    name: String,
    subject: String,
    audience: Option<Uuid>,
    segment_name: Option<String>,
    topic_id: Option<Uuid>,
    topic_name: Option<String>,
    follow_up_of: Option<Uuid>,
    follow_up_when: Option<When>,
    audience_pending: bool,
    status: String,
    error: Option<String>,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
    scheduled_at: Option<DateTime<Utc>>,
    next_dispatch_at: Option<DateTime<Utc>>,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    template_id: Uuid,
    template_version: i32,
    variants: Value,
}

impl Summary {
    fn is_planned(&self) -> bool {
        self.status == "scheduled"
    }

    fn json(&self, authors: &Authors, sizes: &HashMap<Uuid, i64>) -> Value {
        let waiting = waiting(&self.status, self.error.as_deref(), self.next_dispatch_at);
        let status = match waiting {
            Some(_) => "waiting",
            None => public_status(&self.status, self.scheduled_at),
        };
        let named =
            |id: Option<Uuid>, name: &Option<String>| id.map(|id| json!({"id": id, "name": name}));
        json!({
            "id": self.id,
            "name": self.name,
            "subject": self.subject,
            "audience_id": self.audience,
            "segment_id": self.audience,
            "audience": {
                "segment": named(self.audience, &self.segment_name),
                "topic": named(self.topic_id, &self.topic_name),
                "size": sizes.get(&self.id),
            },
            "status": status,
            "waiting": waiting,
            "created_by": authors.json(self.created_by),
            "created_at": self.created_at,
            "scheduled_at": self.scheduled_at,
            "started_at": self.started_at,
            "sent_at": self.finished_at.filter(|_| self.status == "sent"),
            "updated_at": self.updated_at,
            "template_id": self.template_id,
            "template_version": self.template_version,
            "variants": self.variants,
        })
    }
}

pub async fn in_time<T>(tx: &mut Tx, query: &mut QueryBuilder<Postgres>) -> Result<Option<Vec<T>>>
where
    T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
{
    sqlx::query("savepoint counting").execute(&mut **tx).await?;
    sqlx::query("select set_config('statement_timeout', $1, true)")
        .bind(COUNTING)
        .execute(&mut **tx)
        .await?;
    let counted = match query.build_query_as().fetch_all(&mut **tx).await {
        Ok(counted) => Some(counted),
        Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some(TIMED_OUT) => None,
        Err(error) => return Err(error.into()),
    };
    sqlx::query("rollback to savepoint counting")
        .execute(&mut **tx)
        .await?;
    Ok(counted)
}

async fn sizes(tx: &mut Tx, rows: &[Summary]) -> Result<HashMap<Uuid, i64>> {
    let planned: Vec<&Summary> = rows.iter().filter(|row| row.is_planned()).collect();
    if planned.is_empty() {
        return Ok(HashMap::new());
    }
    let wanted: Vec<Uuid> = planned.iter().filter_map(|row| row.audience).collect();
    let segments = segments::lookup_all(tx, &wanted).await?;
    let mut query = QueryBuilder::new("");
    for (index, row) in planned.iter().enumerate() {
        query.push(if index > 0 { " union all " } else { "" });
        if !row.audience_pending {
            query.push("select broadcast_id, count(*) from broadcast_recipients where status = 'pending' and broadcast_id = ");
            query.push_bind(row.id).push(" group by 1");
            continue;
        }
        query.push(concat!(
            "select id, count(*) filter (where reason is null) from (select b.id, ",
            refusal!(),
            " as reason from broadcasts b cross join contacts where contacts.deleted_at is null and "
        ));
        let segment = row.audience.and_then(|id| segments.get(&id));
        push_segment(&mut query, row.audience, segment)?;
        push_follow_up(&mut query, row.follow_up_of, row.follow_up_when);
        query
            .push(" and b.id = ")
            .push_bind(row.id)
            .push(") planned group by 1");
    }
    let counted: Option<Vec<(Uuid, i64)>> = in_time(tx, &mut query).await?;
    Ok(counted.unwrap_or_default().into_iter().collect())
}

const COLUMNS: &str = "broadcasts.id, broadcasts.name, v.subject, coalesce(broadcasts.list_id, broadcasts.segment_id) as audience,
    coalesce(l.name, s.name) as segment_name, broadcasts.topic_id, t.name as topic_name,
    broadcasts.follow_up_of, broadcasts.follow_up_when, broadcasts.audience_pending, broadcasts.status,
    broadcasts.error, broadcasts.created_by, broadcasts.created_at, broadcasts.scheduled_at,
    broadcasts.next_dispatch_at, broadcasts.started_at, broadcasts.finished_at, broadcasts.updated_at,
    broadcasts.template_id, broadcasts.template_version,
    (select coalesce(jsonb_agg(version - 'html' - 'text' order by position), '[]')
        from jsonb_array_elements(broadcasts.variants) with ordinality as versions(version, position)) as variants";
const NAMES: &str = "left join contact_lists l on l.id = broadcasts.list_id
    left join audience_segments s on s.id = broadcasts.segment_id
    left join audience_topics t on t.id = broadcasts.topic_id";

#[derive(Serialize)]
pub struct Found {
    #[serde(flatten)]
    listing: Listing<Value>,
    #[serde(flatten)]
    numbers: Map<String, Value>,
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Found>> {
    let page = input::page(query, 100)?;
    let search = Search::try_from(filter)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Summary> = search.page(&mut tx, page, COLUMNS, NAMES).await?;
    let numbers = search.numbers(&mut tx).await?;
    let sizes = sizes(&mut tx, &rows).await?;
    let started: Vec<Uuid> = rows
        .iter()
        .filter(|row| search.with_results && row.status != "draft")
        .map(|row| row.id)
        .collect();
    let mut results = report::results(&mut tx, &started).await?;
    let ids = rows.iter().filter_map(|row| row.created_by).collect();
    let authors = Authors::load(&app, tx, ids).await?;
    let listing = page.finish(rows).map(|row| {
        let mut value = row.json(&authors, &sizes);
        if search.with_results {
            value["results"] = results.remove(&row.id).into();
        }
        value
    });
    Ok(Json(Found { listing, numbers }))
}

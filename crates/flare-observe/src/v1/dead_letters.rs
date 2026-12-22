mod restart;
mod source;

use super::refused;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Body, Numbered, NumberedQuery, Params, Rows},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const MOST_CAUSES: i64 = 100;
const MOST_RESTARTED: usize = 500;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/dead-letters", get(list))
        .route("/v1/dead-letters/causes", get(causes))
        .route("/v1/dead-letters/redrive", post(redrive_many))
        .route("/v1/dead-letters/{kind}/{id}/redrive", post(redrive))
}

#[derive(Serialize, sqlx::FromRow)]
struct DeadLetter {
    kind: String,
    id: Uuid,
    status: String,
    error: Option<String>,
    attempts: i32,
    created_at: DateTime<Utc>,
    redrivable: bool,
    name: Option<String>,
    parent_id: Option<String>,
    cause: String,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Workflow,
    Email,
    Webhook,
    Inbound,
    Forward,
    Automation,
    Publication,
}

impl Kind {
    fn parse(value: &str) -> Option<Self> {
        Some(match value {
            "workflow" => Self::Workflow,
            "email" => Self::Email,
            "webhook" => Self::Webhook,
            "inbound" => Self::Inbound,
            "forward" => Self::Forward,
            "automation" => Self::Automation,
            "publication" => Self::Publication,
            _ => return None,
        })
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Workflow => "workflow",
            Self::Email => "email",
            Self::Webhook => "webhook",
            Self::Inbound => "inbound",
            Self::Forward => "forward",
            Self::Automation => "automation",
            Self::Publication => "publication",
        }
    }

    fn action(self) -> &'static str {
        match self {
            Self::Workflow => "dead_letter.workflow.redriven",
            Self::Email => "dead_letter.email.redriven",
            Self::Webhook => "dead_letter.webhook.redriven",
            Self::Inbound => "dead_letter.inbound.redriven",
            Self::Forward => "dead_letter.forward.redriven",
            Self::Automation => "dead_letter.automation.redriven",
            Self::Publication => "dead_letter.publication.redriven",
        }
    }
}

impl TryFrom<String> for Kind {
    type Error = ApiError;

    fn try_from(value: String) -> Result<Self> {
        known(&value)
    }
}

#[derive(Serialize)]
struct Redriven {
    id: Uuid,
    kind: Kind,
    status: &'static str,
}

#[derive(Deserialize)]
struct Filter {
    kind: Option<String>,
    cause: Option<String>,
    id: Option<Uuid>,
}

impl Filter {
    fn kind(&self) -> Result<Option<Kind>> {
        self.kind.as_deref().map(known).transpose()
    }
}

fn known(kind: &str) -> Result<Kind> {
    Kind::parse(kind).ok_or_else(|| {
        refused(
            "The kind must be `workflow`, `email`, `webhook`, `inbound`, `forward`, `automation` or `publication`.",
        )
    })
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Rows<DeadLetter>>> {
    let page = Numbered::try_from(page)?;
    let mut query = QueryBuilder::<Postgres>::new("select * from (select failures.*, ");
    source::cause(&mut query);
    query.push(" as cause from ");
    source::failures(&mut query, filter.kind()?, filter.id);
    query.push(" failures) named where true");
    if let Some(cause) = &filter.cause {
        query.push(" and cause = ").push_bind(cause);
    }
    query
        .push(" order by created_at desc, id limit ")
        .push_bind(page.limit)
        .push(" offset ")
        .push_bind(page.offset());
    let mut tx = app.tenant(principal.tenant).await?;
    let failures = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.rows(failures)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Cause {
    kind: String,
    cause: String,
    error: Option<String>,
    count: i64,
    redrivable: i64,
    first_at: DateTime<Utc>,
    last_at: DateTime<Utc>,
}

async fn causes(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Value>> {
    let mut query = QueryBuilder::<Postgres>::new(
        "select kind, cause, (array_agg(error order by created_at desc, id))[1] as error, count(*) as count,
            count(*) filter (where redrivable) as redrivable, min(created_at) as first_at, max(created_at) as last_at
         from (select failures.*, ",
    );
    source::cause(&mut query);
    query.push(" as cause from ");
    source::failures(&mut query, filter.kind()?, None);
    query
        .push(" failures) named group by kind, cause order by count(*) desc, max(created_at) desc, kind, cause limit ")
        .push_bind(MOST_CAUSES);
    let mut tx = app.tenant(principal.tenant).await?;
    let causes: Vec<Cause> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(json!({"data": causes})))
}

fn conflict(message: &str) -> ApiError {
    ApiError::conflict("conflict", message)
}

fn check_key(principal: &Principal) -> Result<()> {
    if principal.domain_id.is_none() {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::FORBIDDEN,
        "invalid_permission",
        "A key limited to one domain cannot restart failed work.",
    )
    .hint("Use a key without a domain limit."))
}

async fn record(tx: &mut Tx, principal: &Principal, kind: Kind, id: Uuid) -> Result<()> {
    sqlx::query(
        "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id)
         values ($1, $2, $3, $4, $5)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(principal.actor_id().to_string())
    .bind(kind.action())
    .bind(id.to_string())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn redrive(
    State(app): State<App>,
    principal: Principal,
    Path((kind, id)): Path<(String, String)>,
) -> Result<(StatusCode, Json<Redriven>)> {
    let kind = known(&kind)?;
    let id: Uuid = id
        .parse()
        .map_err(|_| refused("The `id` must be a valid UUID."))?;
    check_key(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    restart::restart_one(&mut tx, kind, id).await?;
    record(&mut tx, &principal, kind, id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    app.mail_ready.notify_waiters();
    let body = Redriven {
        id,
        kind,
        status: "pending",
    };
    Ok((StatusCode::CREATED, Json(body)))
}

#[derive(Clone, Copy, Deserialize, sqlx::FromRow)]
#[serde(deny_unknown_fields)]
struct Item {
    #[sqlx(try_from = "String")]
    kind: Kind,
    id: Uuid,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Many {
    kind: Option<Kind>,
    cause: Option<String>,
    items: Option<Vec<Item>>,
}

async fn chosen(tx: &mut Tx, input: Many) -> Result<Vec<Item>> {
    match (input.kind, input.cause, input.items) {
        (None, None, Some(items)) if (1..=MOST_RESTARTED).contains(&items.len()) => Ok(items),
        (Some(kind), Some(cause), None) => {
            let mut query =
                QueryBuilder::<Postgres>::new("select kind, id from (select failures.*, ");
            source::cause(&mut query);
            query.push(" as cause from ");
            source::failures(&mut query, Some(kind), None);
            query
                .push(" failures) named where redrivable and cause = ")
                .push_bind(cause)
                .push(" order by created_at, id limit ")
                .push_bind(MOST_RESTARTED as i64);
            Ok(query.build_query_as().fetch_all(&mut **tx).await?)
        }
        _ => Err(refused(format!(
            "Send either `kind` and `cause`, or `items` with 1 to {MOST_RESTARTED} entries."
        ))),
    }
}

async fn redrive_many(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Many>,
) -> Result<Json<Value>> {
    check_key(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let items = chosen(&mut tx, input).await?;
    let (mut queued, mut skipped) = (0, 0);
    for Item { kind, id } in items {
        match restart::restart_one(&mut tx, kind, id).await {
            Ok(()) => {
                record(&mut tx, &principal, kind, id).await?;
                queued += 1;
            }
            Err(error) if error.is_internal() => return Err(error),
            Err(_) => skipped += 1,
        }
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    app.mail_ready.notify_waiters();
    Ok(Json(json!({"queued": queued, "skipped": skipped})))
}

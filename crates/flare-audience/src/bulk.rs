use crate::{contacts, search::Search, segments};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use flare_core::{
    ApiError, App, Body, Page, Principal, Result, consent,
    db::Tx,
    extract::parse_value,
    idempotency::{self, Request},
    page::Cursor,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use std::collections::HashSet;
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 100;
const MAX: i64 = 1_000;

pub fn router() -> Router<App> {
    Router::new().route("/contacts/bulk", post(run))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    AddToSegment,
    RemoveFromSegment,
    Unsubscribe,
    Delete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    action: Action,
    segment_id: Option<Uuid>,
    ids: Option<Vec<Uuid>>,
    filter: Option<Map<String, Value>>,
    limit: Option<i64>,
    after: Option<Uuid>,
    #[serde(default)]
    dry_run: bool,
}

#[derive(Clone, Copy)]
enum Change {
    Join(Uuid),
    Leave(Uuid),
    Unsubscribe,
    Delete,
}

impl Change {
    fn new(action: Action, segment: Option<Uuid>) -> Result<Self> {
        match (action, segment) {
            (Action::AddToSegment, Some(id)) => Ok(Self::Join(id)),
            (Action::RemoveFromSegment, Some(id)) => Ok(Self::Leave(id)),
            (Action::AddToSegment | Action::RemoveFromSegment, None) => Err(ApiError::validation(
                "This action needs the `segment_id` of a segment.",
            )),
            (Action::Unsubscribe, None) => Ok(Self::Unsubscribe),
            (Action::Delete, None) => Ok(Self::Delete),
            (Action::Unsubscribe | Action::Delete, Some(_)) => Err(ApiError::validation(
                "The `segment_id` goes with `add_to_segment` and `remove_from_segment` only.",
            )
            .hint(
                "To choose the contacts of a segment, write `\"filter\": {\"segment_id\": \"…\"}`.",
            )),
        }
    }

    async fn apply(self, tx: &mut Tx, principal: &Principal, ids: &[Uuid]) -> Result<Vec<Uuid>> {
        let changed = match self {
            Self::Join(segment) => segments::join(tx, ids, &[segment]).await?,
            Self::Leave(segment) => segments::leave(tx, segment, ids).await?,
            Self::Unsubscribe => contacts::unsubscribe(tx, ids).await?,
            Self::Delete => return contacts::delete(tx, principal, ids, false).await,
        };
        contacts::emit(tx, principal.tenant, "contact.updated", &changed).await?;
        Ok(changed)
    }
}

enum Selection {
    Ids(Vec<Uuid>),
    Filter(Box<Search>, Page),
}

fn conditions(filter: Map<String, Value>) -> Result<Search> {
    let mut params = Vec::with_capacity(filter.len());
    for (key, value) in filter {
        let text = match value {
            Value::Null => continue,
            Value::String(text) => text,
            Value::Bool(_) | Value::Number(_) => value.to_string(),
            Value::Array(_) | Value::Object(_) => {
                return Err(ApiError::validation(format!(
                    "The `filter.{key:.80}` must be a text, a number or true or false."
                )));
            }
        };
        if text.trim().is_empty() {
            return Err(ApiError::validation(format!(
                "The `filter.{key:.80}` is empty."
            )));
        }
        if matches!(key.as_str(), "sort" | "order") {
            return Err(ApiError::validation(format!(
                "The `filter` does not take `{key}`."
            )));
        }
        params.push((key, text));
    }
    if params.is_empty() {
        return Err(ApiError::validation(
            "The `filter` field must name at least one condition.",
        ));
    }
    let (search, unknown) = Search::parse(params)?;
    if let Some(key) = unknown.first() {
        return Err(
            ApiError::validation(format!("The `filter` does not know `{key:.80}`."))
                .hint("Use the filters of `GET /contacts`."),
        );
    }
    Ok(search)
}

impl Selection {
    fn new(
        ids: Option<Vec<Uuid>>,
        filter: Option<Map<String, Value>>,
        limit: Option<i64>,
        after: Option<Uuid>,
    ) -> Result<Self> {
        match (ids, filter) {
            (Some(ids), None) => {
                if limit.is_some() || after.is_some() {
                    return Err(ApiError::validation(
                        "The `limit` and `after` fields go with `filter`, not with `ids`.",
                    ));
                }
                let mut seen = HashSet::new();
                let ids: Vec<Uuid> = ids.into_iter().filter(|id| seen.insert(*id)).collect();
                if ids.is_empty() || ids.len() as i64 > MAX {
                    return Err(ApiError::validation(format!(
                        "The `ids` field must contain between 1 and {MAX} ids."
                    )));
                }
                Ok(Self::Ids(ids))
            }
            (None, Some(filter)) => {
                let limit = limit.unwrap_or(DEFAULT_LIMIT);
                if !(1..=MAX).contains(&limit) {
                    return Err(ApiError::validation(format!(
                        "The `limit` must be between 1 and {MAX}."
                    )));
                }
                let cursor = after.map_or(Cursor::Start, Cursor::After);
                Ok(Self::Filter(
                    Box::new(conditions(filter)?),
                    Page { limit, cursor },
                ))
            }
            _ => Err(ApiError::validation(
                "Provide either `ids` or `filter`, but not both.",
            )),
        }
    }

    async fn count(&self, tx: &mut Tx) -> Result<i64> {
        let mut query = QueryBuilder::new("select count(*) from contacts where ");
        match self {
            Self::Ids(ids) => {
                query.push("contacts.deleted_at is null and contacts.id = any(");
                query.push_bind(ids.clone());
                query.push(")");
            }
            Self::Filter(search, _) => search.push(tx, &mut query).await?,
        }
        Ok(query.build_query_scalar().fetch_one(&mut **tx).await?)
    }

    async fn ids(self, tx: &mut Tx) -> Result<(Vec<Uuid>, bool)> {
        let (search, page) = match self {
            Self::Ids(ids) => return Ok((ids, false)),
            Self::Filter(search, page) => (search, page),
        };
        let mut query = QueryBuilder::new("select contacts.id from contacts where ");
        search.push(tx, &mut query).await?;
        search.push_page(&mut query, page.cursor, page.limit + 1);
        let rows: Vec<Uuid> = query.build_query_scalar().fetch_all(&mut **tx).await?;
        let listing = page.finish(rows);
        Ok((listing.data, listing.has_more))
    }
}

async fn run(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(body.clone())?;
    let change = Change::new(input.action, input.segment_id)?;
    let selection = Selection::new(input.ids, input.filter, input.limit, input.after)?;
    if input.dry_run {
        let mut tx = app.tenant(principal.tenant).await?;
        if let Change::Join(segment) | Change::Leave(segment) = change {
            segments::require_static(&mut tx, &[segment]).await?;
        }
        let matched = selection.count(&mut tx).await?;
        return Ok(
            Json(json!({"object": "contact_bulk", "dry_run": true, "matched": matched}))
                .into_response(),
        );
    }
    let claim = match idempotency::begin(&app, &principal, &headers, "contacts.bulk", &body).await?
    {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    if let Change::Join(segment) | Change::Leave(segment) = change {
        segments::require_static(&mut tx, &[segment]).await?;
    }
    let (ids, has_more) = selection.ids(&mut tx).await?;
    let known: HashSet<Uuid> = sqlx::query_scalar(
        "select id from contacts where id = any($1) and deleted_at is null order by id for update",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .collect();
    let changed: HashSet<Uuid> = change
        .apply(&mut tx, &principal, &ids)
        .await?
        .into_iter()
        .collect();
    let missing = ApiError::not_found("Contact");
    let data: Vec<Value> = ids
        .iter()
        .map(|id| {
            if known.contains(id) {
                json!({"object": "contact", "id": id, "changed": changed.contains(id)})
            } else {
                json!({
                    "object": "contact",
                    "id": id,
                    "error": {"name": missing.name, "message": missing.message},
                })
            }
        })
        .collect();
    let answer = json!({
        "object": "contact_bulk",
        "dry_run": false,
        "changed": changed.len(),
        "has_more": has_more,
        "data": data,
    });
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &answer).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(answer).into_response())
}

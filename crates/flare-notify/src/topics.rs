use crate::{
    audit, logic,
    model::{ContextKeys, check_context, within},
    named::Named,
    people::{describe, list, refused},
    steps::http::without_nul,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result,
    db::Tx,
    extract::parse_value,
    idempotency::{self, Request},
    input::included,
    page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder, types::Json as Stored};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const MAX_ROWS: usize = 500;

pub fn router() -> Router<App> {
    Router::new()
        .route("/workflow-topics", get(all))
        .route("/workflow-topics/{key}", patch(rename).delete(remove))
        .route("/topics/{key}/subscribers", get(members))
        .route("/topics/{key}/subscribers/batch", post(batch))
}

#[derive(sqlx::FromRow)]
pub struct Topic {
    pub id: Uuid,
    key: String,
    name: String,
    created_at: DateTime<Utc>,
}

impl Topic {
    fn describe(&self) -> Value {
        json!({
            "object": "workflow_topic", "id": self.id, "key": self.key, "name": self.name,
            "created_at": self.created_at,
        })
    }
}

fn missing() -> ApiError {
    ApiError::not_found("Topic").hint(
        "Workflow topics are found by their `key`. The topics contacts subscribe to are different ones, at `/topics/{id}`.",
    )
}

pub async fn find(tx: &mut Tx, key: &str) -> Result<Topic> {
    sqlx::query_as("select id, key, name, created_at from topics where key = $1")
        .bind(key)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(missing)
}

#[derive(Deserialize)]
struct Wanted {
    search: Option<String>,
    include: Option<String>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

impl Wanted {
    fn query(&self, columns: &str) -> QueryBuilder<Postgres> {
        let mut query = QueryBuilder::new("select ");
        query.push(columns).push(" from topics where true");
        let search = self.search.as_deref().map(str::trim).unwrap_or_default();
        if !search.is_empty() {
            query.push(" and concat_ws(E'\\n', topics.key, topics.name) ilike ");
            query.push_bind(list::pattern(search));
        }
        query
    }
}

#[derive(Serialize)]
struct Found {
    #[serde(flatten)]
    listing: Listing<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<i64>,
}

async fn people_in(tx: &mut Tx, topics: &[Uuid]) -> sqlx::Result<HashMap<Uuid, i64>> {
    let rows: Vec<(Uuid, i64)> = sqlx::query_as(
        "select topic_id, count(distinct subscriber_id) from topic_subscriptions
         where topic_id = any($1) group by topic_id",
    )
    .bind(topics)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows.into_iter().collect())
}

async fn all(
    State(app): State<App>,
    principal: Principal,
    Params(wanted): Params<Wanted>,
) -> Result<Json<Found>> {
    list::check_search(wanted.search.as_deref())?;
    let with_total = !included(wanted.include.as_deref(), &["total"])?.is_empty();
    let page = Page::try_from(PageQuery {
        limit: wanted.limit,
        after: wanted.after,
        before: wanted.before,
    })?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = wanted.query("topics.id, topics.key, topics.name, topics.created_at");
    page.push(&mut query, "topics");
    let topics: Vec<Topic> = query.build_query_as().fetch_all(&mut *tx).await?;
    let topics = page.finish(topics);
    let ids: Vec<Uuid> = topics.data.iter().map(|topic| topic.id).collect();
    let people = people_in(&mut tx, &ids).await?;
    let total = match with_total {
        true => {
            let mut query = wanted.query("count(*)");
            Some(query.build_query_scalar().fetch_one(&mut *tx).await?)
        }
        false => None,
    };
    tx.commit().await?;
    let listing = topics.map(|topic| {
        let mut body = topic.describe();
        body["subscribers"] = json!(people.get(&topic.id).copied().unwrap_or(0));
        body
    });
    Ok(Json(Found { listing, total }))
}

#[derive(sqlx::FromRow)]
struct Joined {
    #[sqlx(flatten)]
    topic: Topic,
    subscriptions: Value,
}

pub async fn of_subscriber(tx: &mut Tx, id: &str, page: Page) -> Result<Listing<Value>> {
    let mut query = QueryBuilder::new(
        "select topics.id, topics.key, topics.name, topics.created_at,
            (select jsonb_agg(jsonb_build_object('context', m.context, 'condition', m.condition) order by m.context)
             from topic_subscriptions m where m.topic_id = topics.id and m.subscriber_id = ",
    );
    query.push_bind(id);
    query.push(") as subscriptions from topics where exists (select 1 from topic_subscriptions m where m.org_id = topics.org_id and m.environment_id = topics.environment_id and m.topic_id = topics.id and m.subscriber_id = ");
    query.push_bind(id).push(")");
    page.push(&mut query, "topics");
    let rows: Vec<Joined> = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(rows).map(|row| {
        let mut body = row.topic.describe();
        body["subscriptions"] = row.subscriptions;
        body
    }))
}

async fn subscriptions(
    tx: &mut Tx,
    topic: Uuid,
    people: &[String],
) -> sqlx::Result<HashMap<String, Value>> {
    let rows: Vec<(String, Value)> = sqlx::query_as(
        "select subscriber_id, jsonb_agg(jsonb_build_object('context', context, 'condition', condition) order by context)
         from topic_subscriptions where topic_id = $1 and subscriber_id = any($2) group by subscriber_id",
    )
    .bind(topic)
    .bind(people)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows.into_iter().collect())
}

async fn members(
    State(app): State<App>,
    principal: Principal,
    Named(key): Named,
    Params(query): Params<MemberQuery>,
) -> Result<Json<list::Found>> {
    let filter = list::Filter::members(query.search, query.limit, query.after, query.before);
    let page = filter.page()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let topic = find(&mut tx, &key).await?;
    let (people, total) = list::matching(&mut tx, &filter, Some(topic.id), page).await?;
    let ids: Vec<String> = people
        .data
        .iter()
        .map(|person| person.subscriber_id.clone())
        .collect();
    let mut found = subscriptions(&mut tx, topic.id, &ids).await?;
    let listing = people.map(|person| {
        let mut body = describe(&person);
        body["subscriptions"] = found.remove(&person.subscriber_id).unwrap_or(json!([]));
        body
    });
    Ok(Json(list::Found { listing, total }))
}

#[derive(Deserialize)]
struct MemberQuery {
    search: Option<String>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Name {
    name: String,
}

async fn rename(
    State(app): State<App>,
    principal: Principal,
    Named(key): Named,
    Body(input): Body<Name>,
) -> Result<Json<Value>> {
    let name = input.name.replace('\0', "");
    let name = name.trim();
    within("name", name, 1, 120).map_err(ApiError::validation)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let topic: Topic = sqlx::query_as(
        "update topics set name = $2 where key = $1 returning id, key, name, created_at",
    )
    .bind(&key)
    .bind(name)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(missing)?;
    let id = topic.id.to_string();
    audit::record(&mut tx, &principal, "workflow_topic.updated", &id).await?;
    tx.commit().await?;
    Ok(Json(topic.describe()))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Named(key): Named,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let id: Uuid = sqlx::query_scalar("delete from topics where key = $1 returning id")
        .bind(&key)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    audit::record(
        &mut tx,
        &principal,
        "workflow_topic.deleted",
        &id.to_string(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "workflow_topic", "id": id, "key": key, "deleted": true}),
    ))
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Move {
    #[default]
    Add,
    Remove,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    subscriber_id: String,
    #[serde(default)]
    action: Move,
    #[serde(default)]
    context: ContextKeys,
    #[serde(default)]
    condition: Option<Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    subscribers: Vec<Value>,
}

type Place = (String, ContextKeys);

fn read(row: &Value, seen: &mut HashSet<Place>) -> Result<Row> {
    let row: Row = parse_value(row.clone())?;
    within("subscriber_id", &row.subscriber_id, 1, 128)
        .and_then(|()| check_context(&row.context))
        .map_err(ApiError::validation)?;
    if let Some(condition) = &row.condition {
        if row.action == Move::Remove {
            return Err(ApiError::validation(
                "A row that removes someone can't have a `condition`.",
            ));
        }
        logic::check(condition)
            .map_err(|error| ApiError::validation(format!("The `condition` is wrong: {error}.")))?;
    }
    if !seen.insert((row.subscriber_id.clone(), row.context.clone())) {
        return Err(ApiError::validation(format!(
            "`{}` is in this request more than once with the same `context`. Only its first row was used.",
            row.subscriber_id
        )));
    }
    Ok(row)
}

async fn known(tx: &mut Tx, ids: &[&str]) -> sqlx::Result<HashSet<String>> {
    let found: Vec<String> = sqlx::query_scalar(
        "select subscriber_id from subscribers where subscriber_id = any($1) order by id for key share",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await?;
    Ok(found.into_iter().collect())
}

fn columns<'a>(rows: &[&'a Row]) -> (Vec<&'a str>, Vec<Stored<&'a ContextKeys>>) {
    rows.iter()
        .map(|row| (row.subscriber_id.as_str(), Stored(&row.context)))
        .unzip()
}

async fn add(
    tx: &mut Tx,
    principal: &Principal,
    topic: Uuid,
    rows: &[&Row],
) -> sqlx::Result<HashMap<Place, &'static str>> {
    let (ids, contexts) = columns(rows);
    let conditions: Vec<Option<&Value>> = rows.iter().map(|row| row.condition.as_ref()).collect();
    let saved: Vec<(String, Stored<ContextKeys>, bool)> = sqlx::query_as(
        "insert into topic_subscriptions(org_id, environment_id, topic_id, subscriber_id, context, condition)
         select $1, $2, $3, id, context, condition
         from unnest($4::text[], $5::jsonb[], $6::jsonb[]) as given(id, context, condition) order by id, context
         on conflict (org_id, environment_id, topic_id, subscriber_id, context)
         do update set condition = excluded.condition returning subscriber_id, context, xmax = 0",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(topic)
    .bind(ids)
    .bind(contexts)
    .bind(conditions)
    .fetch_all(&mut **tx)
    .await?;
    let status = |added| if added { "added" } else { "updated" };
    Ok(saved
        .into_iter()
        .map(|(id, context, added)| ((id, context.0), status(added)))
        .collect())
}

async fn take_out(
    tx: &mut Tx,
    topic: Uuid,
    rows: &[&Row],
) -> sqlx::Result<HashMap<Place, &'static str>> {
    let (ids, contexts) = columns(rows);
    let removed: Vec<(String, Stored<ContextKeys>)> = sqlx::query_as(
        "delete from topic_subscriptions m using unnest($2::text[], $3::jsonb[]) as given(id, context)
         where m.topic_id = $1 and m.subscriber_id = given.id and m.context = given.context
         returning m.subscriber_id, m.context",
    )
    .bind(topic)
    .bind(ids)
    .bind(contexts)
    .fetch_all(&mut **tx)
    .await?;
    Ok(removed
        .into_iter()
        .map(|(id, context)| ((id, context.0), "removed"))
        .collect())
}

fn unknown(row: &Row) -> ApiError {
    ApiError::validation(format!("There is no subscriber `{}`.", row.subscriber_id))
        .hint("Create it first with `POST /subscribers/batch`.")
}

fn not_a_member(row: &Row) -> ApiError {
    let message = format!(
        "`{}` is not in this topic with this `context`.",
        row.subscriber_id
    );
    ApiError::new(StatusCode::NOT_FOUND, "not_found", message)
}

async fn batch(
    State(app): State<App>,
    principal: Principal,
    Named(key): Named,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(without_nul(body.clone()))?;
    if !(1..=MAX_ROWS).contains(&input.subscribers.len()) {
        return Err(ApiError::validation(format!(
            "The `subscribers` must have between 1 and {MAX_ROWS} rows."
        )));
    }
    let request = json!({"topic": key, "body": body});
    let claim =
        match idempotency::begin(&app, &principal, &headers, "topic-batch", &request).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let mut seen = HashSet::new();
    let rows: Vec<Result<Row>> = input
        .subscribers
        .iter()
        .map(|row| read(row, &mut seen))
        .collect();
    let mut tx = app.tenant(principal.tenant).await?;
    let topic: Uuid = sqlx::query_scalar("select id from topics where key = $1 for key share")
        .bind(&key)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(missing)?;
    let ids: Vec<&str> = rows
        .iter()
        .flatten()
        .map(|row| row.subscriber_id.as_str())
        .collect();
    let people = known(&mut tx, &ids).await?;
    let (joining, leaving): (Vec<&Row>, Vec<&Row>) = rows
        .iter()
        .flatten()
        .filter(|row| people.contains(&row.subscriber_id))
        .partition(|row| row.action == Move::Add);
    let mut done = add(&mut tx, &principal, topic, &joining).await?;
    done.extend(take_out(&mut tx, topic, &leaving).await?);
    let data: Vec<Value> = rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let given = &input.subscribers[index];
            let row = match row {
                Ok(row) => row,
                Err(error) => return refused(index, given, error),
            };
            if !people.contains(&row.subscriber_id) {
                return refused(index, given, &unknown(row));
            }
            match done.get(&(row.subscriber_id.clone(), row.context.clone())) {
                Some(status) => {
                    json!({"index": index, "subscriber_id": row.subscriber_id, "status": status})
                }
                None => refused(index, given, &not_a_member(row)),
            }
        })
        .collect();
    if !done.is_empty() {
        audit::record(
            &mut tx,
            &principal,
            "workflow_topic.subscribers_changed",
            &topic.to_string(),
        )
        .await?;
    }
    let answer = json!({"object": "list", "data": data});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &answer).await?;
    tx.commit().await?;
    Ok(Json(answer).into_response())
}

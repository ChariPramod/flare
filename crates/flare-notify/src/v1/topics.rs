use super::{Key, refused, valid};
use crate::model::{ContextKeys, check_context, within};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Principal, Result, db::Tx, error::violates, v1::Body};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json as Stored;
use uuid::Uuid;

const MAX_SUBSCRIBERS: usize = 1000;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/topics", get(list).post(create))
        .route(
            "/v1/topics/{key}/subscriptions",
            post(subscribe).delete(unsubscribe),
        )
}

#[derive(Serialize, sqlx::FromRow)]
struct Topic {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    key: String,
    name: String,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Counted {
    #[serde(flatten)]
    #[sqlx(flatten)]
    topic: Topic,
    subscribers: i32,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let topics: Vec<Counted> = sqlx::query_as(
        "select t.*, (select count(*) from topic_subscriptions s where s.topic_id = t.id
            and s.org_id = t.org_id and s.environment_id = t.environment_id)::int as subscribers
         from topics t order by t.created_at desc, t.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(json!({"data": topics})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewTopic {
    key: String,
    name: String,
}

impl NewTopic {
    fn check(&self) -> Result<()> {
        let plain = |byte: u8| byte.is_ascii_alphanumeric() || b"_-".contains(&byte);
        if !(1..=128).contains(&self.key.len()) || !self.key.bytes().all(plain) {
            return Err(refused(
                "The `key` must have 1 to 128 letters, digits, `-` or `_`.",
            ));
        }
        valid(within("name", &self.name, 1, 120))
    }
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<NewTopic>,
) -> Result<(StatusCode, Json<Topic>)> {
    input.check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let topic = sqlx::query_as(
        "insert into topics(org_id, environment_id, key, name) values ($1, $2, $3, $4) returning *",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(&input.key)
    .bind(&input.name)
    .fetch_one(&mut *tx)
    .await
    .map_err(
        |error| match violates(&error, "topics_org_id_environment_id_key_key") {
            true => ApiError::conflict(
                "topic_exists",
                format!("A topic with the key `{}` already exists.", input.key),
            ),
            false => error.into(),
        },
    )?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(topic)))
}

fn check_members(subscribers: &[String], context: &ContextKeys) -> Result<()> {
    if !(1..=MAX_SUBSCRIBERS).contains(&subscribers.len()) {
        return Err(refused(format!(
            "The `subscribers` must have between 1 and {MAX_SUBSCRIBERS} ids."
        )));
    }
    valid(check_context(context))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Members {
    subscribers: Vec<String>,
    #[serde(default)]
    context: ContextKeys,
    #[serde(default)]
    condition: Option<Value>,
}

async fn topic_id(tx: &mut Tx, key: &str) -> Result<Option<Uuid>> {
    Ok(sqlx::query_scalar("select id from topics where key = $1")
        .bind(key)
        .fetch_optional(&mut **tx)
        .await?)
}

async fn subscribe(
    State(app): State<App>,
    principal: Principal,
    Key(key): Key,
    Body(input): Body<Members>,
) -> Result<(StatusCode, Json<Value>)> {
    check_members(&input.subscribers, &input.context)?;
    for id in &input.subscribers {
        valid(within("subscribers", id, 1, 128))?;
    }
    if let Some(condition) = &input.condition {
        crate::logic::check(condition)
            .map_err(|error| refused(format!("The `condition` is wrong: {error}.")))?;
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let topic = topic_id(&mut tx, &key)
        .await?
        .ok_or_else(|| ApiError::not_found("Topic"))?;
    let unknown: Option<String> = sqlx::query_scalar(
        "select given from unnest($1::text[]) given
         where not exists (select 1 from subscribers where subscriber_id = given) limit 1",
    )
    .bind(&input.subscribers)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(id) = unknown {
        return Err(refused(format!("There is no subscriber `{id}`."))
            .hint("Create it first with `POST /v1/subscribers`."));
    }
    sqlx::query(
        "insert into topic_subscriptions(org_id, environment_id, topic_id, subscriber_id, context, condition)
         select distinct on (given) $1, $2, $3, given, $5, $6 from unnest($4::text[]) given
         on conflict (org_id, environment_id, topic_id, subscriber_id, context)
         do update set condition = excluded.condition",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(topic)
    .bind(&input.subscribers)
    .bind(Stored(&input.context))
    .bind(&input.condition)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"added": input.subscribers.len()})),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Leaving {
    subscribers: Vec<String>,
    #[serde(default)]
    context: ContextKeys,
}

async fn unsubscribe(
    State(app): State<App>,
    principal: Principal,
    Key(key): Key,
    Body(input): Body<Leaving>,
) -> Result<Json<Value>> {
    check_members(&input.subscribers, &input.context)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let removed = sqlx::query(
        "delete from topic_subscriptions where topic_id in (select id from topics where key = $1)
            and subscriber_id = any($2) and context = $3",
    )
    .bind(&key)
    .bind(&input.subscribers)
    .bind(Stored(&input.context))
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"removed": removed.rows_affected()})))
}

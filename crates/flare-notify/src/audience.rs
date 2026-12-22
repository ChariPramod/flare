use crate::{
    model::{Check, ContextKeys, Profile, within},
    preferences::Saved,
};
use chrono::{DateTime, Utc};
use flare_core::{Tenant, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::types::Json;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
pub enum TopicTag {
    Topic,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TopicTarget {
    #[serde(rename = "type")]
    kind: TopicTag,
    pub topic_key: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Target {
    Id(String),
    Topic(TopicTarget),
    Profile(Box<Profile>),
}

impl Target {
    pub fn check(&self) -> Check {
        match self {
            Self::Id(id) => within("to", id, 1, 128),
            Self::Topic(topic) => within("topicKey", &topic.topic_key, 1, 128),
            Self::Profile(profile) => profile.check(),
        }
    }
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct Subscriber {
    pub id: Uuid,
    pub org_id: Uuid,
    pub environment_id: Uuid,
    pub subscriber_id: String,
    pub profile: Value,
    pub preferences: Json<Saved>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
pub struct Member {
    pub profile: Value,
    pub context: Json<ContextKeys>,
    pub condition: Option<Value>,
}

pub fn id_of(profile: &Value) -> &str {
    profile["subscriberId"].as_str().unwrap_or_default()
}

pub async fn everyone(tx: &mut Tx) -> sqlx::Result<Vec<Value>> {
    sqlx::query_scalar("select profile from subscribers order by created_at, id")
        .fetch_all(&mut **tx)
        .await
}

pub async fn members(tx: &mut Tx, topic: &str) -> sqlx::Result<Vec<Member>> {
    sqlx::query_as(
        "select s.profile, m.context, m.condition from topic_subscriptions m
         join topics t on t.id = m.topic_id and t.org_id = m.org_id and t.environment_id = m.environment_id
         join subscribers s on s.subscriber_id = m.subscriber_id and s.org_id = m.org_id
            and s.environment_id = m.environment_id
         where t.key = $1 order by s.created_at, s.id",
    )
    .bind(topic)
    .fetch_all(&mut **tx)
    .await
}

pub async fn find(tx: &mut Tx, id: &str) -> sqlx::Result<Option<Subscriber>> {
    sqlx::query_as("select * from subscribers where subscriber_id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
}

pub async fn ensure(tx: &mut Tx, tenant: Tenant, id: &str) -> sqlx::Result<Value> {
    sqlx::query_scalar(
        "insert into subscribers(org_id, environment_id, subscriber_id, profile) values ($1, $2, $3, $4)
         on conflict (org_id, environment_id, subscriber_id) do update set updated_at = now() returning profile",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .bind(json!({"subscriberId": id}))
    .fetch_one(&mut **tx)
    .await
}

pub async fn save(tx: &mut Tx, tenant: Tenant, profile: &Profile) -> sqlx::Result<Subscriber> {
    sqlx::query_as(
        "insert into subscribers(org_id, environment_id, subscriber_id, profile) values ($1, $2, $3, $4)
         on conflict (org_id, environment_id, subscriber_id)
         do update set profile = excluded.profile, updated_at = now() returning *",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&profile.subscriber_id)
    .bind(Json(profile.complete()))
    .fetch_one(&mut **tx)
    .await
}

pub async fn update_all(
    tx: &mut Tx,
    tenant: Tenant,
    profiles: &[&Profile],
) -> sqlx::Result<Vec<String>> {
    let ids: Vec<&str> = profiles
        .iter()
        .map(|profile| profile.subscriber_id.as_str())
        .collect();
    let complete: Vec<Json<Profile>> = profiles
        .iter()
        .map(|profile| Json(profile.complete()))
        .collect();
    let given: Vec<Json<&&Profile>> = profiles.iter().map(Json).collect();
    let saved: Vec<(String, bool)> = sqlx::query_as(
        "with given as (
            select * from unnest($3::text[], $4::jsonb[], $5::jsonb[]) as row(id, complete, changes)
         ), added as (
            insert into subscribers(org_id, environment_id, subscriber_id, profile)
            select $1, $2, id, complete from given
            on conflict (org_id, environment_id, subscriber_id) do nothing returning subscriber_id
         ), changed as (
            update subscribers set updated_at = now(), profile = subscribers.profile || given.changes
                || jsonb_build_object('data', coalesce(subscribers.profile->'data', '{}')
                    || coalesce(given.changes->'data', '{}'))
            from given where subscribers.subscriber_id = given.id returning subscribers.subscriber_id
         )
         select subscriber_id, true from added union all select subscriber_id, false from changed",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(ids)
    .bind(complete)
    .bind(given)
    .fetch_all(&mut **tx)
    .await?;
    let created = saved.into_iter().filter(|(_, created)| *created);
    Ok(created.map(|(id, _)| id).collect())
}

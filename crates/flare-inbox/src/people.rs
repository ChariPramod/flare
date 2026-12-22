use flare_core::{ApiError, App, Result, db::Tx};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct Member {
    pub id: Uuid,
    pub name: String,
    pub email: String,
}

pub async fn member(app: &App, org_id: Uuid, email: &str) -> Result<Member> {
    sqlx::query_as(
        "select u.id, u.name, u.email from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and lower(u.email) = lower($2)",
    )
    .bind(org_id)
    .bind(email.trim())
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(|| {
        ApiError::validation("The `assignee` must be the email address of a member of your team.")
    })
}

pub enum Assigned {
    To(Uuid),
    Nobody(Vec<Uuid>),
}

pub async fn assigned(app: &App, org_id: Uuid, wanted: &str) -> Result<Assigned> {
    if wanted.trim() != "none" {
        return Ok(Assigned::To(member(app, org_id, wanted).await?.id));
    }
    let team = sqlx::query_scalar("select user_id from memberships where org_id = $1")
        .bind(org_id)
        .fetch_all(&app.db)
        .await?;
    Ok(Assigned::Nobody(team))
}

pub async fn members(app: &App, org_id: Uuid, ids: &[Uuid]) -> Result<HashMap<Uuid, Member>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let members: Vec<Member> = sqlx::query_as(
        "select u.id, u.name, u.email from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and u.id = any($2)",
    )
    .bind(org_id)
    .bind(ids)
    .fetch_all(&app.db)
    .await?;
    Ok(members
        .into_iter()
        .map(|member| (member.id, member))
        .collect())
}

pub async fn authors(app: &App, tx: &mut Tx, ids: &[Uuid]) -> Result<HashMap<Uuid, Value>> {
    let keys: Vec<(Uuid, String)> =
        sqlx::query_as("select id, name from api_keys where id = any($1)")
            .bind(ids)
            .fetch_all(&mut **tx)
            .await?;
    let mut authors: HashMap<Uuid, Value> = keys
        .into_iter()
        .map(|(id, name)| (id, json!({"type": "api_key", "id": id, "name": name})))
        .collect();
    let others: Vec<Uuid> = ids
        .iter()
        .copied()
        .filter(|id| !authors.contains_key(id))
        .collect();
    if others.is_empty() {
        return Ok(authors);
    }
    let people: Vec<(Uuid, String)> =
        sqlx::query_as("select id, name from users where id = any($1)")
            .bind(others)
            .fetch_all(&app.db)
            .await?;
    authors.extend(
        people
            .into_iter()
            .map(|(id, name)| (id, json!({"type": "person", "id": id, "name": name}))),
    );
    Ok(authors)
}

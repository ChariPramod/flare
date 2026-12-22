use crate::{
    audit,
    input::{Person, person},
    limits::Caller,
};
use axum::{
    Extension, Json, Router,
    extract::State,
    http::StatusCode,
    routing::{delete, get, post},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Page, Params, Principal, Result, db::Tx, page::PageQuery,
};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{PgExecutor, QueryBuilder};
use uuid::Uuid;

const LIFETIME: Duration = Duration::hours(12);

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/auth/logout", post(logout))
        .route("/v1/auth/me", get(me))
        .route("/sessions", get(list))
        .route("/sessions/{id}", delete(revoke))
        .route("/sessions/revoke-others", post(revoke_others))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct User {
    pub id: Uuid,
    pub name: String,
    pub email: String,
    pub mfa_enabled: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Organization {
    pub id: Uuid,
    pub name: String,
    pub role: String,
    pub environments: Value,
}

#[derive(Debug, Serialize)]
pub struct Issued {
    token: String,
    expires_in: i64,
    user: User,
    organizations: Vec<Organization>,
}

pub async fn user(db: impl PgExecutor<'_>, id: Uuid) -> sqlx::Result<User> {
    sqlx::query_as(
        "select id, name, email, mfa_secret is not null as mfa_enabled from users where id = $1",
    )
    .bind(id)
    .fetch_one(db)
    .await
}

async fn organizations(db: impl PgExecutor<'_>, user_id: Uuid) -> sqlx::Result<Vec<Organization>> {
    sqlx::query_as(
        "select o.id, o.name, m.role,
            json_agg(json_build_object('id', e.id, 'name', coalesce(e.label, e.name),
                'production', e.name = 'Production') order by e.name) as environments
         from memberships m
         join organizations o on o.id = m.org_id
         join environments e on e.org_id = o.id
         where m.user_id = $1 group by o.id, m.role order by o.created_at",
    )
    .bind(user_id)
    .fetch_all(db)
    .await
}

pub async fn issue(tx: &mut Tx, app: &App, user_id: Uuid, caller: &Caller) -> Result<Issued> {
    let session_id: Uuid = sqlx::query_scalar(
        "insert into sessions(user_id, expires_at, created_ip, user_agent)
         values ($1, now() + make_interval(secs => $2), $3, $4) returning id",
    )
    .bind(user_id)
    .bind(LIFETIME.num_seconds() as f64)
    .bind(&caller.address)
    .bind(&caller.user_agent)
    .fetch_one(&mut **tx)
    .await?;
    let now = Utc::now().timestamp();
    let claims = json!({
        "sub": user_id,
        "jti": session_id,
        "iss": "flare",
        "aud": "flare-dashboard",
        "iat": now,
        "exp": now + LIFETIME.num_seconds(),
    });
    let header = Header {
        typ: None,
        ..Header::new(Algorithm::HS256)
    };
    let key = EncodingKey::from_secret(app.config.jwt_secret.as_bytes());
    let token = jsonwebtoken::encode(&header, &claims, &key.map_err(ApiError::internal)?)
        .map_err(ApiError::internal)?;
    Ok(Issued {
        token,
        expires_in: LIFETIME.num_seconds(),
        user: user(&mut **tx, user_id).await?,
        organizations: organizations(&mut **tx, user_id).await?,
    })
}

async fn logout(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<(StatusCode, Json<Value>)> {
    let person = person(&principal)?;
    sqlx::query("update sessions set revoked_at = now() where id = $1 and user_id = $2")
        .bind(person.session_id)
        .bind(person.user_id)
        .execute(&app.db)
        .await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}

async fn me(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    let mut user = serde_json::to_value(user(&app.db, person.user_id).await?)?;
    user["staff"] = app
        .config
        .operator_user_ids
        .contains(&person.user_id)
        .into();
    Ok(Json(json!({
        "user": user,
        "principal": {
            "orgId": principal.tenant.org_id,
            "environmentId": principal.tenant.environment_id,
            "actorId": person.user_id,
            "sessionId": person.session_id,
            "role": principal.role.as_str(),
            "kind": "session",
            "production": principal.production,
        },
        "organizations": organizations(&app.db, person.user_id).await?,
    })))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Session {
    id: Uuid,
    current: bool,
    created_at: DateTime<Utc>,
    created_ip: Option<String>,
    user_agent: Option<String>,
    last_used_at: Option<DateTime<Utc>>,
    last_used_ip: Option<String>,
    expires_at: DateTime<Utc>,
}

async fn list(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Session>>> {
    let person = person(&principal)?;
    let page = Page::try_from(query)?;
    let mut query = QueryBuilder::new("select id, id = ");
    query.push_bind(person.session_id);
    query.push(
        " as current, created_at, created_ip, user_agent, last_used_at, last_used_ip, expires_at
         from sessions where revoked_at is null and expires_at > now() and user_id = ",
    );
    query.push_bind(person.user_id);
    page.push(&mut query, "sessions");
    let rows = query.build_query_as().fetch_all(&app.db).await?;
    Ok(Json(page.finish(rows)))
}

async fn revoke(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Id(id): Id,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    let mut tx = app.db.begin().await?;
    let revoked = sqlx::query(
        "update sessions set revoked_at = now()
         where id = $1 and user_id = $2 and revoked_at is null and expires_at > now()",
    )
    .bind(id)
    .bind(person.user_id)
    .execute(&mut *tx)
    .await?;
    if revoked.rows_affected() == 0 {
        return Err(ApiError::not_found("Session"));
    }
    audit::record(&mut tx, &principal, "session.revoked", id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "session", "id": id, "deleted": true}),
    ))
}

pub async fn end_others(tx: &mut Tx, person: Person) -> sqlx::Result<u64> {
    let ended = sqlx::query(
        "update sessions set revoked_at = now()
         where user_id = $1 and id <> $2 and revoked_at is null and expires_at > now()",
    )
    .bind(person.user_id)
    .bind(person.session_id)
    .execute(&mut **tx)
    .await?;
    Ok(ended.rows_affected())
}

async fn revoke_others(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Value>> {
    let person = person(&principal)?;
    let mut tx = app.db.begin().await?;
    let revoked = end_others(&mut tx, person).await?;
    if revoked > 0 {
        let count = json!({"others": true, "revoked": revoked});
        audit::record(
            &mut tx,
            &principal,
            "session.revoked",
            person.session_id,
            count,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "session", "revoked": revoked})))
}

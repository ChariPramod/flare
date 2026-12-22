use crate::{
    audit,
    input::{TOKEN, bad, email, length, person},
    invites::{self, SentInvite},
};
use axum::{
    Extension, Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    auth::{Action, Role},
    crypto::sha256_hex,
    v1::{Body, Id},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/team", get(members))
        .route("/v1/team/invites", get(open_invites).post(invite))
        .route("/v1/team/accept-invite", post(accept_invite))
        .route("/v1/team/{id}", patch(change_role).delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct Member {
    id: Uuid,
    name: String,
    email: String,
    role: String,
    created_at: DateTime<Utc>,
    last_seen_at: Option<DateTime<Utc>>,
}

async fn members(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Member>>> {
    person(&principal)?;
    let members = sqlx::query_as(
        "select u.id, u.name, u.email, m.role, m.created_at,
            (select max(s.last_used_at) from sessions s where s.user_id = u.id) as last_seen_at
         from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by m.created_at",
    )
    .bind(principal.tenant.org_id)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(members))
}

#[derive(Serialize, sqlx::FromRow)]
struct OpenInvite {
    id: Uuid,
    email: String,
    role: String,
    expires_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    #[sqlx(skip)]
    invited_by: Option<String>,
}

async fn open_invites(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<OpenInvite>>> {
    principal.require(Action::ManageTeam)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut invites: Vec<OpenInvite> = sqlx::query_as(
        "select distinct on (email) id, email, role, expires_at, created_at from invites
         where accepted_at is null and expires_at > now() order by email, expires_at desc",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let ids: Vec<String> = invites.iter().map(|invite| invite.id.to_string()).collect();
    let mut people: HashMap<String, String> = sqlx::query_as(
        "select a.resource_id, u.name from audit_logs a join users u on u.id::text = a.actor_id
         where a.org_id = $1 and a.action = 'member.invited' and a.resource_id = any($2)
            and a.created_at > now() - interval '8 days'",
    )
    .bind(principal.tenant.org_id)
    .bind(ids)
    .fetch_all(&app.db)
    .await?
    .into_iter()
    .collect();
    for invite in &mut invites {
        invite.invited_by = people.remove(&invite.id.to_string());
    }
    Ok(Json(invites))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum InvitedRole {
    Admin,
    Developer,
    Viewer,
}

impl InvitedRole {
    fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Developer => "developer",
            Self::Viewer => "viewer",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewInvite {
    email: String,
    role: InvitedRole,
}

async fn invite(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<NewInvite>,
) -> Result<(StatusCode, Json<SentInvite>)> {
    principal.require(Action::ManageTeam)?;
    let address = email(&input.email)?;
    let sent = invites::issue(&app, &principal, &address, input.role.as_str()).await?;
    Ok((StatusCode::CREATED, Json(sent)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AcceptInvite {
    token: String,
}

async fn accept_invite(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<AcceptInvite>,
) -> Result<(StatusCode, Json<Value>)> {
    let user_id = person(&principal)?.user_id;
    length("token", &input.token, TOKEN)?;
    let mut tx = app.db.begin().await?;
    let invite: Option<(Uuid, Uuid, String)> = sqlx::query_as(
        "select i.id, i.org_id, i.role from invites i join users u on u.email = i.email
         where u.id = $1 and i.token_hash = $2 and i.accepted_at is null and i.expires_at > now()
         for update of i",
    )
    .bind(user_id)
    .bind(sha256_hex(&input.token))
    .fetch_optional(&mut *tx)
    .await?;
    let (invite, org_id, role) =
        invite.ok_or_else(|| bad("Invalid or expired invitation for this user"))?;
    sqlx::query(
        "insert into memberships(org_id, user_id, role) values ($1, $2, $3) on conflict do nothing",
    )
    .bind(org_id)
    .bind(user_id)
    .bind(role)
    .execute(&mut *tx)
    .await?;
    sqlx::query("update invites set accepted_at = now() where id = $1")
        .bind(invite)
        .execute(&mut *tx)
        .await?;
    audit::joined(&mut tx, org_id, user_id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(json!({"success": true}))))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChangeRole {
    role: Role,
}

async fn change_role(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Id(id): Id,
    Body(input): Body<ChangeRole>,
) -> Result<Json<Value>> {
    change_member(&app, &principal, id, Some(input.role)).await
}

async fn remove(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Id(id): Id,
) -> Result<Json<Value>> {
    change_member(&app, &principal, id, None).await
}

async fn change_member(
    app: &App,
    principal: &Principal,
    id: Uuid,
    role: Option<Role>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageTeam)?;
    let org_id = principal.tenant.org_id;
    let mut tx = app.db.begin().await?;
    sqlx::query("select id from organizations where id = $1 for update")
        .bind(org_id)
        .execute(&mut *tx)
        .await?;
    let current: Option<String> =
        sqlx::query_scalar("select role from memberships where org_id = $1 and user_id = $2")
            .bind(org_id)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
    let current = current.ok_or_else(|| ApiError::not_found("Member"))?;
    let owned = current == Role::Owner.as_str();
    if (owned || role == Some(Role::Owner)) && principal.role != Role::Owner {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Only an owner can change ownership",
        ));
    }
    if owned && role != Some(Role::Owner) {
        let owners: i64 = sqlx::query_scalar(
            "select count(*) from memberships where org_id = $1 and role = 'owner'",
        )
        .bind(org_id)
        .fetch_one(&mut *tx)
        .await?;
        if owners < 2 {
            return Err(bad("The last owner cannot be removed or demoted")
                .hint("Make another member an owner first."));
        }
    }
    let (statement, action) = match role {
        Some(_) => (
            "update memberships set role = $3 where org_id = $1 and user_id = $2",
            "member.role_changed",
        ),
        None => (
            "delete from memberships where org_id = $1 and user_id = $2 and $3::text is null",
            "member.removed",
        ),
    };
    let role = role.map(Role::as_str);
    sqlx::query(statement)
        .bind(org_id)
        .bind(id)
        .bind(role)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, principal, action, id, json!({"role": role})).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"id": id, "role": role, "removed": role.is_none()}),
    ))
}

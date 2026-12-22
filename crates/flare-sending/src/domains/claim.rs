use super::{
    Create, insert, model,
    model::{COLUMNS, Domain},
    prepare, release, undelivered, verification,
};
use crate::audit;
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Principal, Result,
    cause::{SYSTEM, caused_by},
    db,
    db::Tx,
};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

#[derive(sqlx::FromRow)]
struct Claim {
    id: Uuid,
    domain_id: Uuid,
    name: String,
    region: String,
    token: String,
    status: String,
    blocked_reason: Option<String>,
    failure_reason: Option<String>,
    created_at: DateTime<Utc>,
    expires_at: DateTime<Utc>,
}

impl Claim {
    fn open(&self) -> bool {
        matches!(self.status.as_str(), "pending" | "blocked")
    }

    fn expired(&self) -> bool {
        self.open() && self.expires_at <= Utc::now()
    }

    fn describe(&self) -> Value {
        let status = if self.expired() {
            "expired"
        } else {
            &self.status
        };
        json!({
            "object": "domain_claim",
            "id": self.id,
            "name": self.name,
            "status": status,
            "domain_id": self.domain_id,
            "region": self.region,
            "record": {"type": "TXT", "name": self.name, "value": self.token, "ttl": "Auto"},
            "blocked_reason": self.blocked_reason,
            "failure_reason": self.failure_reason,
            "created_at": self.created_at,
            "expires_at": self.expires_at,
        })
    }
}

async fn load(tx: &mut Tx, domain_id: Uuid) -> Result<Option<Claim>> {
    Ok(sqlx::query_as(
        "select id, domain_id, name, region, token, status, blocked_reason, failure_reason, created_at, expires_at
         from domain_claims where domain_id = $1",
    )
    .bind(domain_id)
    .fetch_optional(&mut **tx)
    .await?)
}

async fn find(app: &App, principal: &Principal, domain_id: Uuid) -> Result<Claim> {
    let mut tx = app.tenant(principal.tenant).await?;
    let claim = load(&mut tx, domain_id)
        .await?
        .ok_or_else(|| ApiError::not_found("Domain claim"))?;
    tx.commit().await?;
    Ok(claim)
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let new = prepare(&app, &principal, input).await?;
    let name = new.name.clone();
    let tenant = principal.tenant;
    let mut tx = app.db.begin().await?;
    if !verification::owned_elsewhere(&mut tx, &name, tenant.org_id).await? {
        return Err(ApiError::validation(format!(
            "No other account has verified `{name}`, so there is nothing to claim."
        ))
        .hint("Add it with POST /domains."));
    }
    db::enter_tenant(&mut tx, tenant).await?;
    let domain = match insert(&app, &mut tx, &principal, new).await? {
        Some(domain) => domain,
        None => {
            let id: Uuid = sqlx::query_scalar("select id from domains where name = $1")
                .bind(&name)
                .fetch_one(&mut *tx)
                .await?;
            model::load(&mut tx, id, true).await?
        }
    };
    if domain.status == "verified" {
        return Err(ApiError::validation(format!(
            "`{name}` is already verified in this environment."
        )));
    }
    if let Some(claim) = load(&mut tx, domain.id).await?
        && claim.open()
        && !claim.expired()
    {
        tx.commit().await?;
        return Ok((StatusCode::OK, Json(claim.describe())));
    }
    sqlx::query(
        "insert into domain_claims(org_id, environment_id, domain_id, name, region, token)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (domain_id) do update set id = gen_random_uuid(), token = excluded.token, status = 'pending',
            blocked_reason = null, failure_reason = null, created_at = now(), expires_at = excluded.expires_at",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(domain.id)
    .bind(&name)
    .bind(&domain.region)
    .bind(token())
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "domain.claim_started",
        Some(domain.id),
        json!({"name": name}),
    )
    .await?;
    let claim = load(&mut tx, domain.id)
        .await?
        .ok_or_else(|| ApiError::not_found("Domain claim"))?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(claim.describe())))
}

fn token() -> String {
    format!("flare-domain-verification={}", Uuid::new_v4().simple())
}

pub async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    Ok(Json(find(&app, &principal, id).await?.describe()))
}

async fn proof_problem(app: &App, claim: &Claim) -> Option<String> {
    match app.dns.txt(&claim.name).await {
        Ok(values) if values.iter().any(|value| value.trim() == claim.token) => None,
        Ok(_) => Some(format!(
            "No TXT record with the value {} exists at {} yet. Changes can take a while to appear.",
            claim.token, claim.name
        )),
        Err(error) => {
            tracing::warn!(domain = claim.name, error = %format!("{error:#}"), "claim lookup failed");
            Some(format!(
                "The DNS servers for {} did not answer. Try again in a minute.",
                claim.name
            ))
        }
    }
}

async fn blocker(tx: &mut Tx, owner: &Domain) -> Result<Option<&'static str>> {
    if undelivered(tx, owner.id).await? {
        return Ok(Some("pending_scheduled_emails"));
    }
    let active: bool = sqlx::query_scalar(
        "select exists(select 1 from messages where domain_id = $1 and not sandbox and created_at > now() - interval '24 hours')",
    )
    .bind(owner.id)
    .fetch_one(&mut **tx)
    .await?;
    if active {
        return Ok(Some("recent_owner_activity"));
    }
    let recent = owner
        .verified_at
        .is_some_and(|at| Utc::now() - at < chrono::Duration::hours(72));
    Ok(recent.then_some("grace_period"))
}

async fn owners(tx: &mut Tx, claim: &Claim, org_id: Uuid) -> Result<Vec<Domain>> {
    let mut query = QueryBuilder::new("select ");
    query
        .push(COLUMNS)
        .push(" from domains where status = 'verified' and name = ")
        .push_bind(&claim.name)
        .push(" and org_id <> ")
        .push_bind(org_id)
        .push(" order by id for update");
    Ok(query.build_query_as().fetch_all(&mut **tx).await?)
}

async fn settle(
    tx: &mut Tx,
    claim: &Claim,
    status: &str,
    blocked: Option<&str>,
    failure: Option<&str>,
) -> sqlx::Result<()> {
    sqlx::query(
        "update domain_claims set status = $2, blocked_reason = $3, failure_reason = $4
         where id = $1 and status in ('pending', 'blocked')",
    )
    .bind(claim.id)
    .bind(status)
    .bind(blocked)
    .bind(failure)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn verify(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let claim = find(&app, &principal, id).await?;
    if !claim.open() || claim.expired() {
        return Ok(Json(claim.describe()));
    }
    let problem = proof_problem(&app, &claim).await;
    let mut tx = app.db.begin().await?;
    if let Some(problem) = problem {
        settle(&mut tx, &claim, "pending", None, Some(&problem)).await?;
        tx.commit().await?;
        return Ok(Json(find(&app, &principal, id).await?.describe()));
    }
    db::advisory_lock(&mut tx, &format!("domain:{}", claim.name)).await?;
    let owners = owners(&mut tx, &claim, principal.tenant.org_id).await?;
    let mut blocked = None;
    for owner in &owners {
        blocked = blocked.or(blocker(&mut tx, owner).await?);
    }
    if blocked.is_some() {
        settle(&mut tx, &claim, "blocked", blocked, None).await?;
        tx.commit().await?;
        return Ok(Json(find(&app, &principal, id).await?.describe()));
    }
    for owner in &owners {
        caused_by(
            SYSTEM.to_owned(),
            release(&app, &mut tx, owner, "domain-claim"),
        )
        .await?;
    }
    settle(&mut tx, &claim, "completed", None, None).await?;
    sqlx::query(
        "update domain_claims set status = 'superseded' where name = $1 and id <> $2 and status in ('pending', 'blocked')",
    )
    .bind(&claim.name)
    .bind(claim.id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update domains set next_check_at = now(), verification_attempts = 0 where id = $1",
    )
    .bind(claim.domain_id)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "domain.claimed",
        Some(claim.domain_id),
        json!({"name": claim.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(find(&app, &principal, id).await?.describe()))
}

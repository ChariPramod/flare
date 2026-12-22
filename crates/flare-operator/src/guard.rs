use axum::{
    Router,
    extract::{FromRequestParts, Request, State},
    http::{HeaderMap, header, request::Parts},
    middleware::{Next, from_fn_with_state},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    auth::{Staff, session_claims},
    db::Tx,
};
use flare_identity::{input::unauthorized, limits};
use serde_json::Value;
use uuid::Uuid;

const RATE: f64 = 10.0;
const BURST: i32 = 30;
const PROOF_RATE: f64 = 1.0 / 6.0;
const PROOF_BURST: i32 = 5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Gate {
    Session,
    Proof,
    Recent,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Operator {
    pub actor_id: Uuid,
    pub session_id: Uuid,
    pub name: String,
    pub email: String,
    pub verified_until: Option<DateTime<Utc>>,
}

pub enum Record {
    Organization {
        org_id: Uuid,
        action: &'static str,
        metadata: Value,
    },
    Route {
        id: Uuid,
        revision: i32,
        action: &'static str,
        metadata: Value,
    },
}

pub struct Change<'a> {
    tx: Tx,
    app: &'a App,
    operator: &'a Operator,
}

#[derive(Clone)]
struct Guard {
    app: App,
    gate: Gate,
}

pub fn protect(app: &App, router: Router<App>, gate: Gate) -> Router<App> {
    let guard = Guard {
        app: app.clone(),
        gate,
    };
    router.route_layer(from_fn_with_state(guard, admit))
}

pub fn no_live_session() -> ApiError {
    unauthorized(
        "operator_session_required",
        "An active MFA-enabled operator session is required",
    )
    .hint("Sign in again with an account that has two-factor sign-in turned on.")
}

fn not_staff() -> ApiError {
    ApiError::forbidden("operator_required", "Platform operator access is required")
}

fn needs_proof() -> ApiError {
    ApiError::forbidden(
        "operator_mfa_required",
        "Recent operator MFA verification is required",
    )
    .hint("Confirm a two-factor code with `POST /v1/operator/step-up`. It lasts 15 minutes.")
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)?
        .to_str()
        .ok()?
        .strip_prefix("Bearer ")
        .filter(|token| !token.is_empty() && !token.contains(char::is_whitespace))
        .filter(|token| !token.starts_with("fl_"))
}

async fn identify(app: &App, headers: &HeaderMap, gate: Gate) -> Result<Operator> {
    let token = bearer(headers).ok_or_else(|| {
        unauthorized(
            "operator_session_required",
            "An operator user session is required",
        )
    })?;
    let claims = session_claims(app, token)?
        .ok_or_else(|| unauthorized("invalid_session", "Invalid or expired operator session"))?;
    if !app.config.operator_user_ids.contains(&claims.sub) {
        return Err(not_staff());
    }
    let operator: Operator = sqlx::query_as(
        "select u.id as actor_id, s.id as session_id, u.name, u.email,
            case when s.operator_mfa_at between now() - interval '15 minutes' and now()
                then s.operator_mfa_at + interval '15 minutes' end as verified_until
         from sessions s join users u on u.id = s.user_id
         where s.id = $1 and s.user_id = $2 and s.revoked_at is null and s.expires_at > now()
            and u.mfa_secret is not null",
    )
    .bind(claims.jti)
    .bind(claims.sub)
    .fetch_optional(&app.db)
    .await?
    .ok_or_else(no_live_session)?;
    if gate == Gate::Recent && operator.verified_until.is_none() {
        return Err(needs_proof());
    }
    Ok(operator)
}

async fn take(app: &App, operator: &Operator, gate: Gate) -> Result<limits::Decision> {
    let id = operator.actor_id;
    let general = limits::take(app, &format!("operator:{id}"), RATE, BURST).await?;
    if gate != Gate::Proof || general.retry_after.is_some() {
        return Ok(general);
    }
    let key = format!("operator-proof:{id}");
    limits::take(app, &key, PROOF_RATE, PROOF_BURST).await
}

async fn admit(
    State(Guard { app, gate }): State<Guard>,
    mut request: Request,
    next: Next,
) -> Response {
    let operator = match identify(&app, request.headers(), gate).await {
        Ok(operator) => operator,
        Err(error) => return error.into_response(),
    };
    let staff = Staff(operator.actor_id);
    let mut response = match take(&app, &operator, gate).await {
        Err(error) => error.into_response(),
        Ok(decision) => {
            let mut response = match decision.enforce() {
                Err(error) => error.into_response(),
                Ok(_) => {
                    request.extensions_mut().insert(operator);
                    next.run(request).await
                }
            };
            decision.write(response.headers_mut());
            response
        }
    };
    response.extensions_mut().insert(staff);
    response
}

impl<S: Send + Sync> FromRequestParts<S> for Operator {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, _: &S) -> Result<Self> {
        parts
            .extensions
            .get::<Self>()
            .cloned()
            .ok_or_else(no_live_session)
    }
}

impl Operator {
    pub async fn begin<'a>(&'a self, app: &'a App) -> Result<Change<'a>> {
        let mut change = Change {
            tx: app.db.begin().await?,
            app,
            operator: self,
        };
        change.authorize().await?;
        Ok(change)
    }

    pub async fn lock_session(&self, tx: &mut Tx) -> sqlx::Result<()> {
        sqlx::query("select id from sessions where id = $1 and user_id = $2 for update")
            .bind(self.session_id)
            .bind(self.actor_id)
            .execute(&mut **tx)
            .await?;
        Ok(())
    }
}

impl Change<'_> {
    pub fn tx(&mut self) -> &mut Tx {
        &mut self.tx
    }

    async fn authorize(&mut self) -> Result<()> {
        let operator = self.operator;
        if !self
            .app
            .config
            .operator_user_ids
            .contains(&operator.actor_id)
        {
            return Err(not_staff());
        }
        sqlx::query("select id from users where id = $1 for update")
            .bind(operator.actor_id)
            .execute(&mut *self.tx)
            .await?;
        operator.lock_session(&mut self.tx).await?;
        let allowed: bool = sqlx::query_scalar(
            "select exists(select 1 from sessions s join users u on u.id = s.user_id
                where s.id = $1 and s.user_id = $2 and s.revoked_at is null
                    and u.mfa_secret is not null and s.expires_at > clock_timestamp()
                    and s.operator_mfa_at >= clock_timestamp() - interval '15 minutes'
                    and s.operator_mfa_at <= clock_timestamp())",
        )
        .bind(operator.session_id)
        .bind(operator.actor_id)
        .fetch_one(&mut *self.tx)
        .await?;
        if allowed { Ok(()) } else { Err(needs_proof()) }
    }

    pub async fn commit(mut self, record: Record) -> Result<()> {
        self.record(record).await?;
        self.authorize().await?;
        self.tx.commit().await?;
        Ok(())
    }

    async fn record(&mut self, record: Record) -> sqlx::Result<()> {
        let Operator {
            actor_id,
            session_id,
            ..
        } = self.operator;
        match record {
            Record::Organization {
                org_id,
                action,
                mut metadata,
            } => {
                metadata["session_id"] = session_id.to_string().into();
                sqlx::query(
                    "insert into audit_logs(org_id, actor_id, action, resource_id, metadata)
                     values ($1, $2, $3, $4, $5)",
                )
                .bind(org_id)
                .bind(actor_id.to_string())
                .bind(action)
                .bind(org_id.to_string())
                .bind(metadata)
                .execute(&mut *self.tx)
                .await?;
            }
            Record::Route {
                id,
                revision,
                action,
                metadata,
            } => {
                sqlx::query(
                    "insert into mail_route_audit(route_id, route_revision, actor_id, session_id, action, metadata)
                     values ($1, $2, $3, $4, $5, $6)",
                )
                .bind(id)
                .bind(revision)
                .bind(actor_id.to_string())
                .bind(session_id)
                .bind(action)
                .bind(metadata)
                .execute(&mut *self.tx)
                .await?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_session_token_is_read() {
        let read = |value: &str| {
            let headers = HeaderMap::from_iter([(header::AUTHORIZATION, value.parse().unwrap())]);
            bearer(&headers).map(str::to_owned)
        };
        assert_eq!(read("Bearer abc.def.ghi").as_deref(), Some("abc.def.ghi"));
        for refused in [
            "",
            "Bearer ",
            "bearer abc",
            "Basic abc",
            "Bearer abc def",
            "Bearer fl_abc",
            "Bearer  abc",
        ] {
            assert_eq!(read(refused), None, "{refused:?}");
        }
    }
}

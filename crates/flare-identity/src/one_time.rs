use flare_core::App;
use sqlx::{PgExecutor, PgPool};

#[derive(Clone, Copy, Debug)]
pub enum Purpose {
    DashboardProof,
    OidcState,
    OidcExchange,
}

impl Purpose {
    fn as_str(self) -> &'static str {
        match self {
            Self::DashboardProof => "dashboard_proof",
            Self::OidcState => "oidc_state",
            Self::OidcExchange => "oidc_exchange",
        }
    }
}

pub async fn claim(
    db: &PgPool,
    purpose: Purpose,
    hash: &str,
    payload: &str,
    seconds: i64,
) -> sqlx::Result<bool> {
    let claimed = sqlx::query(
        "insert into one_time_tokens(purpose, token_hash, payload, expires_at)
         values ($1, $2, $3, now() + make_interval(secs => $4)) on conflict do nothing",
    )
    .bind(purpose.as_str())
    .bind(hash)
    .bind(payload)
    .bind(seconds as f64)
    .execute(db)
    .await?;
    Ok(claimed.rows_affected() == 1)
}

pub async fn peek(db: &PgPool, purpose: Purpose, hash: &str) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "select payload from one_time_tokens where purpose = $1 and token_hash = $2 and expires_at > now()",
    )
    .bind(purpose.as_str())
    .bind(hash)
    .fetch_optional(db)
    .await
}

pub async fn spend(
    db: impl PgExecutor<'_>,
    purpose: Purpose,
    hash: &str,
) -> sqlx::Result<Option<String>> {
    sqlx::query_scalar(
        "delete from one_time_tokens where purpose = $1 and token_hash = $2
            and expires_at > clock_timestamp() returning payload",
    )
    .bind(purpose.as_str())
    .bind(hash)
    .fetch_optional(db)
    .await
}

pub async fn sweep(app: App) -> anyhow::Result<u64> {
    sqlx::query("delete from one_time_tokens where expires_at <= now()")
        .execute(&app.db)
        .await?;
    sqlx::query("delete from rate_buckets where full_at <= now()")
        .execute(&app.db)
        .await?;
    Ok(0)
}

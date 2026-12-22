use crate::{auth::Tenant, cause, crypto::sha256_hex};
use anyhow::{Context, Result, ensure};
use include_dir::{Dir, include_dir};
use sqlx::{Connection, PgConnection, PgPool, Postgres, Transaction, postgres::PgPoolOptions};
use std::time::Duration;

static MIGRATIONS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../packages/db/migrations");
const MIGRATION_LOCK: i64 = 71940312;
const LOCK_PAUSE: Duration = Duration::from_secs(2);
const LOCK_ATTEMPTS: u32 = 100;
const CONCURRENT: &str = ".concurrent.sql";

pub type Tx = Transaction<'static, Postgres>;

pub async fn connect(url: &str, size: u32) -> Result<PgPool> {
    PgPoolOptions::new()
        .max_connections(size)
        .acquire_timeout(Duration::from_secs(10))
        .connect(url)
        .await
        .context("could not connect to PostgreSQL")
}

fn migrations() -> Result<Vec<(String, &'static str)>> {
    let mut files = MIGRATIONS
        .files()
        .filter(|file| file.path().extension().is_some_and(|ext| ext == "sql"))
        .map(|file| {
            let name = file.path().display().to_string();
            let sql = file
                .contents_utf8()
                .with_context(|| format!("{name} is not UTF-8"))?;
            Ok((name, sql))
        })
        .collect::<Result<Vec<_>>>()?;
    files.sort();
    Ok(files)
}

pub fn migrations_fingerprint() -> Result<String> {
    let joined: String = migrations()?
        .iter()
        .map(|(name, sql)| format!("{name}:{}\n", sha256_hex(sql)))
        .collect();
    Ok(sha256_hex(joined))
}

pub async fn migrate(pool: &PgPool) -> Result<Vec<String>> {
    apply_migrations(pool, &migrations()?).await
}

pub async fn apply_migrations(pool: &PgPool, files: &[(String, &str)]) -> Result<Vec<String>> {
    let mut connection = pool.acquire().await?.detach();
    let applied = apply_locked(&mut connection, files).await;
    connection.close().await?;
    applied
}

async fn apply_locked(
    connection: &mut PgConnection,
    files: &[(String, &str)],
) -> Result<Vec<String>> {
    while !sqlx::query_scalar::<_, bool>("select pg_try_advisory_lock($1)")
        .bind(MIGRATION_LOCK)
        .fetch_one(&mut *connection)
        .await?
    {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    sqlx::query("create table if not exists flare_migrations (name text primary key, hash text not null, applied_at timestamptz not null default now())")
        .execute(&mut *connection)
        .await?;
    let mut applied = Vec::new();
    for (name, sql) in files {
        let hash = sha256_hex(sql);
        let previous: Option<String> =
            sqlx::query_scalar("select hash from flare_migrations where name = $1")
                .bind(name)
                .fetch_optional(&mut *connection)
                .await?;
        if let Some(previous) = previous {
            ensure!(
                previous == hash,
                "previously applied migration changed: {name}"
            );
            continue;
        }
        let outcome = if name.ends_with(CONCURRENT) {
            build_indexes(connection, name, sql, &hash).await
        } else {
            apply_file(connection, name, sql, &hash)
                .await
                .map_err(Into::into)
        };
        outcome.with_context(|| format!("migration {name} failed"))?;
        applied.push(name.clone());
    }
    Ok(applied)
}

async fn record(connection: &mut PgConnection, name: &str, hash: &str) -> sqlx::Result<()> {
    sqlx::query("insert into flare_migrations (name, hash) values ($1, $2)")
        .bind(name)
        .bind(hash)
        .execute(connection)
        .await?;
    Ok(())
}

async fn apply_file(
    connection: &mut PgConnection,
    name: &str,
    sql: &str,
    hash: &str,
) -> sqlx::Result<()> {
    for _ in 1..LOCK_ATTEMPTS {
        match apply_once(connection, name, sql, hash).await {
            Err(error) if is_lock_timeout(&error) => tokio::time::sleep(LOCK_PAUSE).await,
            result => return result,
        }
    }
    apply_once(connection, name, sql, hash).await
}

async fn apply_once(
    connection: &mut PgConnection,
    name: &str,
    sql: &str,
    hash: &str,
) -> sqlx::Result<()> {
    let mut tx = connection.begin().await?;
    sqlx::query("set local lock_timeout = '1s'")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(sqlx::AssertSqlSafe(sql.to_owned()))
        .execute(&mut *tx)
        .await?;
    record(&mut tx, name, hash).await?;
    tx.commit().await
}

fn is_lock_timeout(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code == "55P03")
}

async fn build_indexes(
    connection: &mut PgConnection,
    name: &str,
    sql: &str,
    hash: &str,
) -> Result<()> {
    for statement in sql.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        let (create, rest) = statement
            .split_once("INDEX ")
            .context("only CREATE INDEX is allowed here")?;
        let index = rest.split_whitespace().next().unwrap_or_default();
        let unfinished: bool = sqlx::query_scalar(
            "select exists (select 1 from pg_index where indexrelid = to_regclass($1) and not indisvalid)",
        )
        .bind(index)
        .fetch_one(&mut *connection)
        .await?;
        if unfinished {
            let drop = format!("DROP INDEX CONCURRENTLY {index}");
            sqlx::raw_sql(sqlx::AssertSqlSafe(drop))
                .execute(&mut *connection)
                .await?;
        }
        let build = format!("{create}INDEX CONCURRENTLY IF NOT EXISTS {rest}");
        sqlx::raw_sql(sqlx::AssertSqlSafe(build))
            .execute(&mut *connection)
            .await
            .with_context(|| format!("index {index}"))?;
    }
    Ok(record(connection, name, hash).await?)
}

pub async fn begin_tenant(pool: &PgPool, tenant: Tenant) -> sqlx::Result<Tx> {
    let mut tx = pool.begin().await?;
    enter_tenant(&mut tx, tenant).await?;
    Ok(tx)
}

pub async fn enter_tenant(tx: &mut Tx, tenant: Tenant) -> sqlx::Result<()> {
    sqlx::query("set local role flare_tenant")
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "select set_config('flare.org_id', $1, true), set_config('flare.environment_id', $2, true),
            set_config('flare.actor', $3, true)",
    )
    .bind(tenant.org_id.to_string())
    .bind(tenant.environment_id.to_string())
    .bind(cause::current())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn advisory_lock(tx: &mut Tx, key: &str) -> sqlx::Result<()> {
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(key)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn pending_migrations(pool: &PgPool) -> Result<Vec<String>> {
    let known: bool = sqlx::query_scalar("select to_regclass('flare_migrations') is not null")
        .fetch_one(pool)
        .await?;
    let applied: Vec<String> = if known {
        sqlx::query_scalar("select name from flare_migrations")
            .fetch_all(pool)
            .await?
    } else {
        Vec::new()
    };
    Ok(migrations()?
        .into_iter()
        .map(|(name, _)| name)
        .filter(|name| !applied.contains(name))
        .collect())
}

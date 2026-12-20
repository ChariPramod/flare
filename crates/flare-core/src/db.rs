use crate::{auth::Tenant, crypto::sha256_hex};
use anyhow::{Context, Result, ensure};
use include_dir::{Dir, include_dir};
use sqlx::{PgPool, Postgres, Transaction, postgres::PgPoolOptions};
use std::time::Duration;

static MIGRATIONS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../../packages/db/migrations");
const MIGRATION_LOCK: i64 = 71940312;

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
    let mut tx = pool.begin().await?;
    sqlx::query("select pg_advisory_xact_lock($1)")
        .bind(MIGRATION_LOCK)
        .execute(&mut *tx)
        .await?;
    sqlx::query("create table if not exists flare_migrations (name text primary key, hash text not null, applied_at timestamptz not null default now())")
        .execute(&mut *tx)
        .await?;
    let mut applied = Vec::new();
    for (name, sql) in migrations()? {
        let hash = sha256_hex(sql);
        let previous: Option<String> =
            sqlx::query_scalar("select hash from flare_migrations where name = $1")
                .bind(&name)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(previous) = previous {
            ensure!(
                previous == hash,
                "previously applied migration changed: {name}"
            );
            continue;
        }
        sqlx::raw_sql(sql)
            .execute(&mut *tx)
            .await
            .with_context(|| format!("migration {name} failed"))?;
        sqlx::query("insert into flare_migrations (name, hash) values ($1, $2)")
            .bind(&name)
            .bind(&hash)
            .execute(&mut *tx)
            .await?;
        applied.push(name);
    }
    tx.commit().await?;
    Ok(applied)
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
        "select set_config('flare.org_id', $1, true), set_config('flare.environment_id', $2, true)",
    )
    .bind(tenant.org_id.to_string())
    .bind(tenant.environment_id.to_string())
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

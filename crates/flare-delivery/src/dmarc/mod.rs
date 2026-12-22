mod report;
mod unpack;

use anyhow::Context;
use bytes::Bytes;
use chrono::Utc;
use flare_core::{ApiError, App, Result, Tenant, db::Tx};
use report::{Report, Source};
use uuid::Uuid;

pub const MAILBOX: &str = "dmarc";
pub const KEPT_DAYS: i32 = 400;
const MAX_PER_DAY: i64 = 1_000;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Destination {
    pub org_id: Uuid,
    pub environment_id: Uuid,
    pub domain_id: Uuid,
    pub name: String,
}

#[derive(Clone, Debug)]
pub struct Stored {
    pub id: Uuid,
    pub is_new: bool,
    pub reporter: String,
    pub sources: usize,
}

impl Destination {
    fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.environment_id,
        }
    }

    fn covers(&self, reported: &str) -> bool {
        let below = |name: &str, parent: &str| {
            name.strip_suffix(parent)
                .is_some_and(|rest| rest.ends_with('.'))
        };
        let is_registrable = psl::domain_str(reported).is_some();
        self.name == reported || (is_registrable && below(&self.name, reported))
    }
}

pub fn address(return_path_host: &str) -> String {
    format!("{MAILBOX}@{return_path_host}")
}

pub async fn destinations(app: &App, address: &str) -> sqlx::Result<Vec<Destination>> {
    let Some((prefix, name)) = address
        .strip_prefix(MAILBOX)
        .and_then(|rest| rest.strip_prefix('@'))
        .and_then(|host| host.split_once('.'))
    else {
        return Ok(Vec::new());
    };
    sqlx::query_as(
        "select org_id, environment_id, id as domain_id, name from domains
         where name = $1 and coalesce(return_path, $3) = $2 and sending and status = 'verified'
            and deleted_at is null order by created_at, id",
    )
    .bind(name)
    .bind(prefix)
    .bind(&app.config.return_path_prefix)
    .fetch_all(&app.db)
    .await
}

pub async fn receive(app: &App, destination: &Destination, file: Bytes) -> Result<Stored> {
    let report = tokio::task::spawn_blocking(move || {
        unpack::unpack(&file).and_then(|content| report::parse(&content, Utc::now()))
    })
    .await
    .context("reading a DMARC report stopped")??;
    if !destination.covers(&report.domain) {
        return Err(ApiError::validation(format!(
            "The report is about `{}`, not about `{}`.",
            report.domain, destination.name
        )));
    }
    let mut tx = app.tenant(destination.tenant()).await?;
    let stored = save(&mut tx, destination, &report).await?;
    tx.commit().await?;
    Ok(stored)
}

async fn save(tx: &mut Tx, destination: &Destination, report: &Report) -> Result<Stored> {
    let stored = |id, is_new| Stored {
        id,
        is_new,
        reporter: report.reporter.clone(),
        sources: report.sources.len(),
    };
    let known: Option<Uuid> = sqlx::query_scalar(
        "select id from dmarc_reports where domain_id = $1 and reporter = $2 and report_id = $3",
    )
    .bind(destination.domain_id)
    .bind(&report.reporter)
    .bind(&report.report_id)
    .fetch_optional(&mut **tx)
    .await?;
    if let Some(id) = known {
        return Ok(stored(id, false));
    }
    let today: i64 = sqlx::query_scalar(
        "select count(*) from dmarc_reports where domain_id = $1 and created_at > now() - interval '1 day'",
    )
    .bind(destination.domain_id)
    .fetch_one(&mut **tx)
    .await?;
    if today >= MAX_PER_DAY {
        return Err(ApiError::too_many(
            "daily_quota_exceeded",
            format!("A domain takes up to {MAX_PER_DAY} DMARC reports per day."),
            3600,
        ));
    }
    let id: Option<Uuid> = sqlx::query_scalar(
        "insert into dmarc_reports(org_id, environment_id, domain_id, reporter, report_id, policy, begins_at, ends_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (domain_id, reporter, report_id) do nothing returning id",
    )
    .bind(destination.org_id)
    .bind(destination.environment_id)
    .bind(destination.domain_id)
    .bind(&report.reporter)
    .bind(&report.report_id)
    .bind(&report.policy)
    .bind(report.begins_at)
    .bind(report.ends_at)
    .fetch_optional(&mut **tx)
    .await?;
    let id = id.ok_or_else(|| {
        ApiError::conflict(
            "concurrent_requests",
            "The same report is being stored by another request. Try again.",
        )
    })?;
    insert_sources(tx, destination, id, &report.sources).await?;
    Ok(stored(id, true))
}

async fn insert_sources(
    tx: &mut Tx,
    destination: &Destination,
    report_id: Uuid,
    sources: &[Source],
) -> Result<()> {
    let rows: Vec<serde_json::Value> = sources
        .iter()
        .enumerate()
        .map(|(ordinal, source)| {
            serde_json::json!({
                "ordinal": ordinal,
                "source_ip": source.ip,
                "messages": source.messages,
                "disposition": source.disposition,
                "dkim_pass": source.dkim_pass,
                "spf_pass": source.spf_pass,
                "header_from": source.header_from,
                "dkim_domains": source.dkim_domains,
                "spf_domains": source.spf_domains,
            })
        })
        .collect();
    sqlx::query(
        "insert into dmarc_sources(org_id, environment_id, report_id, ordinal, source_ip, messages, disposition,
            dkim_pass, spf_pass, header_from, dkim_domains, spf_domains)
         select $1, $2, $3, ordinal, source_ip, messages, disposition, dkim_pass, spf_pass, header_from,
            dkim_domains, spf_domains
         from jsonb_to_recordset($4) as source(ordinal integer, source_ip inet, messages bigint, disposition text,
            dkim_pass boolean, spf_pass boolean, header_from text, dkim_domains text[], spf_domains text[])",
    )
    .bind(destination.org_id)
    .bind(destination.environment_id)
    .bind(report_id)
    .bind(serde_json::Value::Array(rows))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(crate) async fn forget_old(app: &App) -> sqlx::Result<u64> {
    let deleted = sqlx::query(
        "delete from dmarc_reports where created_at < now() - make_interval(days => $1)",
    )
    .bind(KEPT_DAYS)
    .execute(&app.db)
    .await?;
    Ok(deleted.rows_affected())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_cover_the_domain_and_the_policy_above_it() {
        let destination = Destination {
            org_id: Uuid::nil(),
            environment_id: Uuid::nil(),
            domain_id: Uuid::nil(),
            name: "mail.example.com".into(),
        };
        for (reported, expected) in [
            ("mail.example.com", true),
            ("example.com", true),
            ("com", false),
            ("ample.com", false),
            ("a.mail.example.com", false),
        ] {
            assert_eq!(destination.covers(reported), expected, "{reported}");
        }
    }
}

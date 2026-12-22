use super::{
    model::{self, Domain},
    records::{self, Purpose},
};
use crate::audit;
use axum::{Json, body::Bytes, extract::State, http::StatusCode};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Id, Params, Principal, Result};
use flare_delivery::dmarc::{self, Destination};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const DEFAULT_DAYS: i64 = 30;
const MAX_DAYS: i64 = 90;
const MAX_SOURCES: i64 = 100;

#[derive(Deserialize)]
pub struct Period {
    days: Option<i64>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Totals {
    reports: i64,
    messages: i64,
    pass: i64,
    fail: i64,
    dkim_pass: i64,
    spf_pass: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Source {
    ip: String,
    messages: i64,
    pass: i64,
    fail: i64,
    dkim_pass: i64,
    spf_pass: i64,
    quarantined: i64,
    rejected: i64,
    dkim_domains: Vec<String>,
    spf_domains: Vec<String>,
    reporters: Vec<String>,
    last_reported_at: DateTime<Utc>,
}

fn with_address(current: Option<&str>, inherited: Option<&str>, address: &str) -> String {
    let policy = inherited.unwrap_or("none");
    let current = current.map_or_else(|| format!("v=DMARC1; p={policy}"), str::to_owned);
    let target = format!("mailto:{address}");
    if current.contains(&target) {
        return current;
    }
    let mut parts: Vec<String> = current
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_owned)
        .collect();
    let existing = parts.iter_mut().find(|part| {
        part.split_once('=')
            .is_some_and(|(name, _)| name.trim().eq_ignore_ascii_case("rua"))
    });
    match existing {
        Some(part) => part.push_str(&format!(",{target}")),
        None => parts.push(format!("rua={target}")),
    }
    parts.join("; ")
}

fn intake(app: &App, domain: &Domain, inherited: Option<&str>) -> Value {
    if !domain.sending || records::uses_postal(&app.config) {
        return Value::Null;
    }
    let address = dmarc::address(&records::return_path(&app.config, domain));
    let current = domain
        .current_records(&app.config)
        .into_iter()
        .find(|record| record.purpose == Purpose::Dmarc)
        .and_then(|record| record.found.first().cloned());
    json!({
        "address": address,
        "active": domain.status == "verified",
        "record": {
            "type": "TXT",
            "name": format!("_dmarc.{}", domain.name),
            "value": with_address(current.as_deref(), inherited, &address),
        },
    })
}

pub async fn show(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(period): Params<Period>,
) -> Result<Json<Value>> {
    let days = period.days.unwrap_or(DEFAULT_DAYS);
    if !(1..=MAX_DAYS).contains(&days) {
        return Err(ApiError::validation(format!(
            "The `days` must be between 1 and {MAX_DAYS}."
        )));
    }
    let to = Utc::now();
    let from = to - Duration::days(days);
    let mut tx = app.tenant(principal.tenant).await?;
    let domain = model::load(&mut tx, id, false).await?;
    let inherited: Option<String> = sqlx::query_scalar(
        "select dmarc_evidence->>'policy' from domains
         where id = $1 and dmarc_evidence->>'inherited' = 'true' and dmarc_evidence->>'policy' is not null",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let summary: Totals = sqlx::query_as(
        "select count(distinct r.id) as reports, coalesce(sum(s.messages), 0)::bigint as messages,
            coalesce(sum(s.messages) filter (where s.dkim_pass or s.spf_pass), 0)::bigint as pass,
            coalesce(sum(s.messages) filter (where not (s.dkim_pass or s.spf_pass)), 0)::bigint as fail,
            coalesce(sum(s.messages) filter (where s.dkim_pass), 0)::bigint as dkim_pass,
            coalesce(sum(s.messages) filter (where s.spf_pass), 0)::bigint as spf_pass
         from dmarc_reports r left join dmarc_sources s on s.report_id = r.id
         where r.domain_id = $1 and r.ends_at >= $2",
    )
    .bind(id)
    .bind(from)
    .fetch_one(&mut *tx)
    .await?;
    let mut sources: Vec<Source> = sqlx::query_as(
        "with rows as materialized (
            select s.*, r.reporter, r.ends_at, s.dkim_pass or s.spf_pass as passed
            from dmarc_reports r join dmarc_sources s on s.report_id = r.id
            where r.domain_id = $1 and r.ends_at >= $2
         ), top as (
            select source_ip, sum(messages)::bigint as messages,
                coalesce(sum(messages) filter (where passed), 0)::bigint as pass,
                coalesce(sum(messages) filter (where not passed), 0)::bigint as fail,
                coalesce(sum(messages) filter (where dkim_pass), 0)::bigint as dkim_pass,
                coalesce(sum(messages) filter (where spf_pass), 0)::bigint as spf_pass,
                coalesce(sum(messages) filter (where disposition = 'quarantine'), 0)::bigint as quarantined,
                coalesce(sum(messages) filter (where disposition = 'reject'), 0)::bigint as rejected,
                (array_agg(distinct reporter))[1:10] as reporters, max(ends_at) as last_reported_at
            from rows group by source_ip order by 2 desc, 1 limit $3
         ), dkim as (
            select source_ip, (array_agg(distinct name))[1:10] as names from rows, unnest(dkim_domains) as name
            where source_ip in (select source_ip from top) group by source_ip
         ), spf as (
            select source_ip, (array_agg(distinct name))[1:10] as names from rows, unnest(spf_domains) as name
            where source_ip in (select source_ip from top) group by source_ip
         )
         select host(top.source_ip) as ip, top.messages, pass, fail, dkim_pass, spf_pass, quarantined, rejected,
            coalesce(dkim.names, '{}') as dkim_domains, coalesce(spf.names, '{}') as spf_domains, reporters,
            last_reported_at
         from top left join dkim using (source_ip) left join spf using (source_ip)
         order by top.messages desc, top.source_ip",
    )
    .bind(id)
    .bind(from)
    .bind(MAX_SOURCES + 1)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let has_more = sources.len() as i64 > MAX_SOURCES;
    sources.truncate(MAX_SOURCES as usize);
    Ok(Json(json!({
        "object": "domain_dmarc",
        "domain_id": id,
        "domain": domain.name,
        "intake": intake(&app, &domain, inherited.as_deref()),
        "from": from,
        "to": to,
        "summary": summary,
        "has_more_sources": has_more,
        "sources": sources,
    })))
}

pub async fn upload(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    file: Bytes,
) -> Result<(StatusCode, Json<Value>)> {
    if file.is_empty() {
        return Err(ApiError::validation(
            "Send the report file as the request body: XML, gzip or zip.",
        ));
    }
    let tenant = principal.tenant;
    let domain = model::get(&app, tenant, id).await?;
    let destination = Destination {
        org_id: tenant.org_id,
        environment_id: tenant.environment_id,
        domain_id: id,
        name: domain.name,
    };
    let stored = dmarc::receive(&app, &destination, file).await?;
    let status = if stored.is_new {
        record(&app, &principal, stored.id, id).await?;
        StatusCode::CREATED
    } else {
        StatusCode::OK
    };
    let body = json!({
        "object": "dmarc_report",
        "id": stored.id,
        "domain_id": id,
        "reporter": stored.reporter,
        "sources": stored.sources,
        "duplicate": !stored.is_new,
    });
    Ok((status, Json(body)))
}

async fn record(app: &App, principal: &Principal, report: Uuid, domain: Uuid) -> Result<()> {
    let mut tx = app.tenant(principal.tenant).await?;
    let metadata = json!({"domain_id": domain});
    audit::record(
        &mut tx,
        principal,
        "dmarc_report.uploaded",
        Some(report),
        metadata,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_joins_the_record_that_exists() {
        let address = "dmarc@send.example.com";
        assert_eq!(
            with_address(None, None, address),
            "v=DMARC1; p=none; rua=mailto:dmarc@send.example.com"
        );
        assert_eq!(
            with_address(None, Some("reject"), address),
            "v=DMARC1; p=reject; rua=mailto:dmarc@send.example.com"
        );
        let shared = with_address(
            Some("v=DMARC1; p=reject; rua=mailto:a@b.test; pct=50"),
            Some("none"),
            address,
        );
        assert_eq!(
            shared,
            "v=DMARC1; p=reject; rua=mailto:a@b.test,mailto:dmarc@send.example.com; pct=50"
        );
        assert_eq!(with_address(Some(&shared), None, address), shared);
    }
}

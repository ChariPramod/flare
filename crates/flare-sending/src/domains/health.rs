use super::{model, records};
use axum::{Json, extract::State};
use flare_core::{App, Id, Principal, Result};
use flare_mail::lint::{Finding, Severity, authentication_via};
use serde_json::{Value, json};

const PERIOD_DAYS: i32 = 30;
const ENOUGH_EMAILS: i64 = 100;
const BOUNCE_LIMITS: (f64, f64) = (0.02, 0.05);
const COMPLAINT_LIMITS: (f64, f64) = (0.001, 0.003);

fn outcome(findings: &[Finding], area: &str) -> &'static str {
    let worst = findings
        .iter()
        .filter(|finding| finding.id.starts_with(area))
        .map(|finding| finding.severity)
        .min();
    match worst {
        Some(Severity::High) => "fail",
        Some(Severity::Medium | Severity::Low) => "warn",
        None if findings
            .iter()
            .any(|finding| finding.id == "dns_unavailable") =>
        {
            "unknown"
        }
        None => "pass",
    }
}

fn rate(part: i64, whole: i64) -> f64 {
    if whole == 0 {
        0.0
    } else {
        part as f64 / whole as f64
    }
}

fn level(rate: f64, (warning, critical): (f64, f64)) -> &'static str {
    if rate >= critical {
        "critical"
    } else if rate >= warning {
        "warning"
    } else {
        "healthy"
    }
}

pub async fn health(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let domain = model::load(&mut tx, id, false).await?;
    let (sent, delivered, bounced, complained): (i64, i64, i64, i64) = sqlx::query_as(
        "select count(*) filter (where num_nonnulls(r.sent_at, r.delivered_at, r.bounced_at, r.complained_at) > 0),
            count(*) filter (where r.delivered_at is not null),
            count(*) filter (where r.bounced_at is not null),
            count(*) filter (where r.complained_at is not null)
         from messages m
         join message_recipients r on r.org_id = m.org_id and r.environment_id = m.environment_id and r.message_id = m.id
         where m.domain_id = $1 and not m.sandbox and m.created_at > now() - make_interval(days => $2)",
    )
    .bind(id)
    .bind(PERIOD_DAYS)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let report = authentication_via(
        app.dns.as_ref(),
        &domain.name,
        &records::return_path(&app.config, &domain),
        &[domain.dkim_selector.as_str()],
        &app.config.direct_source_ips,
    )
    .await;
    let (bounce_rate, complaint_rate) = (rate(bounced, sent), rate(complained, delivered));
    let (bounces, complaints) = (
        level(bounce_rate, BOUNCE_LIMITS),
        level(complaint_rate, COMPLAINT_LIMITS),
    );
    let reputation = if sent < ENOUGH_EMAILS {
        "not_enough_data"
    } else if [bounces, complaints].contains(&"critical") {
        "critical"
    } else if [bounces, complaints].contains(&"warning") {
        "warning"
    } else {
        "healthy"
    };
    Ok(Json(json!({
        "object": "domain_health",
        "domain_id": id,
        "name": domain.name,
        "score": report.score,
        "checks": {
            "spf": outcome(&report.findings, "spf"),
            "dkim": outcome(&report.findings, "dkim"),
            "dmarc": outcome(&report.findings, "dmarc"),
            "mx": outcome(&report.findings, "mx"),
            "return_path": outcome(&report.findings, "return_path"),
        },
        "findings": report.findings,
        "reputation": {
            "status": reputation,
            "period_days": PERIOD_DAYS,
            "sent": sent,
            "delivered": delivered,
            "bounced": bounced,
            "complained": complained,
            "bounce_rate": bounce_rate,
            "complaint_rate": complaint_rate,
            "thresholds": {
                "bounce_rate": {"warning": BOUNCE_LIMITS.0, "critical": BOUNCE_LIMITS.1},
                "complaint_rate": {"warning": COMPLAINT_LIMITS.0, "critical": COMPLAINT_LIMITS.1},
            },
        },
    })))
}

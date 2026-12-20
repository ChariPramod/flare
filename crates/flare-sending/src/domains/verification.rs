use super::{
    diagnose,
    dmarc::{self, Evidence},
    model::{COLUMNS, Domain},
    records::{self, Purpose, Record, Status},
};
use chrono::Utc;
use flare_core::{App, Result, db, db::Tx, outbox};
use futures::future::join_all;
use sqlx::{QueryBuilder, types::Json};
use uuid::Uuid;

const BATCH: i64 = 10;
const DAY: i64 = 86_400;
const HEALTHY: i64 = 3600;
const INCOMPLETE: i64 = 900;
const OUTAGE: i64 = 60;
const FAILURES_BEFORE_LOSS: i32 = 3;
const ATTEMPTS_BEFORE_FAILED: i32 = 15;

pub struct Examination {
    pub records: Vec<Record>,
    dmarc: Evidence,
}

pub async fn examine(app: &App, domain: &Domain) -> Examination {
    let dns = app.dns.as_ref();
    let known = domain.current_records(&app.config);
    let dmarc = dmarc::resolve(dns, &domain.name, Utc::now()).await;
    let records = join_all(known.into_iter().map(|record| async {
        if record.purpose == Purpose::Dmarc {
            dmarc.apply(record)
        } else {
            diagnose::check(dns, &domain.name, record).await
        }
    }))
    .await;
    Examination { records, dmarc }
}

fn backoff(attempts: i32) -> i64 {
    (30 << attempts.clamp(0, 12)).min(DAY)
}

#[derive(Debug, PartialEq, Eq)]
struct Decision {
    status: &'static str,
    attempts: i32,
    delay: i64,
}

fn decide(status: &str, attempts: i32, proof: Status, complete: bool) -> Decision {
    let decision = |status, attempts, delay| Decision {
        status,
        attempts,
        delay,
    };
    match (status, proof) {
        (_, Status::Verified) => {
            decision("verified", 0, if complete { HEALTHY } else { INCOMPLETE })
        }
        ("verified", Status::TemporaryFailure) => decision("verified", attempts, OUTAGE),
        ("verified", _) if attempts + 1 < FAILURES_BEFORE_LOSS => {
            decision("verified", attempts + 1, INCOMPLETE)
        }
        ("verified", _) => decision("failed", 1, backoff(0)),
        ("failed", _) => decision("failed", attempts + 1, backoff(attempts)),
        _ if attempts + 1 >= ATTEMPTS_BEFORE_FAILED => {
            decision("failed", attempts + 1, backoff(attempts))
        }
        _ => decision("pending", attempts + 1, backoff(attempts)),
    }
}

pub async fn owned_elsewhere(tx: &mut Tx, name: &str, org_id: Uuid) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "select exists(select 1 from domains where name = $1 and status = 'verified' and org_id <> $2)",
    )
    .bind(name)
    .bind(org_id)
    .fetch_one(&mut **tx)
    .await
}

fn status_at(records: &[Record], selector: Option<&str>, domain: &str) -> Option<Status> {
    let host = records::dkim_host(selector?, domain);
    records
        .iter()
        .find(|record| record.name == host)
        .map(|record| record.status)
}

fn refuse(domain: &str, records: &mut [Record]) {
    for record in records
        .iter_mut()
        .filter(|record| record.purpose == Purpose::Dkim)
    {
        record.status = Status::Failed;
        record.problem = Some(format!(
            "The record is right, but another account has already verified {domain}. Prove that you own the domain with POST /domains/claim."
        ));
    }
}

pub async fn check(app: &App, domain: &Domain, requested: bool) -> Result<Option<Domain>> {
    let Examination { mut records, dmarc } = examine(app, domain).await;
    let was_verified = domain.status == "verified";
    let mut tx = app.db.begin().await?;
    db::advisory_lock(&mut tx, &format!("domain:{}", domain.name)).await?;
    let selector_status = |records: &[Record], selector| status_at(records, selector, &domain.name);
    let rotated =
        selector_status(&records, domain.next_dkim_selector.as_deref()) == Some(Status::Verified);
    let mut proof = if rotated {
        Status::Verified
    } else {
        selector_status(&records, Some(&domain.dkim_selector)).unwrap_or(Status::Failed)
    };
    if proof == Status::Verified
        && !was_verified
        && owned_elsewhere(&mut tx, &domain.name, domain.org_id).await?
    {
        refuse(&domain.name, &mut records);
        proof = Status::Failed;
    }
    let rotated = rotated && proof == Status::Verified;
    if rotated {
        let retired = records::dkim_host(&domain.dkim_selector, &domain.name);
        records.retain(|record| record.name != retired);
    }
    if was_verified {
        let before = domain.current_records(&app.config);
        for record in &mut records {
            if record.status == Status::TemporaryFailure
                && let Some(known) = before.iter().find(|known| known.same_as(record))
            {
                *record = known.clone();
            }
        }
    }
    let complete = records
        .iter()
        .all(|record| record.status == Status::Verified);
    let (status, attempts) = match (requested, domain.status.as_str()) {
        (true, "verified") => ("verified", 0),
        (true, _) => ("pending", 0),
        (false, status) => (status, domain.verification_attempts),
    };
    let mut decision = decide(status, attempts, proof, complete);
    if requested && was_verified && proof != Status::Verified {
        decision.attempts = domain.verification_attempts;
    }
    let evidence = (!(was_verified && dmarc.unavailable())).then_some(Json(&dmarc));
    db::enter_tenant(&mut tx, domain.tenant()).await?;
    let mut query = QueryBuilder::new("update domains set status = ");
    query
        .push_bind(decision.status)
        .push(", records = ")
        .push_bind(Json(&records))
        .push(", verification_attempts = ")
        .push_bind(decision.attempts)
        .push(", next_check_at = least(case when ")
        .push_bind(requested)
        .push(" then next_check_at end, now() + make_interval(secs => ")
        .push_bind(decision.delay as f64)
        .push(")), dmarc_evidence = coalesce(")
        .push_bind(evidence)
        .push("::jsonb, dmarc_evidence)");
    if proof != Status::TemporaryFailure {
        query.push(", checked_at = now()");
    }
    query.push(if decision.status == "verified" {
        ", verified_at = coalesce(verified_at, now())"
    } else {
        ", verified_at = null"
    });
    if rotated {
        query.push(
            ", dkim_selector = next_dkim_selector, dkim_public = next_dkim_public,
             dkim_private_cipher = next_dkim_private_cipher, next_dkim_selector = null,
             next_dkim_public = null, next_dkim_private_cipher = null",
        );
    }
    query
        .push(" where domains.id = ")
        .push_bind(domain.id)
        .push(" and records = ")
        .push_bind(&domain.records)
        .push(" and status = ")
        .push_bind(&domain.status)
        .push(" and verification_attempts = ")
        .push_bind(domain.verification_attempts)
        .push(" and dkim_selector = ")
        .push_bind(&domain.dkim_selector)
        .push(" and next_dkim_selector is not distinct from ")
        .push_bind(&domain.next_dkim_selector)
        .push(" returning ")
        .push(COLUMNS);
    let saved: Option<Domain> = query.build_query_as().fetch_optional(&mut *tx).await?;
    let Some(saved) = saved else {
        return Ok(None);
    };
    let shown = |domain: &Domain| {
        let records = domain.current_records(&app.config);
        let statuses: Vec<Status> = records.iter().map(|record| record.status).collect();
        (domain.public_status(&records).to_owned(), statuses)
    };
    if rotated || shown(domain) != shown(&saved) {
        let event = saved.event(&app.config);
        outbox::emit(&mut tx, domain.tenant(), "domain.updated", event).await?;
    }
    tx.commit().await?;
    Ok(Some(saved))
}

pub async fn check_due(app: App) -> anyhow::Result<u64> {
    let mut query = QueryBuilder::new(
        "with due as materialized (
            select id from domains where next_check_at <= now() and deleted_at is null and records <> '[]'
            order by next_check_at limit ",
    );
    query
        .push_bind(BATCH)
        .push(
            " for update skip locked)
             update domains set next_check_at = now() + interval '2 minutes'
             where id in (select id from due) returning ",
        )
        .push(COLUMNS);
    let due: Vec<Domain> = query.build_query_as().fetch_all(&app.db).await?;
    join_all(due.iter().map(|domain| async {
        if let Err(error) = check(&app, domain, false).await {
            tracing::error!(domain_id = %domain.id, ?error, "could not check a domain");
        }
    }))
    .await;
    Ok(due.len() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_verified_domain_survives_outages_and_short_mistakes() {
        for _ in 0..5 {
            let decision = decide("verified", 2, Status::TemporaryFailure, false);
            assert_eq!((decision.status, decision.attempts), ("verified", 2));
        }
        assert_eq!(
            decide("verified", 0, Status::Failed, false).status,
            "verified"
        );
        assert_eq!(
            decide("verified", 1, Status::Failed, false).status,
            "verified"
        );
        assert_eq!(
            decide("verified", 2, Status::Failed, false).status,
            "failed"
        );
    }

    #[test]
    fn a_new_domain_gets_at_least_three_days() {
        let (mut status, mut attempts, mut waited) = ("not_started", 0, 0);
        while status != "failed" {
            let decision = decide(status, attempts, Status::Failed, false);
            (status, attempts) = (decision.status, decision.attempts);
            if status != "failed" {
                waited += decision.delay;
            }
        }
        assert!(waited > 3 * DAY && waited < 4 * DAY, "{waited}");
        assert_eq!(
            decide("failed", attempts, Status::Failed, false).status,
            "failed"
        );
        assert_eq!(
            decide("failed", attempts, Status::Verified, true).status,
            "verified"
        );
    }
}

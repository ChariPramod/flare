use super::{
    admission::{Group, Plan},
    claim::{Claim, Settled},
    schedule::{Next, after_failure},
};
use crate::{
    events::{Change, EventKind, apply, has_feedback},
    feedback::bounce,
    policy::{evaluate_feedback, lock_policy},
    transports::{Report, is_stopped},
};
use anyhow::Result;
use chrono::Utc;
use flare_core::{App, counters::PROVIDER_ATTEMPTS, db::Tx};
use flare_mail::{
    bounce::classify,
    smtp::{Exchange, RecipientResult, Verdict},
};
use serde_json::{Value, json};
use sqlx::types::Json;
use std::time::Duration;
use tokio::time::sleep;

pub const AMBIGUOUS: &str = "It is unknown whether this email arrived: the connection ended before the server confirmed it. Check with the recipient before you send it again.";
const MAX_ERROR: usize = 500;
const SAVE_RETRIES: [u64; 6] = [0, 1, 2, 5, 10, 20];

pub struct Outcome {
    pub wait: Duration,
    status: &'static str,
    results: Vec<RecipientResult>,
    changes: Vec<Change>,
}

fn attempt_status(results: &[RecipientResult]) -> &'static str {
    let any = |verdict| results.iter().any(|result| result.verdict == verdict);
    if any(Verdict::Accepted) {
        "accepted"
    } else if any(Verdict::Ambiguous) {
        "ambiguous"
    } else if any(Verdict::Transient) {
        "transient_failure"
    } else {
        "permanent_failure"
    }
}

fn result_for(report: &Report, address: &str) -> RecipientResult {
    let mut found = report
        .recipients
        .iter()
        .filter(|result| result.address == address);
    match (found.next(), found.next()) {
        (Some(result), None) => result.clone(),
        _ => RecipientResult {
            address: address.to_owned(),
            verdict: Verdict::Ambiguous,
            code: None,
            enhanced_code: None,
            reply: "The transport gave no clear answer for this recipient.".into(),
        },
    }
}

fn bounced(result: &RecipientResult) -> Value {
    let diagnostic = match result.code {
        Some(code) => format!("smtp; {code} {}", result.reply),
        None => result.reply.clone(),
    };
    let found = classify(result.code, result.enhanced_code.as_deref(), &result.reply);
    bounce(found, &result.reply, Some(&diagnostic))
}

impl Outcome {
    pub fn of(claim: &Claim, plan: &Plan, group: &Group, report: &Report) -> Self {
        let results: Vec<RecipientResult> = group
            .to
            .iter()
            .map(|address| result_for(report, address))
            .collect();
        let mut outcome = Self {
            wait: Duration::ZERO,
            status: attempt_status(&results),
            results: Vec::new(),
            changes: Vec::new(),
        };
        for result in &results {
            outcome.judge(claim, plan, group, report, result);
        }
        outcome.results = results;
        outcome
    }

    fn judge(
        &mut self,
        claim: &Claim,
        plan: &Plan,
        group: &Group,
        report: &Report,
        result: &RecipientResult,
    ) {
        let direct = group.instance.sends_per_domain();
        let answered = result.code.is_some() || result.enhanced_code.is_some();
        let address = result.address.as_str();
        let mut add = |kind: EventKind, data| {
            self.changes.push(Change {
                recipient: Some(address.to_owned()),
                kind,
                source: "dispatch".into(),
                source_id: format!("{}/{address}/{}", group.attempt_id, kind.as_str()),
                occurred_at: Utc::now(),
                data,
                retrying: false,
            });
        };
        let failed = || json!({"failed": {"reason": result.reply}});
        match result.verdict {
            Verdict::Accepted => {
                add(
                    EventKind::Sent,
                    json!({"provider": group.instance.identity.kind}),
                );
                if direct {
                    let host = report.exchanges.last().and_then(|last| last.host.as_ref());
                    let data = json!({"delivery": {"host": host, "response": result.reply}});
                    add(EventKind::Delivered, data);
                }
            }
            Verdict::Ambiguous => add(
                EventKind::Failed,
                json!({"failed": {"reason": AMBIGUOUS}, "ambiguous": true}),
            ),
            Verdict::Permanent if direct => add(EventKind::Bounced, bounced(result)),
            Verdict::Permanent => add(EventKind::Failed, failed()),
            Verdict::Transient if is_stopped(result) => {}
            Verdict::Transient => {
                let attempts = group.attempts(address);
                let next = after_failure(attempts, group.last_transport, report.retry_after);
                match next {
                    Next::GiveUp if direct && answered => add(EventKind::Bounced, bounced(result)),
                    Next::GiveUp => add(EventKind::Failed, failed()),
                    Next::Retry(wait) => self.delay(claim, plan, result, wait),
                    Next::Failover => self.delay(claim, plan, result, Duration::ZERO),
                }
            }
        }
    }

    fn delay(&mut self, claim: &Claim, plan: &Plan, result: &RecipientResult, wait: Duration) {
        self.wait = self.wait.max(wait);
        self.changes.push(Change {
            recipient: Some(result.address.clone()),
            kind: EventKind::DeliveryDelayed,
            source: "dispatch".into(),
            source_id: format!("{}/{}/{}/delayed", claim.id, result.address, plan.redrives),
            occurred_at: Utc::now(),
            data: json!({"delay": {"message": result.reply}}),
            retrying: true,
        });
    }

    pub async fn record(
        self,
        app: &App,
        claim: &Claim,
        group: &Group,
        report: &Report,
        settle: Option<Duration>,
    ) -> Result<()> {
        PROVIDER_ATTEMPTS.add(&group.instance.identity.id, self.status);
        let mut result = Ok(Settled::Waiting);
        for pause in SAVE_RETRIES {
            sleep(Duration::from_secs(pause)).await;
            result = self.save(app, claim, group, report, settle).await;
            match &result {
                Ok(_) => break,
                Err(error) => {
                    tracing::error!(message_id = %claim.id, error = %format!("{error:#}"), "could not save a delivery outcome")
                }
            }
        }
        result?.clean_up(app, claim.id).await;
        if has_feedback(&self.changes)
            && let Err(error) = evaluate_feedback(app, claim.tenant.org_id).await
        {
            tracing::error!(org_id = %claim.tenant.org_id, error = %error.message, "could not evaluate feedback");
        }
        Ok(())
    }

    async fn save(
        &self,
        app: &App,
        claim: &Claim,
        group: &Group,
        report: &Report,
        settle: Option<Duration>,
    ) -> Result<Settled> {
        let mut tx = app.tenant(claim.tenant).await?;
        if has_feedback(&self.changes) {
            lock_policy(&mut tx, claim.tenant).await?;
        }
        apply(app, &mut tx, claim.tenant, claim.id, self.changes.clone()).await?;
        self.close_attempt(&mut tx, group, report).await?;
        if !report.exchanges.is_empty() {
            save_exchanges(&mut tx, claim, group, &report.exchanges).await?;
        }
        let settled = match settle {
            Some(wait) => claim.settle(&mut tx, wait).await?,
            None => Settled::Waiting,
        };
        tx.commit().await?;
        Ok(settled)
    }

    async fn close_attempt(&self, tx: &mut Tx, group: &Group, report: &Report) -> Result<()> {
        let error: Option<String> = self
            .results
            .iter()
            .find(|result| result.verdict != Verdict::Accepted)
            .map(|result| result.reply.chars().take(MAX_ERROR).collect());
        let mut diagnostics = report.diagnostics.clone();
        diagnostics["recipient_scoped"] = true.into();
        if self.results.iter().any(is_stopped) {
            diagnostics["stopped"] = true.into();
        }
        diagnostics["outcomes"] = serde_json::to_value(&self.results)?;
        sqlx::query(
            "update transport_attempts set status = $2, provider_ids = $3, diagnostics = $4, error = $5,
                finished_at = clock_timestamp()
             where id = $1 and status in ('started', 'ambiguous')",
        )
        .bind(group.attempt_id)
        .bind(self.status)
        .bind(Json(&report.ids))
        .bind(diagnostics)
        .bind(error)
        .execute(&mut **tx)
        .await?;
        Ok(())
    }
}

async fn save_exchanges(
    tx: &mut Tx,
    claim: &Claim,
    group: &Group,
    exchanges: &[Exchange],
) -> Result<()> {
    let rows: Vec<Value> = exchanges
        .iter()
        .enumerate()
        .map(|(position, exchange)| {
            let telling = exchange
                .recipients
                .iter()
                .find(|result| result.verdict != Verdict::Accepted)
                .or(exchange.recipients.first());
            json!({
                "position": position,
                "destination": exchange.destination,
                "host": exchange.host,
                "remote_ip": exchange.remote_ip,
                "tls_version": exchange.tls_version,
                "tls_cipher": exchange.tls_cipher,
                "reply_code": telling.and_then(|result| result.code),
                "enhanced_code": telling.and_then(|result| result.enhanced_code.as_deref()),
                "reply": telling.map(|result| result.reply.as_str()),
                "outcome": attempt_status(&exchange.recipients),
                "steps": exchange.steps,
                "duration_ms": exchange.duration_ms,
            })
        })
        .collect();
    sqlx::query(
        "insert into smtp_exchanges(org_id, environment_id, message_id, attempt_id, destination, host,
            remote_ip, tls_version, tls_cipher, reply_code, enhanced_code, reply, outcome, steps, duration_ms, created_at)
         select $1, $2, $3, $4, e.destination, e.host, e.remote_ip, e.tls_version, e.tls_cipher, e.reply_code,
            e.enhanced_code, e.reply, e.outcome, e.steps, least(e.duration_ms, 2147483647)::integer,
            clock_timestamp() + e.position * interval '1 microsecond'
         from jsonb_to_recordset($5) as e(position integer, destination text, host text, remote_ip text,
            tls_version text, tls_cipher text, reply_code integer, enhanced_code text, reply text, outcome text,
            steps jsonb, duration_ms bigint)",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.tenant.environment_id)
    .bind(claim.id)
    .bind(group.attempt_id)
    .bind(Json(rows))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn fail(
    app: &App,
    tx: &mut Tx,
    claim: &Claim,
    redrives: i32,
    addresses: &[String],
    reason: &str,
    ambiguous: bool,
) -> Result<()> {
    let mut data = json!({"failed": {"reason": reason}});
    if ambiguous {
        data["ambiguous"] = true.into();
    }
    let changes = addresses
        .iter()
        .map(|address| Change {
            recipient: Some(address.clone()),
            kind: EventKind::Failed,
            source: "dispatch".into(),
            source_id: format!("{}/{address}/{redrives}/failed", claim.id),
            occurred_at: Utc::now(),
            data: data.clone(),
            retrying: false,
        })
        .collect();
    apply(app, tx, claim.tenant, claim.id, changes).await?;
    Ok(())
}

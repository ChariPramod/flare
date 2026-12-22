use crate::{
    alerts::{Create, Metric, Rule, find},
    events::iso,
};
use anyhow::anyhow;
use axum::{Json, Router, extract::State, routing::post};
use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, App, Body, Id, Principal, Result, Tenant, db::Tx};
use serde_json::{Value, json};

const DAYS: i64 = 7;
const MINUTES: usize = DAYS as usize * 24 * 60;
const DAY: usize = 24 * 60;
const RECOVERY: usize = 10;
const MAX_ALERTS: usize = 100;
const STEPS: usize = 512;
const STEP: f64 = 1.05;

pub fn router() -> Router<App> {
    Router::new()
        .route("/alerts/rules/test", post(test_new))
        .route("/alerts/rules/{id}/test", post(test_saved))
}

type Count = (i32, i32, i64);

struct Past {
    counts: Vec<Count>,
    window: Option<usize>,
    lead: usize,
    limit: i64,
}

struct Episode {
    start: usize,
    end: Option<usize>,
    first: f64,
    highest: f64,
}

struct Verdict {
    episodes: Vec<Episode>,
    highest: Option<(usize, f64)>,
}

fn sql(metric: Metric) -> &'static str {
    match metric {
        Metric::BounceRate => {
            "select floor(extract(epoch from at - $1) / 60)::int, (type = 'sent')::int, count(*)
             from (select e.type, min(e.created_at) as at from delivery_events e
                join messages m on m.id = e.message_id and not m.sandbox
                where e.type in ('bounced', 'sent') and e.created_at >= $1 and e.created_at < $2
                group by e.message_id, e.recipient, e.type) s group by 1, 2"
        }
        Metric::ComplaintRate => {
            "select floor(extract(epoch from at - $1) / 60)::int, (type = 'delivered')::int, count(*)
             from (select e.type, min(e.created_at) as at from delivery_events e
                join messages m on m.id = e.message_id and not m.sandbox
                where e.type in ('complained', 'delivered') and e.created_at >= $1 and e.created_at < $2
                group by e.message_id, e.recipient, e.type) s group by 1, 2"
        }
        Metric::DeliveryLatency => {
            "select floor(extract(epoch from e.created_at - $1) / 60)::int,
                least(floor(ln(1 + greatest(extract(epoch from r.sent_at - greatest(m.created_at, m.scheduled_at)), 0)::float8)
                    / ln(1.05::float8)), 511)::int, count(*)
             from delivery_events e join messages m on m.id = e.message_id and not m.sandbox
             join message_recipients r on r.org_id = m.org_id and r.environment_id = m.environment_id
                and r.message_id = m.id and r.address = e.recipient
             where e.type = 'sent' and r.sent_at is not null and e.created_at >= $1 and e.created_at < $2
             group by 1, 2"
        }
        Metric::QueueDepth => {
            "with waiting as (select greatest(created_at, scheduled_at) as ready,
                    coalesce(delivery_started_at, delivery_finished_at) as gone
                from messages where not sandbox and status <> 'held'
                    and created_at >= $1 - interval '31 days' and created_at < $2
                    and greatest(created_at, scheduled_at) < $2
                    and coalesce(delivery_started_at, delivery_finished_at, 'infinity') >= $1)
             select floor(extract(epoch from greatest(at, $1) - $1) / 60)::int, 0, sum(change)::int8
             from (select ready as at, 1 as change from waiting
                union all select gone, -1 from waiting where gone < $2) s
             group by 1"
        }
        Metric::WebhookFailures => {
            "select floor(extract(epoch from started_at - $1) / 60)::int, 0, count(*)
             from webhook_attempts where error is not null and started_at >= $1 and started_at < $2
             group by 1"
        }
        Metric::QuotaUsage => {
            "select floor(extract(epoch from consumed_at - $1) / 60)::int, 0, count(*)
             from sending_quota where org_id = $3 and state = 'consumed' and consumed_at >= $1 and consumed_at < $2
             group by 1"
        }
    }
}

impl Past {
    async fn load(
        tx: &mut Tx,
        tenant: Tenant,
        rule: &Rule,
        metric: Metric,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
    ) -> Result<Self> {
        let window = match metric {
            Metric::QueueDepth => None,
            Metric::QuotaUsage => Some(DAY),
            _ => Some(rule.window_minutes.unsigned_abs() as usize),
        };
        let lead = window.unwrap_or(0);
        let origin = start - Duration::minutes(lead as i64);
        let mut query = sqlx::query_as(sql(metric)).bind(origin).bind(end);
        if metric == Metric::QuotaUsage {
            query = query.bind(tenant.org_id);
        }
        let counts = query.fetch_all(&mut **tx).await?;
        let limit: i32 = sqlx::query_scalar("select daily_limit from sending_policies")
            .fetch_one(&mut **tx)
            .await?;
        Ok(Self {
            counts,
            window,
            lead,
            limit: i64::from(limit.max(1)),
        })
    }

    fn value(&self, rule: &Rule, metric: Metric, sums: &[i64]) -> Option<f64> {
        let value = match metric {
            Metric::BounceRate | Metric::ComplaintRate => {
                let enough = sums[1] > 0 && sums[1] >= i64::from(rule.minimum_sent);
                enough.then(|| sums[0] as f64 / sums[1] as f64 * 100.0)
            }
            Metric::DeliveryLatency => slowest(sums),
            Metric::QueueDepth | Metric::WebhookFailures => Some(sums[0] as f64),
            Metric::QuotaUsage => Some(sums[0] as f64 / self.limit as f64 * 100.0),
        };
        value.map(|value| (value * 100.0).round() / 100.0)
    }

    fn judge(&self, rule: &Rule, metric: Metric) -> Verdict {
        let total = self.lead + MINUTES;
        let mut minutes: Vec<Vec<(usize, i64)>> = vec![Vec::new(); total];
        for (minute, slot, count) in &self.counts {
            let minute = (minute.max(&0).unsigned_abs() as usize).min(total - 1);
            minutes[minute].push((slot.unsigned_abs() as usize, *count));
        }
        let mut sums = vec![0; STEPS];
        let mut verdict = Verdict {
            episodes: Vec::new(),
            highest: None,
        };
        let mut calm = 0;
        for now in 0..total {
            for (slot, count) in &minutes[now] {
                sums[*slot] += count;
            }
            if let Some(old) = self.window.and_then(|window| now.checked_sub(window)) {
                for (slot, count) in &minutes[old] {
                    sums[*slot] -= count;
                }
            }
            let Some(at) = now.checked_sub(self.lead) else {
                continue;
            };
            let value = self.value(rule, metric, &sums);
            if let Some(value) = value
                && verdict.highest.is_none_or(|(_, highest)| value > highest)
            {
                verdict.highest = Some((at, value));
            }
            let breach = value.filter(|value| *value >= rule.threshold);
            let open = verdict
                .episodes
                .last_mut()
                .filter(|episode| episode.end.is_none());
            match (open, breach) {
                (Some(episode), Some(value)) => {
                    calm = 0;
                    episode.highest = episode.highest.max(value);
                }
                (Some(episode), None) => {
                    if calm == RECOVERY {
                        episode.end = Some(at);
                    }
                    calm += 1;
                }
                (None, Some(value)) => {
                    calm = 0;
                    verdict.episodes.push(Episode {
                        start: at,
                        end: None,
                        first: value,
                        highest: value,
                    });
                }
                (None, None) => {}
            }
        }
        verdict
    }
}

fn slowest(sums: &[i64]) -> Option<f64> {
    let total: i64 = sums.iter().sum();
    if total == 0 {
        return None;
    }
    let rank = (total as f64 * 0.95).ceil() as i64;
    let mut seen = 0;
    let step = sums.iter().position(|count| {
        seen += count;
        seen >= rank
    })?;
    Some(STEP.powf(step as f64 + 0.5) - 1.0)
}

fn note(metric: Metric, limit: i64) -> Option<String> {
    match metric {
        Metric::DeliveryLatency => {
            Some("The latency in this test is precise to about 3 percent.".into())
        }
        Metric::QueueDepth => {
            Some("Emails that waited for another attempt are not part of this test.".into())
        }
        Metric::QuotaUsage => Some(format!(
            "The test uses your current daily limit of {limit} recipients."
        )),
        _ => None,
    }
}

async fn run(tenant: Tenant, rule: &Rule, tx: &mut Tx) -> Result<Json<Value>> {
    let metric = Metric::parse(&rule.metric)
        .ok_or_else(|| ApiError::internal(anyhow!("an alert rule has an unknown metric")))?;
    let end = Utc::now();
    let start = end - Duration::days(DAYS);
    let past = Past::load(tx, tenant, rule, metric, start, end).await?;
    let verdict = past.judge(rule, metric);
    let time = |minute: usize| iso(start + Duration::minutes(minute as i64 + 1));
    let alerts: Vec<Value> = verdict
        .episodes
        .iter()
        .rev()
        .take(MAX_ALERTS)
        .map(|episode| {
            json!({
                "triggered_at": time(episode.start),
                "resolved_at": episode.end.map(time),
                "highest_value": episode.highest,
                "message": metric.breach(episode.first, rule.threshold),
            })
        })
        .collect();
    Ok(Json(json!({
        "object": "alert_rule_test",
        "metric": rule.metric,
        "unit": metric.unit(),
        "threshold": rule.threshold,
        "window_minutes": rule.window_minutes,
        "minimum_sent": rule.minimum_sent,
        "start_date": iso(start),
        "end_date": iso(end),
        "alert_count": verdict.episodes.len(),
        "alerts": alerts,
        "highest_value": verdict.highest.map(|(_, value)| value),
        "highest_at": verdict.highest.map(|(at, _)| time(at)),
        "note": note(metric, past.limit),
    })))
}

async fn test_new(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<Json<Value>> {
    let rule = input.rule()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let answer = run(principal.tenant, &rule, &mut tx).await?;
    tx.commit().await?;
    Ok(answer)
}

async fn test_saved(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = find(&mut tx, id).await?;
    let answer = run(principal.tenant, &rule, &mut tx).await?;
    tx.commit().await?;
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn rule(metric: Metric, threshold: f64, window_minutes: i32) -> Rule {
        Rule {
            id: Uuid::nil(),
            name: "Test".into(),
            metric: metric.as_str().into(),
            threshold,
            window_minutes,
            minimum_sent: 2,
            emails: Vec::new(),
            enabled: true,
            last_value: None,
            evaluated_at: None,
            created_at: Utc::now(),
            recovering_since: None,
        }
    }

    fn past(counts: Vec<Count>, window: Option<usize>) -> Past {
        Past {
            counts,
            window,
            lead: window.unwrap_or(0),
            limit: 100,
        }
    }

    #[test]
    fn an_alert_opens_once_and_resolves_ten_minutes_after_the_window_is_calm() {
        let rule = rule(Metric::WebhookFailures, 3.0, 5);
        let past = past(vec![(105, 0, 2), (107, 0, 1), (300, 0, 9)], Some(5));
        let verdict = past.judge(&rule, Metric::WebhookFailures);
        assert_eq!(verdict.episodes.len(), 2);
        let first = &verdict.episodes[0];
        assert_eq!((first.start, first.end), (102, Some(115)));
        assert_eq!((first.first, first.highest), (3.0, 3.0));
        assert_eq!(verdict.highest, Some((295, 9.0)));
    }

    #[test]
    fn a_rate_needs_enough_emails() {
        let rule = rule(Metric::BounceRate, 10.0, 60);
        let alone = past(vec![(100, 1, 1), (100, 0, 1)], Some(60));
        assert!(alone.judge(&rule, Metric::BounceRate).episodes.is_empty());
        let enough = past(vec![(100, 1, 4), (110, 0, 1)], Some(60));
        let verdict = enough.judge(&rule, Metric::BounceRate);
        assert_eq!(verdict.episodes[0].first, 25.0);
        assert_eq!(verdict.episodes[0].start, 50);
    }

    #[test]
    fn a_queue_stays_until_the_emails_leave() {
        let rule = rule(Metric::QueueDepth, 5.0, 60);
        let waiting = past(vec![(0, 0, 5), (50, 0, -1)], None);
        let verdict = waiting.judge(&rule, Metric::QueueDepth);
        assert_eq!(
            (verdict.episodes[0].start, verdict.episodes[0].end),
            (0, Some(60))
        );
        let stuck = past(vec![(9000, 0, 6)], None);
        assert_eq!(stuck.judge(&rule, Metric::QueueDepth).episodes[0].end, None);
    }

    #[test]
    fn latency_is_close_to_the_real_value() {
        let mut sums = vec![0; STEPS];
        for seconds in 1..=100 {
            sums[(f64::from(seconds + 1).ln() / STEP.ln()) as usize] += 1;
        }
        let value = slowest(&sums).unwrap();
        assert!((value - 95.0).abs() < 4.0, "{value}");
        assert_eq!(slowest(&[0; STEPS]), None);
    }
}

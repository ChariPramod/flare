use crate::metrics::percent;
use axum::{Json, Router, extract::State, routing::get};
use flare_core::{ApiError, App, Params, Principal, Result};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

const MIN_SENT: i64 = 100;
const COMPLAINTS: (f64, f64) = (0.1, 0.3);
const BOUNCES: (f64, f64) = (2.0, 5.0);

pub fn router() -> Router<App> {
    Router::new().route("/health/deliverability", get(health))
}

#[derive(Deserialize)]
struct Window {
    days: Option<i32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Healthy,
    Watch,
    Act,
}

#[derive(sqlx::FromRow)]
struct Counts {
    domain_id: Uuid,
    provider: Option<String>,
    sent: i64,
    delivered: i64,
    bounced: i64,
    complained: i64,
}

struct Verdict {
    status: Status,
    summary: String,
    next_steps: Vec<&'static str>,
}

fn level(rate: f64, (watch, act): (f64, f64)) -> Status {
    match rate {
        rate if rate >= act => Status::Act,
        rate if rate >= watch => Status::Watch,
        _ => Status::Healthy,
    }
}

fn judge(counts: &Counts) -> Verdict {
    let bounce_rate = percent(counts.bounced, counts.sent);
    let complaint_rate = percent(counts.complained, counts.delivered);
    let (bounces, complaints) = (
        level(bounce_rate, BOUNCES),
        level(complaint_rate, COMPLAINTS),
    );
    let worst = bounces.max(complaints);
    let few = counts.sent < MIN_SENT;
    let status = if few { worst.min(Status::Watch) } else { worst };
    let mut summary = match worst {
        _ if counts.sent == 0 => "Nothing was sent in this period.".to_owned(),
        Status::Healthy => format!(
            "{bounce_rate}% of emails bounced and {complaint_rate}% were marked as spam. Both are within what Gmail and Yahoo accept."
        ),
        _ => {
            let mut problems = Vec::new();
            if complaints > Status::Healthy {
                problems.push(format!(
                    "{complaint_rate}% of delivered emails were marked as spam (keep it under 0.1%, never reach 0.3%)"
                ));
            }
            if bounces > Status::Healthy {
                problems.push(format!(
                    "{bounce_rate}% of emails bounced (keep it under 2%, never reach 5%)"
                ));
            }
            format!("{}.", problems.join(" and "))
        }
    };
    if few && worst > Status::Healthy {
        summary.push_str(" Few emails were sent, so this may change quickly.");
    }
    let mut next_steps = Vec::new();
    match complaints {
        Status::Act => next_steps.extend([
            "Pause marketing emails from this domain until the rate is under 0.1%.",
            "Send only to people who asked for your emails and opened one in the last 90 days.",
            "Put a visible unsubscribe link in every marketing email.",
        ]),
        Status::Watch => next_steps.push(
            "Stop emailing people who have not opened anything in the last 90 days, and make unsubscribing easy.",
        ),
        Status::Healthy => {}
    }
    match bounces {
        Status::Act => next_steps.extend([
            "Stop sending to imported or old lists until you have removed invalid addresses.",
            "Open GET /metrics/bounces to see why addresses bounce.",
        ]),
        Status::Watch => next_steps.push(
            "Check new addresses when people sign up, and open GET /metrics/bounces to see why addresses bounce.",
        ),
        Status::Healthy => {}
    }
    Verdict {
        status,
        summary,
        next_steps,
    }
}

fn report(counts: &Counts, verdict: &Verdict) -> Value {
    json!({
        "status": verdict.status,
        "summary": verdict.summary,
        "next_steps": verdict.next_steps,
        "sent": counts.sent,
        "delivered": counts.delivered,
        "bounce_rate": percent(counts.bounced, counts.sent),
        "complaint_rate": percent(counts.complained, counts.delivered),
    })
}

async fn health(
    State(app): State<App>,
    principal: Principal,
    Params(window): Params<Window>,
) -> Result<Json<Value>> {
    let days = window.days.unwrap_or(7);
    if !(1..=90).contains(&days) {
        return Err(ApiError::validation("The `days` must be between 1 and 90."));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let domains: Vec<(Uuid, String, String)> =
        sqlx::query_as("select id, name, status from domains order by name")
            .fetch_all(&mut *tx)
            .await?;
    let counts: Vec<Counts> = sqlx::query_as(
        "select domain_id, provider, count(sent_at) as sent, count(delivered_at) as delivered,
            count(bounced_at) as bounced, count(complained_at) as complained
         from (select m.domain_id, mail_provider(r.address) as provider, r.*
            from messages m join message_recipients r on r.org_id = m.org_id
                and r.environment_id = m.environment_id and r.message_id = m.id
            where not m.sandbox and m.created_at > now() - make_interval(days => $1)) s
         group by grouping sets ((domain_id), (domain_id, provider)) order by sent desc, provider",
    )
    .bind(days)
    .fetch_all(&mut *tx)
    .await?;
    let (state, reason): (String, Option<String>) =
        sqlx::query_as("select state, suspension_reason from sending_policies")
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    let mut worst = Status::Healthy;
    let mut reports = Vec::with_capacity(domains.len());
    for (id, name, verification) in domains {
        let nothing = Counts {
            domain_id: id,
            provider: None,
            sent: 0,
            delivered: 0,
            bounced: 0,
            complained: 0,
        };
        let of_domain = || counts.iter().filter(|counts| counts.domain_id == id);
        let total = of_domain()
            .find(|counts| counts.provider.is_none())
            .unwrap_or(&nothing);
        let mut verdict = judge(total);
        let mut providers = Vec::new();
        for counts in of_domain().filter(|counts| counts.provider.is_some()) {
            let part = judge(counts);
            if part.status > verdict.status {
                verdict.status = part.status;
                verdict.next_steps.clone_from(&part.next_steps);
                verdict.summary = format!(
                    "{} Look at {}: {}",
                    verdict.summary,
                    counts.provider.as_deref().unwrap_or_default(),
                    part.summary
                );
            }
            let mut body = report(counts, &part);
            body["provider"] = json!(counts.provider);
            providers.push(body);
        }
        if verification != "verified" {
            verdict.status = Status::Act;
            verdict.summary = "The domain is not verified, so it cannot send yet.".into();
            verdict.next_steps.insert(
                0,
                "Add the DNS records shown by GET /domains/{id}, then verify the domain.",
            );
        }
        worst = worst.max(verdict.status);
        let mut body = report(total, &verdict);
        body["domain_id"] = json!(id);
        body["domain_name"] = name.into();
        body["providers"] = providers.into();
        reports.push(body);
    }
    if !matches!(state.as_str(), "approved") {
        worst = Status::Act;
    }
    let summary = match (state.as_str(), worst) {
        ("suspended", _) => {
            "Sending is suspended for your account. Fix the cause, then ask for a review."
        }
        ("approved", Status::Healthy) => "Your emails are in good shape. Nothing to do.",
        ("approved", Status::Watch) => "Something needs watching. Read the domains marked `watch`.",
        ("approved", Status::Act) => {
            "Something needs your attention now. Start with the domains marked `act`."
        }
        _ => "Your account is waiting for approval before it can send to everyone.",
    };
    Ok(Json(json!({
        "object": "deliverability_health",
        "status": worst,
        "summary": summary,
        "window_days": days,
        "account": {"sending_state": state, "reason": reason},
        "thresholds": {
            "complaint_rate": {"watch": COMPLAINTS.0, "act": COMPLAINTS.1},
            "bounce_rate": {"watch": BOUNCES.0, "act": BOUNCES.1},
        },
        "domains": reports,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thresholds_follow_gmail_and_yahoo() {
        let verdict = |sent, bounced, complained| {
            judge(&Counts {
                domain_id: Uuid::nil(),
                provider: None,
                sent,
                delivered: sent - bounced,
                bounced,
                complained,
            })
        };
        assert_eq!(verdict(10_000, 100, 5).status, Status::Healthy);
        assert_eq!(verdict(10_000, 200, 0).status, Status::Watch);
        assert_eq!(verdict(10_000, 0, 10).status, Status::Watch);
        assert_eq!(verdict(10_000, 500, 0).status, Status::Act);
        assert_eq!(verdict(10_000, 0, 30).status, Status::Act);
        assert_eq!(verdict(20, 5, 1).status, Status::Watch);
        assert!(verdict(0, 0, 0).summary.starts_with("Nothing"));
    }
}

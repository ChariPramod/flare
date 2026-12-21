use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{App, Principal, Result};
use flare_delivery::policy::recipients_used;
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new().route("/usage", get(usage))
}

#[derive(sqlx::FromRow)]
struct Counts {
    daily_limit: i64,
    per_minute_limit: i32,
    state: String,
    sent_month: i64,
    received_day: i64,
    received_month: i64,
    frees_at: Option<DateTime<Utc>>,
    next_day: DateTime<Utc>,
    next_month: DateTime<Utc>,
    days: i64,
    contacts: i64,
    segments: i64,
    broadcasts: i64,
    automation_runs: i64,
    domains: i64,
    rate_limit: Option<i32>,
}

async fn usage(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let used = recipients_used(&mut tx, principal.tenant).await?;
    let counts: Counts = sqlx::query_as(
        "with clock as (select date_trunc('day', now(), 'UTC') as day, date_trunc('month', now(), 'UTC') as month)
         select p.daily_limit::bigint as daily_limit, p.per_minute_limit, p.state,
            (select count(*) from sending_quota q where q.org_id = $1 and q.state = 'consumed'
                and q.consumed_at >= clock.month) as sent_month,
            (select count(*) from inbound_messages i where i.created_at >= clock.day) as received_day,
            (select count(*) from inbound_messages i where i.created_at >= clock.month) as received_month,
            (select min(u.minute) + interval '24 hours' from sending_usage u
                where u.minute > now() - interval '24 hours' and u.minute < 'infinity' and u.recipients > 0) as frees_at,
            clock.day + interval '1 day' as next_day, clock.month + interval '1 month' as next_month,
            extract(day from clock.month + interval '1 month' - clock.month)::bigint as days,
            (select count(*) from contacts c where c.deleted_at is null) as contacts,
            (select count(*) from audience_segments) as segments,
            (select count(*) from broadcasts b where b.started_at is not null) as broadcasts,
            (select count(*) from automation_runs a where a.created_at >= clock.month) as automation_runs,
            (select count(*) from domains) as domains,
            (select k.rate_limit from api_keys k where k.id = $2) as rate_limit
         from sending_policies p cross join clock where p.org_id = $1",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.key_id())
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let rate_limit = counts
        .rate_limit
        .map_or(i64::from(app.config.rate_limit), i64::from);
    Ok(Json(json!({
        "object": "usage",
        "emails": {
            "daily": {
                "used": used + counts.received_day,
                "limit": counts.daily_limit,
                "sent": used,
                "received": counts.received_day,
                "resets_at": counts.frees_at.unwrap_or(counts.next_day),
                "remaining": (counts.daily_limit - used).max(0),
                "window": "rolling_24_hours",
            },
            "monthly": {
                "used": counts.sent_month + counts.received_month,
                "limit": counts.daily_limit * counts.days,
                "sent": counts.sent_month,
                "received": counts.received_month,
                "resets_at": counts.next_month,
            },
            "per_minute_limit": counts.per_minute_limit,
            "sending_state": counts.state,
        },
        "contacts": {"used": counts.contacts, "limit": null},
        "segments": {"used": counts.segments, "limit": null},
        "broadcasts": {"used": counts.broadcasts, "limit": null},
        "ai_credits": {"used": 0, "limit": null, "next_increase_at": null},
        "automation_runs": {"used": counts.automation_runs, "limit": null, "resets_at": counts.next_month},
        "domains": {"used": counts.domains, "limit": null},
        "rate_limit": {"limit": rate_limit, "duration": "1000ms"},
    })))
}

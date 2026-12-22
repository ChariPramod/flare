use crate::{events::iso, insights::meaning, metrics::percent};
use axum::{Json, Router, extract::State, routing::get};
use chrono::{Duration, Utc};
use flare_core::{App, Principal, Result};
use serde_json::{Value, json};

const HOURS: i64 = 24;
const MAX_DESTINATIONS: i64 = 100;

pub fn router() -> Router<App> {
    Router::new().route("/metrics/destinations", get(destinations))
}

#[derive(sqlx::FromRow)]
struct Destination {
    provider: String,
    recipients: i64,
    sent: i64,
    delivered: i64,
    deferred: i64,
    bounced: i64,
    waiting: i64,
    code: Option<String>,
    message: Option<String>,
    reasons: Option<i64>,
}

impl Destination {
    fn describe(&self) -> Value {
        let reason = self.reasons.map(|count| {
            json!({
                "code": self.code,
                "meaning": meaning(self.code.as_deref()),
                "message": self.message,
                "count": count,
            })
        });
        json!({
            "provider": self.provider,
            "recipients": self.recipients,
            "sent": self.sent,
            "delivered": self.delivered,
            "deferred": self.deferred,
            "waiting": self.waiting,
            "bounced": self.bounced,
            "deferral_rate": percent(self.deferred, self.recipients),
            "usual_reason": reason,
        })
    }
}

async fn destinations(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let end = Utc::now();
    let start = end - Duration::hours(HOURS);
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Destination> = sqlx::query_as(
        "with recent as materialized (
            select e.message_id, e.recipient, e.type, mail_provider(e.recipient) as provider, left(d.text, 500) as text,
                coalesce(e.data->>'enhanced_status', substring(d.text from '\\m([245]\\.[0-9]{1,3}\\.[0-9]{1,3})\\M')) as code
            from delivery_events e join messages m on m.id = e.message_id and not m.sandbox
            cross join lateral (select coalesce(e.data->'delay'->>'message', e.data->'bounce'->>'message',
                e.data->>'diagnostic', e.data->>'error') as text) d
            where e.type in ('sent', 'delivered', 'delivery_delayed', 'bounced') and e.recipient is not null
                and e.created_at >= $1 and e.created_at < $2),
         people as (select provider, message_id, recipient, bool_or(type = 'sent') as sent,
                bool_or(type = 'delivered') as delivered, bool_or(type = 'delivery_delayed') as deferred,
                bool_or(type = 'bounced') as bounced
            from recent group by provider, message_id, recipient),
         counts as (select p.provider, count(*) as recipients, count(*) filter (where p.sent) as sent,
                count(*) filter (where p.delivered) as delivered, count(*) filter (where p.deferred) as deferred,
                count(*) filter (where p.bounced) as bounced,
                count(*) filter (where p.deferred and r.status in ('queued', 'delivery_delayed')) as waiting
            from people p left join message_recipients r on r.message_id = p.message_id and r.address = p.recipient
            group by p.provider),
         reasons as (select distinct on (provider) provider, code, min(text) as message, count(*) as reasons
            from recent where type in ('delivery_delayed', 'bounced')
            group by provider, code, case when code is null then left(text, 80) end
            order by provider, count(*) desc, code)
         select c.provider, c.recipients, c.sent, c.delivered, c.deferred, c.bounced, c.waiting,
            r.code, r.message, r.reasons
         from counts c left join reasons r on r.provider = c.provider
         order by c.recipients desc, c.provider limit $3",
    )
    .bind(start)
    .bind(end)
    .bind(MAX_DESTINATIONS)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "metrics_destinations",
        "start_date": iso(start),
        "end_date": iso(end),
        "data": rows.iter().map(Destination::describe).collect::<Vec<_>>(),
    })))
}

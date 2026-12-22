use super::{logs::instant, refused};
use crate::events::iso;
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Duration, NaiveDateTime, Utc};
use flare_core::{App, Principal, Result, v1::Params};
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Value, json};
use uuid::Uuid;

const DEFAULT_DAYS: i64 = 7;
const MAX_DAYS: i64 = 366;
const HIGH_BOUNCE: f64 = 0.04;
const HIGH_COMPLAINT: f64 = 0.0008;
const BASIS: &str = "UTC message creation cohorts. Delivery/bounce/complaint rates use accepted recipients; opens/clicks use accepted messages and exclude known machine events. Untracked messages remain in the denominator.";
const SERIES: &str = "with recipients as (
    select m.id, date_trunc('day', m.created_at at time zone 'UTC') as day, r.status,
        (r.status in ('sent', 'delivered', 'delivery_delayed', 'bounced', 'complained')
            or exists(select 1 from event_outbox o where o.org_id = m.org_id
                and o.environment_id = m.environment_id and o.data->>'email_id' = m.id::text
                and o.type = 'email.sent'
                and (o.data->>'recipient' = r.address or o.data->>'recipient' is null))) as accepted,
        e.delivered, e.bounced, e.complained, e.opened, e.clicked
    from messages m
    join message_recipients r on r.message_id = m.id and r.org_id = m.org_id
        and r.environment_id = m.environment_id
    cross join lateral (
        select coalesce(bool_or(type = 'delivered' and own), false) as delivered,
            coalesce(bool_or(type = 'bounced' and own), false) as bounced,
            coalesce(bool_or(type = 'complained' and own), false) as complained,
            coalesce(bool_or(type = 'opened' and human), false) as opened,
            coalesce(bool_or(type = 'clicked' and human), false) as clicked
        from (select d.type, d.recipient = r.address or d.recipient is null as own,
                coalesce(d.data->>'machine', 'false') <> 'true' as human
            from delivery_events d where d.org_id = m.org_id and d.environment_id = m.environment_id
                and d.message_id = m.id) d) e
    where m.created_at >= $1 and m.created_at < $2 and coalesce($3, 'email') = 'email'
        and ($4::uuid is null or m.domain_id = $4)
        and ($5::text is null or exists(
            select 1 from jsonb_array_elements(coalesce(m.request->'tags', '[]')) tag
            where tag->>'name' = $5 and ($6::text is null or tag->>'value' = $6)))
        and ($7::text is null or coalesce(m.request->'tags', '[]')
            @> jsonb_build_array(jsonb_build_object('name', 'workflow', 'value', $7)))
    )
    select day, count(distinct id) as messages,
        count(distinct id) filter (where accepted) as sent,
        count(distinct id) filter (where delivered) as delivered,
        count(*) filter (where accepted) as sent_recipients,
        count(*) filter (where delivered) as delivered_recipients,
        count(*) filter (where bounced) as bounced,
        count(*) filter (where complained) as complained,
        count(distinct id) filter (where opened) as opened,
        count(distinct id) filter (where clicked) as clicked,
        count(*) filter (where status = 'failed') as failed,
        count(*) filter (where status = 'suppressed') as suppressed
    from recipients group by day order by day";

pub fn router() -> Router<App> {
    Router::new().route("/v1/metrics", get(metrics))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Channel {
    Email,
    InApp,
    Sms,
    Push,
    Chat,
}

impl Channel {
    fn as_str(self) -> &'static str {
        match self {
            Self::Email => "email",
            Self::InApp => "in_app",
            Self::Sms => "sms",
            Self::Push => "push",
            Self::Chat => "chat",
        }
    }
}

#[derive(Deserialize)]
struct Filter {
    from: Option<String>,
    to: Option<String>,
    domain_id: Option<Uuid>,
    tag_name: Option<String>,
    tag_value: Option<String>,
    workflow: Option<String>,
    channel: Option<Channel>,
}

#[derive(Default, Serialize, sqlx::FromRow)]
struct Counts {
    messages: i64,
    sent: i64,
    delivered: i64,
    sent_recipients: i64,
    delivered_recipients: i64,
    bounced: i64,
    complained: i64,
    opened: i64,
    clicked: i64,
    failed: i64,
    suppressed: i64,
}

impl Counts {
    fn add(&mut self, other: &Self) {
        self.messages += other.messages;
        self.sent += other.sent;
        self.delivered += other.delivered;
        self.sent_recipients += other.sent_recipients;
        self.delivered_recipients += other.delivered_recipients;
        self.bounced += other.bounced;
        self.complained += other.complained;
        self.opened += other.opened;
        self.clicked += other.clicked;
        self.failed += other.failed;
        self.suppressed += other.suppressed;
    }
}

fn midnight<S: Serializer>(day: &NaiveDateTime, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&iso(day.and_utc()))
}

#[derive(Serialize, sqlx::FromRow)]
struct Day {
    #[serde(serialize_with = "midnight")]
    day: NaiveDateTime,
    #[serde(flatten)]
    #[sqlx(flatten)]
    counts: Counts,
}

#[derive(Serialize, sqlx::FromRow)]
struct WorkflowCount {
    workflow_id: String,
    status: String,
    count: i64,
}

#[derive(Serialize, sqlx::FromRow)]
struct EngineCount {
    #[serde(rename = "type")]
    #[sqlx(rename = "type")]
    kind: String,
    channel: Option<String>,
    count: i64,
}

fn rate(part: i64, whole: i64) -> Option<f64> {
    (whole > 0).then(|| part as f64 / whole as f64)
}

fn limited(field: &str, value: Option<&String>, limit: usize) -> Result<()> {
    if value.is_some_and(|value| value.chars().count() > limit) {
        return Err(refused(format!(
            "The `{field}` can have at most {limit} characters."
        )));
    }
    Ok(())
}

fn range(filter: &Filter) -> Result<(DateTime<Utc>, DateTime<Utc>)> {
    let now = Utc::now();
    let from = instant("from", filter.from.as_deref())?
        .unwrap_or_else(|| now - Duration::days(DEFAULT_DAYS));
    let to = instant("to", filter.to.as_deref())?.unwrap_or(now);
    if to <= from || to - from > Duration::days(MAX_DAYS) {
        return Err(refused(format!(
            "Choose a `from` before the `to`, at most {MAX_DAYS} days apart."
        )));
    }
    Ok((from, to))
}

async fn metrics(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Value>> {
    let (from, to) = range(&filter)?;
    limited("tag_name", filter.tag_name.as_ref(), 64)?;
    limited("tag_value", filter.tag_value.as_ref(), 256)?;
    limited("workflow", filter.workflow.as_ref(), 128)?;
    let channel = filter.channel.map(Channel::as_str);
    let mut tx = app.tenant(principal.tenant).await?;
    let series: Vec<Day> = sqlx::query_as(SERIES)
        .bind(from)
        .bind(to)
        .bind(channel)
        .bind(filter.domain_id)
        .bind(&filter.tag_name)
        .bind(&filter.tag_value)
        .bind(&filter.workflow)
        .fetch_all(&mut *tx)
        .await?;
    let workflows: Vec<WorkflowCount> = sqlx::query_as(
        "select r.workflow_id, r.status, count(*) as count from workflow_runs r
         where r.created_at >= $1 and r.created_at < $2 and ($3::text is null or r.workflow_id = $3)
            and ($4::text is null or exists(select 1 from workflows w
                where w.identifier = r.workflow_id and w.org_id = r.org_id
                    and w.environment_id = r.environment_id
                    and w.definition->'steps' @> jsonb_build_array(jsonb_build_object('type', $4))))
         group by r.workflow_id, r.status order by r.workflow_id, r.status",
    )
    .bind(from)
    .bind(to)
    .bind(&filter.workflow)
    .bind(channel)
    .fetch_all(&mut *tx)
    .await?;
    let engine: Vec<EngineCount> = sqlx::query_as(
        "select type, data->>'channel' as channel, count(*) as count from engine_events
         where created_at >= $1 and created_at < $2 and ($3::text is null or data->>'channel' = $3)
            and ($4::text is null or data->>'workflowId' = $4)
         group by type, data->>'channel' order by type, 2",
    )
    .bind(from)
    .bind(to)
    .bind(channel)
    .bind(&filter.workflow)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut totals = Counts::default();
    series.iter().for_each(|day| totals.add(&day.counts));
    let bounce = rate(totals.bounced, totals.sent_recipients);
    let complaint = rate(totals.complained, totals.sent_recipients);
    let alerts: Vec<&str> = [
        (bounce, HIGH_BOUNCE, "Bounce rate exceeds 4%."),
        (complaint, HIGH_COMPLAINT, "Complaint rate exceeds 0.08%."),
    ]
    .into_iter()
    .filter(|(rate, limit, _)| rate.is_some_and(|rate| rate > *limit))
    .map(|(_, _, alert)| alert)
    .collect();
    Ok(Json(json!({
        "from": filter.from.unwrap_or_else(|| iso(from)),
        "to": filter.to.unwrap_or_else(|| iso(to)),
        "rates": {
            "delivery": rate(totals.delivered_recipients, totals.sent_recipients),
            "bounce": bounce,
            "complaint": complaint,
            "open": rate(totals.opened, totals.sent),
            "click": rate(totals.clicked, totals.sent),
        },
        "totals": totals,
        "series": series,
        "workflows": workflows,
        "engine": engine,
        "alerts": alerts,
        "basis": BASIS,
    })))
}

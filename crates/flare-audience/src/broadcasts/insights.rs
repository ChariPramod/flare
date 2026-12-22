use super::{
    model::Broadcast,
    report::{rounded, total},
};
use axum::{Json, extract::State};
use chrono::{DateTime, Utc};
use flare_core::{App, Id, Params, Principal, Result};
use flare_delivery::visitor;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const COMPARED: i64 = 20;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Interval {
    #[default]
    Hour,
    Day,
}

impl Interval {
    fn as_str(self) -> &'static str {
        match self {
            Self::Hour => "hour",
            Self::Day => "day",
        }
    }
}

#[derive(Deserialize)]
pub struct Buckets {
    #[serde(default)]
    interval: Interval,
}

#[derive(sqlx::FromRow)]
struct Bucket {
    at: DateTime<Utc>,
    delivered: i64,
    opens: i64,
    unique_opens: i64,
    clicks: i64,
    unique_clicks: i64,
    machine_opens: i64,
    machine_clicks: i64,
    unsubscribed: i64,
}

pub async fn timeseries(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(buckets): Params<Buckets>,
) -> Result<Json<Value>> {
    let interval = buckets.interval.as_str();
    let mut tx = app.tenant(principal.tenant).await?;
    Broadcast::find(&mut tx, id).await?;
    let rows: Vec<Bucket> = sqlx::query_as(
        "with happened as materialized (
            select moment.kind, date_trunc($2, moment.at, 'UTC') as at from broadcast_recipients r
            left join message_recipients m on m.message_id = r.message_id
            cross join lateral (values
                ('delivered', case when mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)
                    then coalesce(m.delivered_at, m.sent_at) end), ('unique_open', m.opened_at),
                ('unique_click', m.clicked_at), ('unsubscribed', r.unsubscribed_at)) as moment(kind, at)
            where r.broadcast_id = $1 and moment.at is not null
            union all
            select case when e.data ->> 'automated' = 'true' then 'machine_' else '' end || e.type,
                date_trunc($2, e.created_at, 'UTC')
            from messages m join delivery_events e on e.org_id = m.org_id and e.environment_id = m.environment_id
                and e.message_id = m.id and e.type in ('opened', 'clicked')
            where m.broadcast_id = $1),
         span as (select min(at) as first, max(at) as last from happened),
         buckets as (select generate_series(first, last, ('1 ' || $2)::interval) as at from span where first is not null)
         select b.at, count(*) filter (where kind = 'delivered') as delivered,
            count(*) filter (where kind = 'opened') as opens,
            count(*) filter (where kind = 'unique_open') as unique_opens,
            count(*) filter (where kind = 'clicked') as clicks,
            count(*) filter (where kind = 'unique_click') as unique_clicks,
            count(*) filter (where kind = 'machine_opened') as machine_opens,
            count(*) filter (where kind = 'machine_clicked') as machine_clicks,
            count(*) filter (where kind = 'unsubscribed') as unsubscribed
         from buckets b left join happened h on h.at = b.at group by b.at order by b.at",
    )
    .bind(id)
    .bind(interval)
    .fetch_all(&mut *tx)
    .await?;
    let data: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "at": row.at,
                "delivered": row.delivered,
                "opens": row.opens,
                "unique_opens": row.unique_opens,
                "clicks": row.clicks,
                "unique_clicks": row.unique_clicks,
                "machine_opens": row.machine_opens,
                "machine_clicks": row.machine_clicks,
                "unsubscribed": row.unsubscribed,
            })
        })
        .collect();
    Ok(Json(json!({
        "object": "broadcast_timeseries",
        "broadcast_id": id,
        "interval": interval,
        "data": data,
    })))
}

#[derive(sqlx::FromRow)]
struct Visits {
    kind: String,
    automated: bool,
    agent: String,
    people: i64,
}

#[derive(Default)]
struct Tally {
    opened: i64,
    clicked: i64,
}

impl Tally {
    fn add(&mut self, opened: bool, people: i64) {
        if opened {
            self.opened += people;
        } else {
            self.clicked += people;
        }
    }
}

fn ranked(field: &str, tallies: BTreeMap<String, Tally>) -> Vec<Value> {
    let mut tallies: Vec<(String, Tally)> = tallies.into_iter().collect();
    tallies.sort_by_key(|(_, tally)| -(tally.opened + tally.clicked));
    tallies
        .into_iter()
        .map(|(name, tally)| json!({field: name, "opened": tally.opened, "clicked": tally.clicked}))
        .collect()
}

pub async fn devices(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    Broadcast::find(&mut tx, id).await?;
    let rows: Vec<Visits> = sqlx::query_as(
        "select kind, automated, agent, count(*) as people from (
            select distinct on (e.message_id, e.type) e.type as kind,
                coalesce(e.data ->> 'automated', 'false') = 'true' as automated,
                coalesce(e.data -> case e.type when 'opened' then 'open' else 'click' end ->> 'userAgent', '') as agent
            from messages m join delivery_events e on e.org_id = m.org_id and e.environment_id = m.environment_id
                and e.message_id = m.id and e.type in ('opened', 'clicked')
            where m.broadcast_id = $1
            order by e.message_id, e.type, coalesce(e.data ->> 'automated', 'false') = 'true', e.created_at) first
         group by 1, 2, 3",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let (mut people, mut machines) = (Tally::default(), Tally::default());
    let mut devices: BTreeMap<String, Tally> = BTreeMap::new();
    let mut clients: BTreeMap<String, Tally> = BTreeMap::new();
    for row in rows {
        let opened = row.kind == "opened";
        if row.automated {
            machines.add(opened, row.people);
            continue;
        }
        people.add(opened, row.people);
        let mut visit = json!({"open": {"userAgent": row.agent}});
        visitor::annotate(&mut visit);
        for (field, tallies) in [("device", &mut devices), ("client", &mut clients)] {
            let name = visit["open"][field].as_str().unwrap_or("unknown");
            tallies
                .entry(name.to_owned())
                .or_default()
                .add(opened, row.people);
        }
    }
    Ok(Json(json!({
        "object": "broadcast_devices",
        "broadcast_id": id,
        "opened": people.opened,
        "clicked": people.clicked,
        "machine_opened": machines.opened,
        "machine_clicked": machines.clicked,
        "devices": ranked("device", devices),
        "clients": ranked("client", clients),
    })))
}

#[derive(sqlx::FromRow)]
struct Averages {
    broadcasts: i64,
    delivery_rate: Option<f64>,
    open_rate: Option<f64>,
    click_rate: Option<f64>,
    bounce_rate: Option<f64>,
    unsubscribe_rate: Option<f64>,
}

pub async fn comparison(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    Broadcast::find(&mut tx, id).await?;
    let own = total(&mut tx, id).await?;
    let averages: Averages = sqlx::query_as(
        "with others as materialized (
            select id from broadcasts where status = 'sent' and id <> $1 order by created_at desc, id desc limit $2),
         counted as (
            select count(m.sent_at)::float8 as sent,
                count(*) filter (where mail_delivered(m.sent_at, m.delivered_at, m.bounced_at))::float8 as delivered,
                count(m.opened_at)::float8 as opened, count(m.clicked_at)::float8 as clicked,
                count(m.bounced_at)::float8 as bounced, count(r.unsubscribed_at)::float8 as unsubscribed
            from others o join broadcast_recipients r on r.broadcast_id = o.id
            join message_recipients m on m.message_id = r.message_id
            group by o.id having count(m.sent_at) > 0)
         select count(*) as broadcasts, avg(delivered / sent) as delivery_rate, avg(opened / nullif(delivered, 0)) as open_rate,
            avg(clicked / nullif(delivered, 0)) as click_rate, avg(bounced / sent) as bounce_rate,
            avg(unsubscribed / nullif(delivered, 0)) as unsubscribe_rate from counted",
    )
    .bind(id)
    .bind(COMPARED)
    .fetch_one(&mut *tx)
    .await?;
    let mut value = Map::new();
    value.insert("object".into(), "broadcast_comparison".into());
    value.insert("broadcast_id".into(), json!(id));
    value.insert("compared_with".into(), averages.broadcasts.into());
    for (name, average) in [
        ("delivery_rate", averages.delivery_rate),
        ("open_rate", averages.open_rate),
        ("click_rate", averages.click_rate),
        ("bounce_rate", averages.bounce_rate),
        ("unsubscribe_rate", averages.unsubscribe_rate),
    ] {
        let own = own.get(name).and_then(Value::as_f64);
        let difference = own.zip(average).map(|(own, average)| own - average);
        value.insert(
            name.into(),
            json!({
                "value": own,
                "average": average.map(rounded),
                "difference": difference.map(rounded),
            }),
        );
    }
    Ok(Json(Value::Object(value)))
}

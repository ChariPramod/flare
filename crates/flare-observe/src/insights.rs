use crate::{
    events::bounce_type,
    fields::Fields,
    metrics::{Granularity, percent},
    scope::{SENT_TO, Scope},
};
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Params, Principal, Result, db::Tx};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;

const MAX_REASONS: i64 = 100;
const DEFAULT_LINKS: i64 = 20;

pub fn router() -> Router<App> {
    Router::new()
        .route("/metrics/latency", get(latency))
        .route("/metrics/bounces", get(bounces))
        .route("/metrics/links", get(links))
}

#[derive(sqlx::FromRow)]
struct Latency {
    provider: Option<String>,
    is_total: bool,
    recipients: i64,
    p50: Option<f64>,
    p90: Option<f64>,
    p95: Option<f64>,
    p99: Option<f64>,
}

impl Latency {
    fn values(&self) -> Value {
        let ms = |value: Option<f64>| value.map(|value| value.round() as i64);
        json!({
            "recipients": self.recipients,
            "p50_ms": ms(self.p50),
            "p90_ms": ms(self.p90),
            "p95_ms": ms(self.p95),
            "p99_ms": ms(self.p99),
        })
    }
}

async fn latency(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let scope = Scope::parse(&fields)?;
    let granularity = fields
        .one("granularity")
        .map(Granularity::parse)
        .transpose()?;
    if let Some(granularity) = granularity {
        granularity.check(&scope)?;
    }
    let mut query = QueryBuilder::<Postgres>::new(
        "select provider, grouping(provider) = 1 as is_total, count(*) as recipients,
            percentile_cont(0.5) within group (order by ms) as p50,
            percentile_cont(0.9) within group (order by ms) as p90,
            percentile_cont(0.95) within group (order by ms) as p95,
            percentile_cont(0.99) within group (order by ms) as p99
         from (select mail_provider(r.address) as provider,
            greatest(extract(epoch from r.sent_at - greatest(m.created_at, m.scheduled_at)), 0)::float8 * 1000 as ms",
    );
    query.push(SENT_TO).push(" where r.sent_at is not null");
    scope.push(&mut query);
    query.push(") s group by grouping sets ((provider), ()) order by recipients desc, provider");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Latency> = query.build_query_as().fetch_all(&mut *tx).await?;
    let series = match granularity {
        Some(granularity) => Some(latency_series(&mut tx, &scope, granularity).await?),
        None => None,
    };
    tx.commit().await?;
    let mut body = scope.describe("metrics_latency");
    if let Some((granularity, series)) = granularity.zip(series) {
        body["granularity"] = granularity.name().into();
        body["series"] = series;
    }
    body["measures"] = "queued_to_accepted".into();
    body["totals"] = rows
        .iter()
        .find(|row| row.is_total)
        .map(Latency::values)
        .unwrap_or_default();
    body["data"] = rows
        .iter()
        .filter(|row| !row.is_total)
        .map(|row| {
            let mut values = row.values();
            values["provider"] = json!(row.provider);
            values
        })
        .collect();
    Ok(Json(body))
}

async fn latency_series(tx: &mut Tx, scope: &Scope, granularity: Granularity) -> Result<Value> {
    let mut query = QueryBuilder::<Postgres>::new("select date_trunc(");
    query
        .push_bind(granularity.unit())
        .push(", at, ")
        .push_bind(scope.timezone.name())
        .push(
            ") as period, count(*) as recipients,
            percentile_cont(0.5) within group (order by ms) as p50,
            percentile_cont(0.95) within group (order by ms) as p95
         from (select m.created_at as at,
            greatest(extract(epoch from r.sent_at - greatest(m.created_at, m.scheduled_at)), 0)::float8 * 1000 as ms",
        )
        .push(SENT_TO)
        .push(" where r.sent_at is not null");
    scope.push(&mut query);
    query.push(") s group by 1");
    let rows: Vec<(DateTime<Utc>, i64, f64, f64)> =
        query.build_query_as().fetch_all(&mut **tx).await?;
    let known: HashMap<DateTime<Utc>, (i64, f64, f64)> = rows
        .into_iter()
        .map(|(period, recipients, p50, p95)| (period, (recipients, p50, p95)))
        .collect();
    let periods = granularity.periods(tx, scope).await?;
    Ok(periods
        .into_iter()
        .map(|period| {
            let found = known.get(&period);
            json!({
                "period": granularity.show(period, scope),
                "recipients": found.map_or(0, |(recipients, _, _)| *recipients),
                "p50_ms": found.map(|(_, p50, _)| p50.round() as i64),
                "p95_ms": found.map(|(_, _, p95)| p95.round() as i64),
            })
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct Reason {
    classification: Option<String>,
    code: Option<String>,
    message: Option<String>,
    providers: Vec<String>,
    count: i64,
    total: i64,
}

#[derive(Serialize)]
struct BounceReason {
    #[serde(rename = "type")]
    kind: &'static str,
    code: Option<String>,
    meaning: &'static str,
    message: Option<String>,
    providers: Vec<String>,
    count: i64,
    share: f64,
}

const SLOWED: &str = "The receiving server slows your email down for now, usually because of volume or reputation. Flare tries again.";

pub fn meaning(code: Option<&str>) -> &'static str {
    let Some((class, rest)) = code.and_then(|code| code.split_once('.')) else {
        return "The receiving server gave no standard reason code.";
    };
    match (class, rest) {
        (_, "1.1" | "1.0" | "1.6") => "The mailbox does not exist. Remove the address.",
        (_, "1.2") => "The recipient's domain does not accept mail. Check for typos.",
        (_, "1.3") => "The address is not valid. Remove it.",
        (_, "2.1") => "The mailbox is disabled. Remove the address.",
        (_, "2.2") => "The mailbox is full. Try again later.",
        (_, "2.3" | "3.4") => {
            "The email is too large for this mailbox. Send links instead of attachments."
        }
        (_, "4.1" | "4.2" | "4.4" | "4.7") => "The receiving server could not be reached in time.",
        (_, "7.1") => {
            "The receiving server refused the email by policy. Check your reputation and content."
        }
        ("4", "7.0" | "7.28") => SLOWED,
        (_, "7.20" | "7.21" | "7.22" | "7.23" | "7.24" | "7.25" | "7.26" | "7.27" | "7.28") => {
            "Authentication or reputation check failed. Check SPF, DKIM, DMARC and reverse DNS."
        }
        ("4", rest) if rest.starts_with("7.") => SLOWED,
        (_, rest) if rest.starts_with("7.") => {
            "The receiving server refused the email for security or policy reasons."
        }
        (_, rest) if rest.starts_with("6.") => "The receiving server refused the content.",
        ("4", _) => "A temporary problem at the receiving server.",
        _ => "The receiving server refused the email.",
    }
}

async fn bounces(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let scope = Scope::parse(&Fields(query))?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select classification, code, min(left(text, 500)) as message,
            array_agg(distinct provider order by provider) as providers,
            count(*) as count, (sum(count(*)) over ())::bigint as total
         from (select distinct on (r.message_id, r.address) e.data->>'classification' as classification,
                d.text, mail_provider(r.address) as provider,
                coalesce(e.data->>'enhanced_status', substring(d.text from '\\m([245]\\.[0-9]{1,3}\\.[0-9]{1,3})\\M')) as code",
    );
    query.push(SENT_TO).push(
        " join delivery_events e on e.org_id = m.org_id and e.environment_id = m.environment_id
                and e.message_id = m.id and e.type = 'bounced' and e.recipient = r.address
            cross join lateral (select coalesce(e.data->'bounce'->>'message', e.data->>'diagnostic',
                e.data->>'error') as text) d
          where r.bounced_at is not null",
    );
    scope.push(&mut query);
    query
        .push(
            " order by r.message_id, r.address, e.created_at) b
              group by classification, code, case when code is null then left(text, 80) end
              order by count desc, code limit ",
        )
        .push_bind(MAX_REASONS);
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Reason> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let total = rows.first().map_or(0, |row| row.total);
    let reasons: Vec<BounceReason> = rows
        .into_iter()
        .map(|row| BounceReason {
            kind: bounce_type(row.classification.as_deref()),
            meaning: meaning(row.code.as_deref()),
            code: row.code,
            message: row.message,
            providers: row.providers,
            count: row.count,
            share: percent(row.count, total),
        })
        .collect();
    let mut body = scope.describe("metrics_bounces");
    body["totals"] = json!({"bounced": total});
    body["data"] = json!(reasons);
    Ok(Json(body))
}

#[derive(Serialize, sqlx::FromRow)]
struct Link {
    link: String,
    clicked: i64,
    unique_clicked: i64,
}

async fn links(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let scope = Scope::parse(&fields)?;
    let limit = fields
        .parsed("limit", "a number between 1 and 100")?
        .unwrap_or(DEFAULT_LINKS);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::validation(
            "The `limit` must be between 1 and 100.",
        ));
    }
    let mut query = QueryBuilder::<Postgres>::new(
        "select link, count(*) as clicked, count(distinct (message_id, address)) as unique_clicked
         from (select coalesce(e.data->'click'->>'link', e.data->>'link', e.data->>'url') as link,
            r.message_id, r.address",
    );
    query.push(SENT_TO).push(
        " join delivery_events e on e.org_id = m.org_id and e.environment_id = m.environment_id
            and e.message_id = m.id and e.type = 'clicked' and e.recipient = r.address
            and coalesce(e.data->>'automated', e.data->>'likely_machine', 'false') <> 'true'
          where r.clicked_at is not null",
    );
    scope.push(&mut query);
    query
        .push(") c where link is not null group by link order by clicked desc, link limit ")
        .push_bind(limit);
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Link> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let mut body = scope.describe("metrics_links");
    body["data"] = json!(rows);
    Ok(Json(body))
}

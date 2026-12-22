use crate::{
    events::iso,
    fields::Fields,
    scope::{SENT_TO, Scope},
};
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Params, Principal, Result, db::Tx};
use serde_json::{Map, Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;
use uuid::Uuid;

const MAX_PERIODS: i64 = 10_000;
const MAX_ROWS: i64 = 10_000;
const METRICS: &[&str] = &[
    "received",
    "delivered",
    "complained",
    "suppressed",
    "bounced",
    "bounced_transient",
    "bounced_permanent",
    "bounced_undetermined",
    "opened",
    "clicked",
    "unsubscribed",
    "delivery_delayed",
    "failed",
    "sent",
    "unique_opened",
    "unique_clicked",
    "delivery_rate",
    "open_rate",
    "click_rate",
    "bounce_rate",
    "complaint_rate",
    "unsubscribe_rate",
];

pub fn router() -> Router<App> {
    Router::new()
        .route("/emails/metrics", get(emails))
        .route("/metrics", get(overview))
        .route("/metrics/timeseries", get(timeseries))
        .route("/metrics/breakdown", get(breakdown))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Dimension {
    Period,
    Domain,
    Email,
    Broadcast,
    Tag,
    Template,
    Provider,
    RecipientDomain,
    Transport,
    ApiKey,
}

const DIMENSIONS: &[(&str, Dimension)] = &[
    ("period", Dimension::Period),
    ("domain", Dimension::Domain),
    ("email", Dimension::Email),
    ("broadcast", Dimension::Broadcast),
    ("tag", Dimension::Tag),
    ("template", Dimension::Template),
    ("provider", Dimension::Provider),
    ("recipient_domain", Dimension::RecipientDomain),
    ("transport", Dimension::Transport),
    ("api_key", Dimension::ApiKey),
];

#[derive(Clone, Copy, Debug)]
pub enum Granularity {
    Hourly,
    Daily,
    Weekly,
    Monthly,
}

impl Granularity {
    pub fn parse(value: &str) -> Result<Self> {
        match value {
            "hourly" | "hour" => Ok(Self::Hourly),
            "daily" | "day" => Ok(Self::Daily),
            "weekly" | "week" => Ok(Self::Weekly),
            "monthly" | "month" => Ok(Self::Monthly),
            _ => Err(ApiError::validation(
                "The `granularity` must be `hourly`, `daily`, `weekly` or `monthly`.",
            )),
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Hourly => "hourly",
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Monthly => "monthly",
        }
    }

    pub fn unit(self) -> &'static str {
        match self {
            Self::Hourly => "hour",
            Self::Daily => "day",
            Self::Weekly => "week",
            Self::Monthly => "month",
        }
    }

    fn hours(self) -> i64 {
        match self {
            Self::Hourly => 1,
            Self::Daily => 24,
            Self::Weekly => 24 * 7,
            Self::Monthly => 24 * 28,
        }
    }

    pub fn check(self, scope: &Scope) -> Result<()> {
        if (scope.end - scope.start).num_hours() / self.hours() < MAX_PERIODS {
            return Ok(());
        }
        Err(ApiError::validation(format!(
            "The date range produces more than {MAX_PERIODS} periods."
        ))
        .hint("Choose a shorter range or a larger `granularity`."))
    }

    pub fn show(self, at: DateTime<Utc>, scope: &Scope) -> String {
        match self {
            Self::Hourly => iso(at),
            _ => at
                .with_timezone(&scope.timezone)
                .format("%Y-%m-%d")
                .to_string(),
        }
    }

    pub async fn periods(self, tx: &mut Tx, scope: &Scope) -> sqlx::Result<Vec<DateTime<Utc>>> {
        sqlx::query_scalar(
            "select p from generate_series(date_trunc($1, $2::timestamptz, $4), $3::timestamptz,
                ('1 ' || $1)::interval, $4) as p where p < $3 or p = date_trunc($1, $2::timestamptz, $4)",
        )
        .bind(self.unit())
        .bind(scope.start)
        .bind(scope.end)
        .bind(scope.timezone.name())
        .fetch_all(&mut **tx)
        .await
    }
}

struct Report {
    scope: Scope,
    granularity: Granularity,
    dimensions: Vec<Dimension>,
    metrics: Vec<&'static str>,
}

fn names<T: Copy>(values: &[String], field: &str, known: &[(&'static str, T)]) -> Result<Vec<T>> {
    values
        .iter()
        .map(|value| {
            known
                .iter()
                .find(|(name, _)| name == value)
                .map(|(_, item)| *item)
                .ok_or_else(|| {
                    let options: Vec<&str> = known.iter().map(|(name, _)| *name).collect();
                    ApiError::validation(format!("`{value}` is not a valid value for `{field}`."))
                        .hint(format!("Use any of: {}.", options.join(", ")))
                })
        })
        .collect()
}

impl Report {
    fn parse(fields: &Fields, dimensions: Vec<Dimension>) -> Result<Self> {
        let scope = Scope::parse(fields)?;
        let known: Vec<(&'static str, &'static str)> =
            METRICS.iter().map(|name| (*name, *name)).collect();
        let mut metrics = names(&fields.list("metrics"), "metrics", &known)?;
        if metrics.is_empty() {
            metrics = METRICS.to_vec();
        }
        let by = |dimension| dimensions.contains(&dimension);
        let by_email = by(Dimension::Email) || !scope.email_ids.is_empty();
        let by_broadcast = by(Dimension::Broadcast) || !scope.broadcast_ids.is_empty();
        if by_email && by_broadcast {
            return Err(ApiError::validation(
                "The `email` dimension and `email_id` cannot be combined with `broadcast` or `broadcast_id`.",
            ));
        }
        let granularity = fields
            .one("granularity")
            .map_or(Ok(Granularity::Daily), Granularity::parse)?;
        if by(Dimension::Period) {
            granularity.check(&scope)?;
        }
        Ok(Self {
            scope,
            granularity,
            dimensions,
            metrics,
        })
    }

    fn by(&self, dimension: Dimension) -> bool {
        self.dimensions.contains(&dimension)
    }

    async fn run(&self, app: &App, principal: &Principal, object: &str) -> Result<Json<Value>> {
        let mut tx = app.tenant(principal.tenant).await?;
        let totals = self.rows(&mut tx, &[]).await?.pop().unwrap_or_default();
        let mut body = self.scope.describe(object);
        body["metrics"] = json!(self.metrics);
        let dimensions: Vec<&str> = DIMENSIONS
            .iter()
            .filter(|(_, dimension)| self.by(*dimension))
            .map(|(name, _)| *name)
            .collect();
        body["dimensions"] = json!(dimensions);
        body["granularity"] = self.granularity.name().into();
        body["totals"] = Value::Object(self.values(&totals));
        if !self.dimensions.is_empty() {
            let mut rows = self.rows(&mut tx, &self.dimensions).await?;
            if self.dimensions == [Dimension::Period] {
                rows = self.without_gaps(&mut tx, rows).await?;
            }
            let labels = Labels::load(&mut tx, &rows).await?;
            let truncated = rows.len() as i64 > MAX_ROWS;
            rows.truncate(MAX_ROWS as usize);
            body["data"] = rows.iter().map(|row| self.data_row(row, &labels)).collect();
            if truncated {
                body["truncated"] = true.into();
            }
        }
        tx.commit().await?;
        Ok(Json(body))
    }

    async fn rows(&self, tx: &mut Tx, dimensions: &[Dimension]) -> Result<Vec<Row>> {
        let mut query = QueryBuilder::<Postgres>::new(
            "with noted as (select message_id, recipient, bool_or(type = 'delivery_delayed') as delayed,
                bool_or(type = 'unsubscribed') as unsubscribed,
                min(data->>'classification') filter (where type = 'bounced') as bounce
             from delivery_events where type in ('bounced', 'delivery_delayed', 'unsubscribed')
                and recipient is not null and created_at >= ",
        );
        query
            .push_bind(self.scope.start)
            .push(" group by message_id, recipient) select ");
        let mut columns = vec![
            ("period", "null::timestamptz"),
            ("domain_id", "null::uuid"),
            ("email_id", "null::uuid"),
            ("broadcast_id", "null::uuid"),
            ("template_id", "null::uuid"),
            ("tag_name", "null::text"),
            ("tag_value", "null::text"),
            ("provider", "null::text"),
            ("transport", "null::text"),
            ("recipient_domain", "null::text"),
            ("api_key_id", "null::uuid"),
        ];
        let mut used = Vec::new();
        for dimension in dimensions {
            let selected: &[(usize, &str)] = match dimension {
                Dimension::Period => &[(0, "period")],
                Dimension::Domain => &[(1, "m.domain_id")],
                Dimension::Email => &[(2, "m.id")],
                Dimension::Broadcast => &[(3, "m.broadcast_id")],
                Dimension::Template => &[(4, "m.template_id")],
                Dimension::Tag => &[(5, "t.name"), (6, "t.value")],
                Dimension::Provider => &[(7, "mail_provider(r.address)")],
                Dimension::Transport => &[(8, "coalesce(a.provider, 'none')")],
                Dimension::RecipientDomain => &[(9, "lower(split_part(r.address, '@', 2))")],
                Dimension::ApiKey => &[(10, "m.submitting_key_id")],
            };
            for (index, expression) in selected {
                columns[*index].1 = expression;
                used.push((index + 1).to_string());
            }
        }
        for (name, expression) in columns {
            if expression == "period" {
                query
                    .push("date_trunc(")
                    .push_bind(self.granularity.unit())
                    .push(", m.created_at, ")
                    .push_bind(self.scope.timezone.name())
                    .push(")");
            } else {
                query.push(expression);
            }
            query.push(" as ").push(name).push(", ");
        }
        query.push(
            "count(*) as received, count(r.sent_at) as sent, count(r.delivered_at) as delivered,
            count(*) filter (where n.delayed) as delivery_delayed,
            count(*) filter (where r.status = 'failed') as failed,
            count(*) filter (where r.status = 'suppressed') as suppressed,
            count(r.bounced_at) as bounced,
            count(r.bounced_at) filter (where n.bounce = 'hard_bounce') as bounced_permanent,
            count(r.bounced_at) filter (where n.bounce = 'soft_bounce') as bounced_transient,
            count(r.complained_at) as complained, count(*) filter (where n.unsubscribed) as unsubscribed,
            coalesce(sum(r.open_count), 0)::bigint as opened, count(r.opened_at) as unique_opened,
            coalesce(sum(r.click_count), 0)::bigint as clicked, count(r.clicked_at) as unique_clicked",
        );
        query.push(SENT_TO);
        query.push(" left join noted n on n.message_id = r.message_id and n.recipient = r.address");
        if dimensions.contains(&Dimension::Tag) {
            query.push(
                " cross join lateral jsonb_to_recordset(case when jsonb_typeof(m.request->'tags') = 'array'
                    then m.request->'tags' else '[]' end) as t(name text, value text)",
            );
        }
        if dimensions.contains(&Dimension::Transport) {
            query.push(
                " left join lateral (select a.provider from transport_attempts a
                    where a.org_id = m.org_id and a.environment_id = m.environment_id and a.message_id = m.id
                        and a.recipients ? r.address order by a.ordinal desc limit 1) a on true",
            );
        }
        query.push(" where true");
        self.scope.push(&mut query);
        if dimensions.contains(&Dimension::Broadcast) {
            query.push(" and m.broadcast_id is not null");
        }
        if dimensions.contains(&Dimension::Template) {
            query.push(" and m.template_id is not null");
        }
        if dimensions.contains(&Dimension::ApiKey) {
            query.push(" and m.submitting_key_id is not null");
        }
        if !used.is_empty() {
            let order = match dimensions.contains(&Dimension::Period) {
                true => " order by 1, received desc, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 limit ",
                false => " order by received desc, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 limit ",
            };
            query
                .push(" group by ")
                .push(used.join(", "))
                .push(order)
                .push_bind(MAX_ROWS + 1);
        }
        Ok(query.build_query_as().fetch_all(&mut **tx).await?)
    }

    async fn without_gaps(&self, tx: &mut Tx, rows: Vec<Row>) -> Result<Vec<Row>> {
        let periods = self.granularity.periods(tx, &self.scope).await?;
        let mut known: HashMap<Option<DateTime<Utc>>, Row> =
            rows.into_iter().map(|row| (row.period, row)).collect();
        Ok(periods
            .into_iter()
            .map(|period| {
                known.remove(&Some(period)).unwrap_or_else(|| Row {
                    period: Some(period),
                    ..Row::default()
                })
            })
            .collect())
    }

    fn values(&self, row: &Row) -> Map<String, Value> {
        self.metrics
            .iter()
            .map(|name| ((*name).to_owned(), row.metric(name)))
            .collect()
    }

    fn data_row(&self, row: &Row, labels: &Labels) -> Value {
        let mut data = Map::new();
        let mut put = |name: &str, value: Value| data.insert(name.to_owned(), value);
        for dimension in &self.dimensions {
            match dimension {
                Dimension::Period => {
                    put(
                        "period",
                        json!(row.period.map(|at| self.granularity.show(at, &self.scope))),
                    );
                }
                Dimension::Domain => {
                    put("domain_id", json!(row.domain_id));
                    put("domain_name", labels.name(&labels.domains, row.domain_id));
                }
                Dimension::Email => {
                    put("email_id", json!(row.email_id));
                }
                Dimension::Broadcast => {
                    put("broadcast_id", json!(row.broadcast_id));
                    put(
                        "broadcast_name",
                        labels.name(&labels.broadcasts, row.broadcast_id),
                    );
                }
                Dimension::Template => {
                    put("template_id", json!(row.template_id));
                    put(
                        "template_name",
                        labels.name(&labels.templates, row.template_id),
                    );
                }
                Dimension::Tag => {
                    put("tag_name", json!(row.tag_name));
                    put("tag_value", json!(row.tag_value));
                }
                Dimension::Provider => {
                    put("provider", json!(row.provider));
                }
                Dimension::RecipientDomain => {
                    put("recipient_domain", json!(row.recipient_domain));
                }
                Dimension::Transport => {
                    put("transport", json!(row.transport));
                }
                Dimension::ApiKey => {
                    put("api_key_id", json!(row.api_key_id));
                    put("api_key_name", labels.name(&labels.keys, row.api_key_id));
                }
            }
        }
        data.extend(self.values(row));
        Value::Object(data)
    }
}

#[derive(Default)]
struct Labels {
    domains: HashMap<Uuid, String>,
    broadcasts: HashMap<Uuid, String>,
    templates: HashMap<Uuid, String>,
    keys: HashMap<Uuid, String>,
}

impl Labels {
    async fn load(tx: &mut Tx, rows: &[Row]) -> sqlx::Result<Self> {
        Ok(Self {
            domains: Self::names(
                tx,
                "select id, name from domains where id = any($1)",
                rows.iter().filter_map(|row| row.domain_id).collect(),
            )
            .await?,
            broadcasts: Self::names(
                tx,
                "select id, name from broadcasts where id = any($1)",
                rows.iter().filter_map(|row| row.broadcast_id).collect(),
            )
            .await?,
            templates: Self::names(
                tx,
                "select id, name from email_templates where id = any($1)",
                rows.iter().filter_map(|row| row.template_id).collect(),
            )
            .await?,
            keys: Self::names(
                tx,
                "select id, name from api_keys where id = any($1)",
                rows.iter().filter_map(|row| row.api_key_id).collect(),
            )
            .await?,
        })
    }

    async fn names(
        tx: &mut Tx,
        query: &'static str,
        ids: Vec<Uuid>,
    ) -> sqlx::Result<HashMap<Uuid, String>> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let names: Vec<(Uuid, String)> =
            sqlx::query_as(query).bind(ids).fetch_all(&mut **tx).await?;
        Ok(names.into_iter().collect())
    }

    fn name(&self, names: &HashMap<Uuid, String>, id: Option<Uuid>) -> Value {
        json!(id.and_then(|id| names.get(&id)))
    }
}

#[derive(Clone, Debug, Default, sqlx::FromRow)]
struct Row {
    period: Option<DateTime<Utc>>,
    domain_id: Option<Uuid>,
    email_id: Option<Uuid>,
    broadcast_id: Option<Uuid>,
    template_id: Option<Uuid>,
    tag_name: Option<String>,
    tag_value: Option<String>,
    provider: Option<String>,
    transport: Option<String>,
    recipient_domain: Option<String>,
    api_key_id: Option<Uuid>,
    received: i64,
    sent: i64,
    delivered: i64,
    delivery_delayed: i64,
    failed: i64,
    suppressed: i64,
    bounced: i64,
    bounced_permanent: i64,
    bounced_transient: i64,
    complained: i64,
    unsubscribed: i64,
    opened: i64,
    unique_opened: i64,
    clicked: i64,
    unique_clicked: i64,
}

pub fn percent(part: i64, whole: i64) -> f64 {
    if whole <= 0 {
        return 0.0;
    }
    (part as f64 / whole as f64 * 10_000.0).round() / 100.0
}

impl Row {
    fn metric(&self, name: &str) -> Value {
        let count = match name {
            "received" => self.received,
            "sent" => self.sent,
            "delivered" => self.delivered,
            "delivery_delayed" => self.delivery_delayed,
            "failed" => self.failed,
            "suppressed" => self.suppressed,
            "bounced" => self.bounced,
            "bounced_permanent" => self.bounced_permanent,
            "bounced_transient" => self.bounced_transient,
            "bounced_undetermined" => {
                self.bounced - self.bounced_permanent - self.bounced_transient
            }
            "complained" => self.complained,
            "unsubscribed" => self.unsubscribed,
            "opened" => self.opened,
            "unique_opened" => self.unique_opened,
            "clicked" => self.clicked,
            "unique_clicked" => self.unique_clicked,
            "delivery_rate" => return percent(self.delivered, self.sent).into(),
            "open_rate" => return percent(self.unique_opened, self.delivered).into(),
            "click_rate" => return percent(self.unique_clicked, self.delivered).into(),
            "bounce_rate" => return percent(self.bounced, self.sent).into(),
            "complaint_rate" => return percent(self.complained, self.delivered).into(),
            "unsubscribe_rate" => return percent(self.unsubscribed, self.delivered).into(),
            _ => return Value::Null,
        };
        count.into()
    }
}

fn change(name: &str, before: &Value, now: &Value) -> Value {
    let (Some(before), Some(now)) = (before.as_f64(), now.as_f64()) else {
        return Value::Null;
    };
    let round = |value: f64| (value * 100.0).round() / 100.0;
    if name.ends_with("_rate") {
        return round(now - before).into();
    }
    match before == 0.0 {
        true => Value::Null,
        false => round((now - before) / before * 100.0).into(),
    }
}

async fn overview(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let current = Report::parse(&Fields(query), Vec::new())?;
    let before = Report {
        scope: current.scope.previous(),
        granularity: current.granularity,
        dimensions: Vec::new(),
        metrics: current.metrics.clone(),
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let now = current.rows(&mut tx, &[]).await?.pop().unwrap_or_default();
    let then = before.rows(&mut tx, &[]).await?.pop().unwrap_or_default();
    tx.commit().await?;
    let (now, then) = (current.values(&now), before.values(&then));
    let changes: Map<String, Value> = current
        .metrics
        .iter()
        .map(|name| ((*name).to_owned(), change(name, &then[*name], &now[*name])))
        .collect();
    let mut body = current.scope.describe("metrics_overview");
    body["totals"] = Value::Object(now);
    body["previous"] = json!({
        "start_date": iso(before.scope.start),
        "end_date": iso(before.scope.end),
        "totals": then,
    });
    body["change"] = Value::Object(changes);
    Ok(Json(body))
}

async fn emails(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let dimensions = names(&fields.list("dimensions"), "dimensions", DIMENSIONS)?;
    let report = Report::parse(&fields, dimensions)?;
    report.run(&app, &principal, "metrics").await
}

async fn timeseries(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let mut dimensions = names(&fields.list("by"), "by", &DIMENSIONS[1..])?;
    dimensions.insert(0, Dimension::Period);
    let report = Report::parse(&fields, dimensions)?;
    report.run(&app, &principal, "metrics_timeseries").await
}

async fn breakdown(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let dimensions = names(&fields.list("by"), "by", &DIMENSIONS[1..])?;
    if dimensions.is_empty() {
        return Err(ApiError::missing_field("by").hint(
            "Use `domain`, `provider`, `recipient_domain`, `tag`, `template`, `broadcast`, `transport`, `api_key` or `email`.",
        ));
    }
    let report = Report::parse(&fields, dimensions)?;
    report.run(&app, &principal, "metrics_breakdown").await
}

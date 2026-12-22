use crate::{audit, range};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Page, Params, Principal, Result,
    db::{Tx, advisory_lock},
    page::PageQuery,
};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const MAX_RULES: i64 = 50;
const MAX_EMAILS: usize = 10;
const MAX_NAME: usize = 120;

pub fn router() -> Router<App> {
    Router::new()
        .route("/alerts", get(list))
        .route("/alerts/rules", get(list_rules).post(create))
        .route(
            "/alerts/rules/{id}",
            get(retrieve).patch(update).delete(remove),
        )
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Metric {
    BounceRate,
    ComplaintRate,
    DeliveryLatency,
    QueueDepth,
    WebhookFailures,
    QuotaUsage,
}

impl Metric {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BounceRate => "bounce_rate",
            Self::ComplaintRate => "complaint_rate",
            Self::DeliveryLatency => "delivery_latency",
            Self::QueueDepth => "queue_depth",
            Self::WebhookFailures => "webhook_failures",
            Self::QuotaUsage => "quota_usage",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        [
            Self::BounceRate,
            Self::ComplaintRate,
            Self::DeliveryLatency,
            Self::QueueDepth,
            Self::WebhookFailures,
            Self::QuotaUsage,
        ]
        .into_iter()
        .find(|metric| metric.as_str() == value)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::BounceRate => "Bounce rate",
            Self::ComplaintRate => "Complaint rate",
            Self::DeliveryLatency => "Delivery latency (p95)",
            Self::QueueDepth => "Emails waiting to be sent",
            Self::WebhookFailures => "Failed webhook attempts",
            Self::QuotaUsage => "Daily quota used",
        }
    }

    pub fn unit(self) -> &'static str {
        match self {
            Self::BounceRate | Self::ComplaintRate | Self::QuotaUsage => "percent",
            Self::DeliveryLatency => "seconds",
            Self::QueueDepth | Self::WebhookFailures => "count",
        }
    }

    pub fn show(self, value: f64) -> String {
        match self.unit() {
            "percent" => format!("{value}%"),
            "seconds" => format!("{value} s"),
            _ => format!("{value}"),
        }
    }

    pub fn breach(self, value: f64, threshold: f64) -> String {
        format!(
            "{} is {}, at or above the limit of {}.",
            self.label(),
            self.show(value),
            self.show(threshold)
        )
    }

    fn default_threshold(self) -> f64 {
        match self {
            Self::BounceRate => 4.0,
            Self::ComplaintRate => 0.1,
            Self::DeliveryLatency => 300.0,
            Self::QueueDepth => 1000.0,
            Self::WebhookFailures => 10.0,
            Self::QuotaUsage => 80.0,
        }
    }

    fn default_window(self) -> i32 {
        match self {
            Self::ComplaintRate => 1440,
            _ => 60,
        }
    }
}

#[derive(Deserialize)]
pub struct Create {
    metric: Metric,
    name: Option<String>,
    threshold: Option<f64>,
    window_minutes: Option<i32>,
    minimum_sent: Option<i32>,
    #[serde(default)]
    emails: Vec<String>,
    enabled: Option<bool>,
}

impl Create {
    pub fn rule(self) -> Result<Rule> {
        let metric = self.metric;
        let rule = Rule {
            id: Uuid::new_v4(),
            name: self.name.unwrap_or_else(|| metric.label().into()),
            metric: metric.as_str().into(),
            threshold: self.threshold.unwrap_or_else(|| metric.default_threshold()),
            window_minutes: self
                .window_minutes
                .unwrap_or_else(|| metric.default_window()),
            minimum_sent: self.minimum_sent.unwrap_or(100),
            emails: self.emails,
            enabled: self.enabled.unwrap_or(true),
            last_value: None,
            evaluated_at: None,
            created_at: Utc::now(),
            recovering_since: None,
        };
        check(&rule)?;
        Ok(rule)
    }
}

#[derive(Deserialize)]
struct Update {
    name: Option<String>,
    threshold: Option<f64>,
    window_minutes: Option<i32>,
    minimum_sent: Option<i32>,
    emails: Option<Vec<String>>,
    enabled: Option<bool>,
}

#[derive(Clone, Debug, Serialize, sqlx::FromRow)]
pub struct Rule {
    pub id: Uuid,
    pub name: String,
    pub metric: String,
    pub threshold: f64,
    pub window_minutes: i32,
    pub minimum_sent: i32,
    pub emails: Vec<String>,
    pub enabled: bool,
    pub last_value: Option<f64>,
    pub evaluated_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    #[serde(skip)]
    pub recovering_since: Option<DateTime<Utc>>,
}

pub const RULES: &str =
    "select id, name, metric, threshold, window_minutes, minimum_sent, emails, enabled,
    last_value, evaluated_at, created_at, recovering_since from alert_rules where true";

fn body(rule: &Rule) -> Result<Value> {
    let mut body = serde_json::to_value(rule)?;
    body["object"] = "alert_rule".into();
    body["unit"] = json!(Metric::parse(&rule.metric).map(Metric::unit));
    Ok(body)
}

fn check(rule: &Rule) -> Result<()> {
    let refuse = |message: String| Err(ApiError::validation(message));
    if rule.name.trim().is_empty() || rule.name.chars().count() > MAX_NAME {
        return refuse(format!(
            "The `name` needs between 1 and {MAX_NAME} characters."
        ));
    }
    if !rule.threshold.is_finite() || rule.threshold < 0.0 {
        return refuse("The `threshold` must be zero or more.".into());
    }
    if !(5..=1440).contains(&rule.window_minutes) {
        return refuse("The `window_minutes` must be between 5 and 1440.".into());
    }
    if rule.minimum_sent < 0 {
        return refuse("The `minimum_sent` must be zero or more.".into());
    }
    if rule.emails.len() > MAX_EMAILS {
        return refuse(format!(
            "The `emails` accepts up to {MAX_EMAILS} addresses."
        ));
    }
    for email in &rule.emails {
        Mailbox::parse(email).map_err(|_| {
            ApiError::validation(format!("`{email}` in `emails` is not a valid address."))
        })?;
    }
    Ok(())
}

pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Rule> {
    let mut query = QueryBuilder::<Postgres>::new(RULES);
    query.push(" and id = ").push_bind(id).push(" for update");
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Alert rule"))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let rule = input.rule()?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let lock = format!("{}/{}/alert-rules", tenant.org_id, tenant.environment_id);
    advisory_lock(&mut tx, &lock).await?;
    let count: i64 = sqlx::query_scalar("select count(*) from alert_rules")
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_RULES {
        return Err(ApiError::validation(format!(
            "An environment can have up to {MAX_RULES} alert rules."
        )));
    }
    sqlx::query(
        "insert into alert_rules(id, org_id, environment_id, name, metric, threshold, window_minutes,
            minimum_sent, emails, enabled, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)",
    )
    .bind(rule.id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&rule.name)
    .bind(&rule.metric)
    .bind(rule.threshold)
    .bind(rule.window_minutes)
    .bind(rule.minimum_sent)
    .bind(&rule.emails)
    .bind(rule.enabled)
    .bind(rule.created_at)
    .execute(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "alert_rule.created", rule.id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(body(&rule)?)))
}

async fn list_rules(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(query)?;
    let mut query = QueryBuilder::<Postgres>::new(RULES);
    page.push(&mut query, "alert_rules");
    let mut tx = app.tenant(principal.tenant).await?;
    let rules: Vec<Rule> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let Listing { has_more, data, .. } = page.finish(rules);
    Ok(Json(Listing {
        object: "list",
        has_more,
        data: data.iter().map(body).collect::<Result<_>>()?,
    }))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rule = find(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(body(&rule)?))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Update>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let old = find(&mut tx, id).await?;
    let rule = Rule {
        name: input.name.unwrap_or(old.name),
        threshold: input.threshold.unwrap_or(old.threshold),
        window_minutes: input.window_minutes.unwrap_or(old.window_minutes),
        minimum_sent: input.minimum_sent.unwrap_or(old.minimum_sent),
        emails: input.emails.unwrap_or(old.emails),
        enabled: input.enabled.unwrap_or(old.enabled),
        ..old
    };
    check(&rule)?;
    sqlx::query(
        "update alert_rules set name = $2, threshold = $3, window_minutes = $4, minimum_sent = $5,
            emails = $6, enabled = $7, evaluated_at = null, updated_at = now() where id = $1",
    )
    .bind(id)
    .bind(&rule.name)
    .bind(rule.threshold)
    .bind(rule.window_minutes)
    .bind(rule.minimum_sent)
    .bind(&rule.emails)
    .bind(rule.enabled)
    .execute(&mut *tx)
    .await?;
    if !rule.enabled {
        close(&mut tx, id).await?;
    }
    audit::record(&mut tx, &principal, "alert_rule.updated", id).await?;
    tx.commit().await?;
    Ok(Json(body(&rule)?))
}

async fn close(tx: &mut Tx, rule_id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "update operation_alerts set resolved_at = now(), email_pending = false
         where rule_id = $1 and resolved_at is null",
    )
    .bind(rule_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    find(&mut tx, id).await?;
    close(&mut tx, id).await?;
    sqlx::query("delete from alert_rules where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, &principal, "alert_rule.deleted", id).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "alert_rule", "id": id, "deleted": true}),
    ))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum AlertStatus {
    Open,
    Resolved,
}

#[derive(Deserialize)]
struct Filter {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    status: Option<AlertStatus>,
    from: Option<String>,
    to: Option<String>,
    rule_id: Option<Uuid>,
    kind: Option<String>,
}

#[derive(sqlx::FromRow)]
struct AlertRow {
    id: Uuid,
    kind: String,
    message: String,
    resource_id: Uuid,
    rule_id: Option<Uuid>,
    details: Value,
    created_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
}

#[derive(Serialize)]
struct Alert {
    id: Uuid,
    kind: String,
    status: &'static str,
    message: String,
    resource_id: Uuid,
    rule_id: Option<Uuid>,
    details: Value,
    created_at: DateTime<Utc>,
    resolved_at: Option<DateTime<Utc>>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Alert>>> {
    let page = Page::try_from(PageQuery {
        limit: filter.limit,
        after: filter.after,
        before: filter.before,
    })?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select id, kind, message, resource_id, rule_id, details, created_at, resolved_at
         from operation_alerts where true",
    );
    match filter.status {
        Some(AlertStatus::Open) => query.push(" and resolved_at is null"),
        Some(AlertStatus::Resolved) => query.push(" and resolved_at is not null"),
        None => &mut query,
    };
    let (from, to) = range::window(filter.from.as_deref(), filter.to.as_deref())?;
    if let Some(from) = from {
        query.push(" and created_at >= ").push_bind(from);
    }
    if let Some(to) = to {
        query.push(" and created_at < ").push_bind(to);
    }
    if let Some(rule) = filter.rule_id {
        query.push(" and rule_id = ").push_bind(rule);
    }
    if let Some(kind) = &filter.kind {
        query.push(" and kind = ").push_bind(kind);
    }
    page.push(&mut query, "operation_alerts");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<AlertRow> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(|row| Alert {
        id: row.id,
        kind: row.kind,
        status: if row.resolved_at.is_some() {
            "resolved"
        } else {
            "open"
        },
        message: row.message,
        resource_id: row.resource_id,
        rule_id: row.rule_id,
        details: row.details,
        created_at: row.created_at,
        resolved_at: row.resolved_at,
    })))
}

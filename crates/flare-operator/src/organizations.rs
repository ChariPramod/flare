use crate::input::Place;
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    db::Tx,
    v1::{Numbered, NumberedQuery, Params},
};
use flare_identity::input::length;
use serde::{Deserialize, Serialize};
use sqlx::{
    Acquire, FromRow, Postgres,
    postgres::{PgArguments, PgRow},
    query::QueryAs,
};
use std::collections::HashMap;
use uuid::Uuid;

const QUERY_CANCELED: &str = "57014";
const MAX_SEARCH: usize = 120;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/operator/organizations", get(list))
        .route("/v1/operator/organizations/{org_id}", get(retrieve))
}

pub async fn read_only(app: &App) -> sqlx::Result<Tx> {
    let mut tx = app.db.begin().await?;
    sqlx::query("set transaction read only")
        .execute(&mut *tx)
        .await?;
    sqlx::query("set local statement_timeout = '10s'")
        .execute(&mut *tx)
        .await?;
    Ok(tx)
}

pub async fn in_time<T>(
    tx: &mut Tx,
    query: QueryAs<'_, Postgres, T, PgArguments>,
) -> sqlx::Result<Option<Vec<T>>>
where
    T: Send + Unpin + for<'r> FromRow<'r, PgRow>,
{
    let mut point = tx.begin().await?;
    sqlx::query("set local statement_timeout = '3s'")
        .execute(&mut *point)
        .await?;
    let found = query.fetch_all(&mut *point).await;
    point.rollback().await?;
    match found {
        Ok(rows) => Ok(Some(rows)),
        Err(error) if is_canceled(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

fn is_canceled(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code == QUERY_CANCELED)
}

pub fn search_pattern(value: &str) -> Result<String> {
    length("search", value, 0..=MAX_SEARCH)?;
    let mut pattern = String::from("%");
    for character in value.trim().chars() {
        if matches!(character, '\\' | '%' | '_') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    Ok(pattern)
}

#[derive(Debug, Serialize, FromRow)]
struct Organization {
    id: Uuid,
    name: String,
    slug: String,
    created_at: DateTime<Utc>,
    state: String,
    suspension_reason: Option<String>,
    daily_limit: i32,
    per_minute_limit: i32,
    transactional_approved: bool,
    marketing_approved: bool,
    verified_domains: i64,
    members: i64,
}

#[derive(Debug, Serialize)]
pub struct Usage {
    recipients_24h: Option<i64>,
    pub recipients_30d: Option<i64>,
    bounced_30d: Option<i64>,
    complained_30d: Option<i64>,
    pub bounce_rate: Option<f64>,
    pub complaint_rate: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct Summary {
    #[serde(flatten)]
    organization: Organization,
    #[serde(flatten)]
    usage: Usage,
}

async fn organizations(tx: &mut Tx, ids: &[Uuid]) -> sqlx::Result<Vec<Organization>> {
    sqlx::query_as(
        "select o.id, o.name, o.slug, o.created_at, p.state, p.suspension_reason, p.daily_limit,
            p.per_minute_limit, p.route_bindings ? 'transactional' as transactional_approved,
            p.marketing_enabled and p.route_bindings ? 'marketing' as marketing_approved,
            (select count(*) from domains d where d.org_id = o.id and d.status = 'verified'
                and d.deleted_at is null) as verified_domains,
            (select count(*) from memberships m where m.org_id = o.id) as members
         from unnest($1::uuid[]) with ordinality as wanted(id, position)
         join organizations o on o.id = wanted.id join sending_policies p on p.org_id = o.id
         order by wanted.position",
    )
    .bind(ids)
    .fetch_all(&mut **tx)
    .await
}

fn rate(count: Option<i64>, sent: Option<i64>) -> Option<f64> {
    match (count?, sent?) {
        (_, 0) => Some(0.0),
        (count, sent) => Some(count as f64 / sent as f64),
    }
}

type PerOrganization = HashMap<Uuid, (i64, i64)>;

pub struct Counts {
    sent: Option<PerOrganization>,
    feedback: Option<PerOrganization>,
}

impl Counts {
    pub async fn load(tx: &mut Tx, app: &App, ids: &[Uuid]) -> sqlx::Result<Self> {
        let sent = sqlx::query_as::<_, (Uuid, i64, i64)>(
            "select org_id, count(*) filter (where consumed_at > now() - interval '24 hours'), count(*)
             from sending_quota where org_id = any($1) and state = 'consumed'
                and consumed_at > now() - interval '30 days' group by org_id",
        )
        .bind(ids);
        let sent = in_time(tx, sent).await?.map(by_organization);
        let feedback = sqlx::query_as::<_, (Uuid, i64, i64)>(
            "select e.org_id,
                count(distinct (e.message_id, e.recipient)) filter (where e.type = 'bounced'),
                count(distinct (e.message_id, e.recipient)) filter (where e.type = 'complained')
             from delivery_events e
             join messages m on m.id = e.message_id and m.org_id = e.org_id and not m.sandbox
             where e.org_id = any($1) and e.type in ('bounced', 'complained')
                and e.created_at > now() - interval '30 days'
                and split_part(coalesce(e.recipient, ''), '@', 2) <> all($2)
             group by e.org_id",
        )
        .bind(ids)
        .bind(&app.config.test_domains);
        let feedback = in_time(tx, feedback).await?.map(by_organization);
        Ok(Self { sent, feedback })
    }

    pub fn of(&self, id: Uuid) -> Usage {
        let read = |counts: &Option<PerOrganization>| {
            counts
                .as_ref()
                .map(|counts| counts.get(&id).copied().unwrap_or_default())
                .unzip()
        };
        let (day, month) = read(&self.sent);
        let (bounced, complained) = read(&self.feedback);
        Usage {
            recipients_24h: day,
            recipients_30d: month,
            bounced_30d: bounced,
            complained_30d: complained,
            bounce_rate: rate(bounced, month),
            complaint_rate: rate(complained, month),
        }
    }
}

pub async fn summaries(tx: &mut Tx, ids: &[Uuid], counts: &Counts) -> sqlx::Result<Vec<Summary>> {
    Ok(organizations(tx, ids)
        .await?
        .into_iter()
        .map(|organization| Summary {
            usage: counts.of(organization.id),
            organization,
        })
        .collect())
}

fn by_organization(rows: Vec<(Uuid, i64, i64)>) -> PerOrganization {
    rows.into_iter()
        .map(|(id, first, second)| (id, (first, second)))
        .collect()
}

#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    q: String,
    page: Option<i64>,
    limit: Option<i64>,
}

#[derive(Serialize)]
struct Found {
    data: Vec<Summary>,
    total: i64,
    page: i64,
    limit: i64,
}

async fn list(State(app): State<App>, Params(query): Params<Search>) -> Result<Json<Found>> {
    let page = Numbered::try_from(NumberedQuery {
        page: query.page,
        limit: query.limit,
    })?;
    let pattern = search_pattern(&query.q)?;
    let mut tx = read_only(&app).await?;
    let total: i64 = sqlx::query_scalar(
        "select count(*) from organizations where name ilike $1 or slug ilike $1",
    )
    .bind(&pattern)
    .fetch_one(&mut *tx)
    .await?;
    let ids: Vec<Uuid> = sqlx::query_scalar(
        "select id from organizations where name ilike $1 or slug ilike $1
         order by lower(name), id limit $2 offset $3",
    )
    .bind(&pattern)
    .bind(page.limit)
    .bind(page.offset())
    .fetch_all(&mut *tx)
    .await?;
    let counts = Counts::load(&mut tx, &app, &ids).await?;
    Ok(Json(Found {
        data: summaries(&mut tx, &ids, &counts).await?,
        total,
        page: page.page,
        limit: page.limit,
    }))
}

#[derive(Serialize, FromRow)]
struct Member {
    id: Uuid,
    name: String,
    email: String,
    role: String,
    mfa_enabled: bool,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, FromRow)]
struct OpenInvite {
    id: Uuid,
    email: String,
    role: String,
    expires_at: DateTime<Utc>,
    expired: bool,
}

#[derive(Serialize, FromRow)]
struct Environment {
    id: Uuid,
    name: String,
    delivery_mode: String,
    redirect_to: Option<String>,
}

#[derive(Serialize, FromRow)]
struct Domain {
    id: Uuid,
    name: String,
    status: String,
    sending: bool,
    receiving: bool,
    checked_at: Option<DateTime<Utc>>,
    environment: String,
}

#[derive(Serialize, FromRow)]
struct Campaign {
    id: Uuid,
    name: String,
    status: String,
    environment: String,
    started_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    #[sqlx(skip)]
    #[serde(flatten)]
    results: Results,
}

#[derive(Clone, Default, Serialize)]
struct Results {
    recipients: Option<i64>,
    sent: Option<i64>,
    delivered: Option<i64>,
    opened: Option<i64>,
    bounced: Option<i64>,
    complained: Option<i64>,
}

#[derive(Serialize, FromRow)]
struct Failure {
    id: Uuid,
    subject: Option<String>,
    status: String,
    updated_at: DateTime<Utc>,
    environment: String,
    error: Option<String>,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    summary: Summary,
    member_list: Vec<Member>,
    invites: Vec<OpenInvite>,
    environments: Vec<Environment>,
    domains: Vec<Domain>,
    campaigns: Vec<Campaign>,
    failures: Option<Vec<Failure>>,
}

async fn retrieve(State(app): State<App>, Place(org_id): Place<Uuid>) -> Result<Json<Detail>> {
    let mut tx = read_only(&app).await?;
    let counts = Counts::load(&mut tx, &app, &[org_id]).await?;
    let summary = summaries(&mut tx, &[org_id], &counts)
        .await?
        .pop()
        .ok_or_else(|| ApiError::not_found("Organization"))?;
    let member_list = sqlx::query_as(
        "select u.id, u.name, u.email, m.role, u.mfa_secret is not null as mfa_enabled, m.created_at
         from memberships m join users u on u.id = m.user_id where m.org_id = $1 order by m.created_at",
    )
    .bind(org_id)
    .fetch_all(&mut *tx)
    .await?;
    let invites = sqlx::query_as(
        "select id, email, role, expires_at, expires_at <= now() as expired from invites
         where org_id = $1 and accepted_at is null order by created_at desc limit 20",
    )
    .bind(org_id)
    .fetch_all(&mut *tx)
    .await?;
    let environments = sqlx::query_as(
        "select e.id, e.name, coalesce(s.delivery_mode, $2) as delivery_mode, s.redirect_to
         from environments e
         left join environment_settings s on s.org_id = e.org_id and s.environment_id = e.id
         where e.org_id = $1 order by e.name",
    )
    .bind(org_id)
    .bind(app.config.default_delivery_mode.as_str())
    .fetch_all(&mut *tx)
    .await?;
    let domains = sqlx::query_as(
        "select d.id, d.name, d.status, d.sending, d.receiving, d.checked_at, e.name as environment
         from domains d join environments e on e.id = d.environment_id and e.org_id = d.org_id
         where d.org_id = $1 and d.deleted_at is null order by d.name, e.name",
    )
    .bind(org_id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(Detail {
        campaigns: campaigns(&mut tx, org_id).await?,
        failures: failures(&mut tx, org_id).await?,
        summary,
        member_list,
        invites,
        environments,
        domains,
    }))
}

async fn campaigns(tx: &mut Tx, org_id: Uuid) -> sqlx::Result<Vec<Campaign>> {
    let mut campaigns: Vec<Campaign> = sqlx::query_as(
        "select b.id, b.name, b.status, e.name as environment, b.started_at, b.created_at
         from broadcasts b join environments e on e.id = b.environment_id and e.org_id = b.org_id
         where b.org_id = $1 order by b.created_at desc limit 10",
    )
    .bind(org_id)
    .fetch_all(&mut **tx)
    .await?;
    let ids: Vec<Uuid> = campaigns.iter().map(|campaign| campaign.id).collect();
    let results = sqlx::query_as::<_, (Uuid, i64, i64, i64, i64, i64, i64)>(
        "select b.id, count(r.address), count(r.sent_at),
            count(*) filter (where mail_delivered(r.sent_at, r.delivered_at, r.bounced_at)),
            count(r.opened_at), count(r.bounced_at), count(r.complained_at)
         from broadcasts b
         left join messages m on m.org_id = b.org_id and m.environment_id = b.environment_id
            and m.broadcast_id = b.id
         left join message_recipients r on r.org_id = m.org_id
            and r.environment_id = m.environment_id and r.message_id = m.id
         where b.org_id = $1 and b.id = any($2) group by b.id",
    )
    .bind(org_id)
    .bind(ids);
    for (id, recipients, sent, delivered, opened, bounced, complained) in
        in_time(tx, results).await?.unwrap_or_default()
    {
        if let Some(campaign) = campaigns.iter_mut().find(|campaign| campaign.id == id) {
            campaign.results = Results {
                recipients: Some(recipients),
                sent: Some(sent),
                delivered: Some(delivered),
                opened: Some(opened),
                bounced: Some(bounced),
                complained: Some(complained),
            };
        }
    }
    Ok(campaigns)
}

async fn failures(tx: &mut Tx, org_id: Uuid) -> sqlx::Result<Option<Vec<Failure>>> {
    let failures = sqlx::query_as(
        "select m.id, coalesce(m.subject, m.request->>'subject') as subject, m.status, m.updated_at,
            e.name as environment, coalesce(m.error, (select r.error from message_recipients r
                where r.org_id = m.org_id and r.environment_id = m.environment_id
                    and r.message_id = m.id and r.error is not null limit 1)) as error
         from messages m join environments e on e.id = m.environment_id and e.org_id = m.org_id
         where m.org_id = $1 and m.status in ('failed', 'bounced', 'complained')
            and m.created_at > now() - interval '30 days'
         order by m.created_at desc limit 20",
    )
    .bind(org_id);
    in_time(tx, failures).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_are_literal() {
        assert_eq!(search_pattern("  50%_a\\b ").unwrap(), "%50\\%\\_a\\\\b%");
        assert_eq!(search_pattern("").unwrap(), "%%");
        assert!(search_pattern(&"x".repeat(121)).is_err());
        assert!(search_pattern("a\0b").is_err());
    }

    #[test]
    fn rates_need_both_counts() {
        assert_eq!(rate(Some(1), Some(4)), Some(0.25));
        assert_eq!(rate(Some(1), Some(0)), Some(0.0));
        assert_eq!(rate(None, Some(4)), None);
        assert_eq!(rate(Some(1), None), None);
    }
}

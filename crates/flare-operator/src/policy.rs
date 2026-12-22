use crate::{
    guard::{Operator, Record},
    input::{Place, reason, required, revision, within},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    db::{Tx, advisory_lock},
    input::given,
    v1::Body,
};
use flare_delivery::{feedback::EMAILED_SOURCES, request::TrafficClass};
use flare_identity::input::{email, length};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{FromRow, PgConnection, types::Json as Stored};
use std::collections::HashMap;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/operator/sending-policies", get(list))
        .route(
            "/v1/operator/sending-policies/{org_id}",
            get(retrieve).patch(update),
        )
        .route("/v1/operator/sending-policies/{org_id}/audit", get(audit))
        .route(
            "/v1/operator/sending-policies/{org_id}/restore-suppression",
            post(restore_suppression),
        )
        .route(
            "/v1/operator/organizations/{org_id}/credentials/{key_id}",
            patch(update_credential),
        )
}

#[derive(Debug, Serialize, FromRow)]
struct Policy {
    org_id: Uuid,
    name: String,
    state: String,
    revision: i32,
    daily_limit: i32,
    per_minute_limit: i32,
    complaint_threshold: i32,
    hard_bounce_rate: f64,
    hard_bounce_min: i32,
    marketing_enabled: bool,
    default_traffic_class: Option<String>,
    trust_tier: String,
    route_bindings: Value,
    suspension_reason: Option<String>,
    reviewed_at: Option<DateTime<Utc>>,
    feedback_reviewed_at: Option<DateTime<Utc>>,
    updated_at: DateTime<Utc>,
    #[sqlx(json)]
    usage: Value,
    #[sqlx(skip)]
    feedback: Feedback,
}

#[derive(Clone, Debug, Default, Serialize, FromRow)]
struct Feedback {
    recipients_24h: i64,
    hard_bounces: i64,
    complaints: i64,
    unknown: i64,
    unreviewed_complaints: i64,
    unreviewed_hard_bounces: i64,
    latest_at: Option<DateTime<Utc>>,
}

#[derive(FromRow)]
struct Reported {
    org_id: Uuid,
    #[sqlx(flatten)]
    feedback: Feedback,
}

async fn feedback(
    db: &mut PgConnection,
    app: &App,
    organizations: &[Uuid],
) -> sqlx::Result<HashMap<Uuid, Feedback>> {
    let reported: Vec<Reported> = sqlx::query_as(
        "with events as (
            select e.org_id, e.message_id, e.recipient, e.type, e.created_at,
                case when e.type = 'complained' then 'complaint'
                    else e.data->>'classification' end as classification
            from delivery_events e join messages m on m.id = e.message_id and m.org_id = e.org_id
                and m.environment_id = e.environment_id
            where e.org_id = any($1) and not m.sandbox and e.type in ('bounced', 'complained')
                and e.created_at > now() - interval '24 hours' and e.source <> all($2)
                and split_part(coalesce(e.recipient, ''), '@', 2) <> all($3)
         ), observed as (
            select org_id, message_id, recipient, type, classification,
                min(created_at) as first_at, max(created_at) as latest_at
            from events group by 1, 2, 3, 4, 5
         ), recent as (
            select o.*, o.type = 'bounced' and o.classification = 'hard_bounce'
                    and exists (select 1 from sending_quota q where q.org_id = o.org_id
                        and q.message_id = o.message_id and q.recipient = o.recipient
                        and q.consumed_at > now() - interval '24 hours') as is_hard_bounce,
                o.first_at > coalesce(p.feedback_reviewed_at, '-infinity') as is_new
            from observed o join sending_policies p on p.org_id = o.org_id
            where not exists (select 1 from delivery_events old where old.org_id = o.org_id
                and old.message_id = o.message_id and old.type = o.type
                and old.recipient is not distinct from o.recipient and old.source <> all($2)
                and (old.type = 'complained'
                    or old.data->>'classification' is not distinct from o.classification)
                and old.created_at <= now() - interval '24 hours')
         )
         select wanted.org_id,
            (select count(*) from sending_quota q where q.org_id = wanted.org_id
                and q.consumed_at > now() - interval '24 hours') as recipients_24h,
            count(*) filter (where is_hard_bounce) as hard_bounces,
            count(*) filter (where type = 'complained') as complaints,
            count(*) filter (where type = 'bounced'
                and coalesce(classification, 'unknown') = 'unknown') as unknown,
            count(*) filter (where type = 'complained' and is_new) as unreviewed_complaints,
            count(*) filter (where is_hard_bounce and is_new) as unreviewed_hard_bounces,
            max(latest_at) as latest_at
         from unnest($1::uuid[]) as wanted(org_id) left join recent r on r.org_id = wanted.org_id
         group by wanted.org_id",
    )
    .bind(organizations)
    .bind(&EMAILED_SOURCES[..])
    .bind(&app.config.test_domains)
    .fetch_all(db)
    .await?;
    Ok(reported
        .into_iter()
        .map(|reported| (reported.org_id, reported.feedback))
        .collect())
}

async fn load(app: &App, organizations: &[Uuid]) -> Result<Vec<Policy>> {
    let mut db = app.db.acquire().await?;
    let mut policies: Vec<Policy> = sqlx::query_as(
        "select p.org_id, o.name, p.state, p.revision, p.daily_limit, p.per_minute_limit,
            p.complaint_threshold, p.hard_bounce_rate::float8 as hard_bounce_rate, p.hard_bounce_min,
            p.marketing_enabled, p.default_traffic_class, p.trust_tier, p.route_bindings,
            p.suspension_reason, p.reviewed_at, p.feedback_reviewed_at, p.updated_at,
            (select json_build_object('reserved', count(*) filter (where q.state = 'reserved'),
                'sent_24h', count(*) filter (where q.state = 'consumed'
                    and q.consumed_at > now() - interval '24 hours'))
             from sending_quota q where q.org_id = p.org_id and (q.state = 'reserved'
                or (q.state = 'consumed' and q.consumed_at > now() - interval '24 hours'))) as usage
         from unnest($1::uuid[]) with ordinality as wanted(id, position)
         join sending_policies p on p.org_id = wanted.id join organizations o on o.id = p.org_id
         order by wanted.position",
    )
    .bind(organizations)
    .fetch_all(&mut *db)
    .await?;
    let mut reported = feedback(&mut db, app, organizations).await?;
    for policy in &mut policies {
        policy.feedback = reported.remove(&policy.org_id).unwrap_or_default();
    }
    Ok(policies)
}

async fn one(app: &App, org_id: Uuid) -> Result<Json<Policy>> {
    load(app, &[org_id])
        .await?
        .pop()
        .map(Json)
        .ok_or_else(no_organization)
}

fn no_organization() -> ApiError {
    ApiError::not_found("Organization").code("organization_not_found")
}

async fn list(State(app): State<App>) -> Result<Json<Vec<Policy>>> {
    let organizations: Vec<Uuid> = sqlx::query_scalar(
        "select org_id from sending_policies order by updated_at desc, org_id limit 100",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(load(&app, &organizations).await?))
}

async fn retrieve(State(app): State<App>, Place(org_id): Place<Uuid>) -> Result<Json<Policy>> {
    one(&app, org_id).await
}

#[derive(Serialize, FromRow)]
struct Entry {
    id: Uuid,
    actor_id: String,
    actor_email: Option<String>,
    action: String,
    resource_id: Option<String>,
    metadata: Value,
    created_at: DateTime<Utc>,
}

async fn audit(State(app): State<App>, Place(org_id): Place<Uuid>) -> Result<Json<Vec<Entry>>> {
    let entries = sqlx::query_as(
        "select a.id, a.actor_id, u.email as actor_email, a.action, a.resource_id, a.metadata, a.created_at
         from audit_logs a left join users u on u.id::text = a.actor_id
         where a.org_id = $1 and a.action like 'operator.%' order by a.created_at desc, a.id limit 100",
    )
    .bind(org_id)
    .fetch_all(&app.db)
    .await?;
    Ok(Json(entries))
}

#[derive(FromRow)]
pub struct Current {
    state: String,
    marketing_enabled: bool,
    default_traffic_class: Option<String>,
    trust_tier: String,
    route_bindings: Stored<Bindings>,
    row: Value,
}

pub async fn lock(tx: &mut Tx, org_id: Uuid, expected_revision: i32) -> Result<Current> {
    advisory_lock(tx, &format!("{org_id}/sending-policy")).await?;
    let found: Option<(i32,)> =
        sqlx::query_as("select revision from sending_policies where org_id = $1 for update")
            .bind(org_id)
            .fetch_optional(&mut **tx)
            .await?;
    let (revision,) = found.ok_or_else(no_organization)?;
    if revision != expected_revision {
        return Err(ApiError::conflict(
            "policy_revision_conflict",
            "Sending policy changed; refresh before editing",
        )
        .code("policy_revision_conflict")
        .hint(format!("The current revision is {revision}.")));
    }
    Ok(sqlx::query_as(
        "select state, marketing_enabled, default_traffic_class, trust_tier, route_bindings,
            to_jsonb(p) || jsonb_build_object('hard_bounce_rate', hard_bounce_rate::text) as row
         from sending_policies p where org_id = $1",
    )
    .bind(org_id)
    .fetch_one(&mut **tx)
    .await?)
}

pub async fn bump(tx: &mut Tx, org_id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "update sending_policies set revision = revision + 1, updated_at = now() where org_id = $1",
    )
    .bind(org_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn retry_held(tx: &mut Tx, org_id: Uuid, domain_id: Option<Uuid>) -> sqlx::Result<()> {
    sqlx::query(
        "update messages set next_attempt_at = now()
         where org_id = $1 and ($2::uuid is null or domain_id = $2) and status = 'held'
            and claim_id is null",
    )
    .bind(org_id)
    .bind(domain_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Decision {
    PendingReview,
    Approved,
    Suspended,
}

impl Decision {
    fn as_str(self) -> &'static str {
        match self {
            Self::PendingReview => "pending_review",
            Self::Approved => "approved",
            Self::Suspended => "suspended",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tier {
    Customer,
    Pareto,
}

impl Tier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Customer => "customer",
            Self::Pareto => "pareto",
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Binding {
    id: Uuid,
    revision: i32,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Bindings {
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    transactional: Option<Binding>,
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    marketing: Option<Binding>,
    #[serde(
        default,
        deserialize_with = "given",
        skip_serializing_if = "Option::is_none"
    )]
    critical: Option<Binding>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    expected_revision: i32,
    reason: String,
    #[serde(default, deserialize_with = "given")]
    state: Option<Decision>,
    #[serde(default, deserialize_with = "given")]
    daily_limit: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    per_minute_limit: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    complaint_threshold: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    hard_bounce_rate: Option<f64>,
    #[serde(default, deserialize_with = "given")]
    hard_bounce_min: Option<i32>,
    #[serde(default, deserialize_with = "given")]
    marketing_enabled: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    default_traffic_class: Option<Option<TrafficClass>>,
    #[serde(default, deserialize_with = "given")]
    trust_tier: Option<Tier>,
    #[serde(default, deserialize_with = "given")]
    route_bindings: Option<Bindings>,
}

impl Update {
    fn check(&self) -> Result<()> {
        revision(self.expected_revision)?;
        within("daily_limit", self.daily_limit, 1..=1_000_000)?;
        within("per_minute_limit", self.per_minute_limit, 1..=10_000)?;
        within("complaint_threshold", self.complaint_threshold, 1..=100)?;
        within("hard_bounce_rate", self.hard_bounce_rate, 0.0..=1.0)?;
        within("hard_bounce_min", self.hard_bounce_min, 1..=10_000)?;
        let bindings = self.route_bindings.unwrap_or_default();
        for (_, binding) in bindings.all() {
            within("revision", Some(binding.revision), 1..=i32::MAX)?;
        }
        Ok(())
    }
}

impl Bindings {
    fn all(&self) -> Vec<(&'static str, Binding)> {
        [
            ("transactional", self.transactional),
            ("marketing", self.marketing),
            ("critical", self.critical),
        ]
        .into_iter()
        .filter_map(|(purpose, binding)| Some((purpose, binding?)))
        .collect()
    }

    async fn check(&self, tx: &mut Tx, tier: &str) -> Result<()> {
        sqlx::query(
            "select pg_advisory_xact_lock_shared(hashtextextended('mail-route-registry', 0))",
        )
        .execute(&mut **tx)
        .await?;
        for (purpose, binding) in self.all() {
            let class = match purpose {
                "marketing" => "marketing",
                _ => "transactional",
            };
            let usable: bool = sqlx::query_scalar(
                "select exists(select 1 from mail_routes where id = $1 and revision = $2
                    and disabled_at is null and verified_at is not null and trust_tier = $3
                    and traffic_class = $4 and critical = $5)",
            )
            .bind(binding.id)
            .bind(binding.revision)
            .bind(tier)
            .bind(class)
            .bind(purpose == "critical")
            .fetch_one(&mut **tx)
            .await?;
            if !usable {
                return Err(refused(
                    "route_binding_invalid",
                    "Route binding must reference an active verified revision within the approved purpose and trust boundary",
                )
                .code("route_binding_invalid")
                .hint(format!("Check the `{purpose}` binding.")));
            }
        }
        Ok(())
    }
}

fn refused(name: &'static str, message: &str) -> ApiError {
    ApiError::new(StatusCode::UNPROCESSABLE_ENTITY, name, message)
}

fn needs_marketing_approval() -> ApiError {
    refused(
        "marketing_not_approved",
        "Marketing sending requires explicit approval",
    )
}

async fn update(
    State(app): State<App>,
    operator: Operator,
    Place(org_id): Place<Uuid>,
    Body(input): Body<Update>,
) -> Result<Json<Policy>> {
    let reason = reason(&input.reason)?;
    input.check()?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    let before = lock(tx, org_id, input.expected_revision).await?;
    let state = input
        .state
        .map_or(before.state.as_str(), |state| state.as_str());
    let marketing_enabled = input.marketing_enabled.unwrap_or(before.marketing_enabled);
    let class = match input.default_traffic_class {
        Some(class) => class.map(TrafficClass::as_str),
        None => before.default_traffic_class.as_deref(),
    };
    let tier = input
        .trust_tier
        .map_or(before.trust_tier.as_str(), |tier| tier.as_str());
    let bindings = input.route_bindings.unwrap_or(before.route_bindings.0);
    if class == Some("marketing") && !marketing_enabled {
        return Err(needs_marketing_approval());
    }
    if tier != "pareto" && bindings.critical.is_some() {
        return Err(refused(
            "critical_not_authorized",
            "Critical routing requires Pareto authorization",
        ));
    }
    if input.route_bindings.is_some() || input.trust_tier.is_some() {
        bindings.check(tx, tier).await?;
    }
    let resuming = before.state == "suspended" && state == "approved";
    let reviewed = match resuming {
        true => feedback(tx, &app, &[org_id]).await?.remove(&org_id),
        false => None,
    };
    let new_reason = input.state.is_some() || before.state != "suspended";
    let after: Value = sqlx::query_scalar(
        "update sending_policies p set state = $2, daily_limit = coalesce($3, daily_limit),
            per_minute_limit = coalesce($4, per_minute_limit),
            complaint_threshold = coalesce($5, complaint_threshold),
            hard_bounce_rate = coalesce($6::float8::numeric, hard_bounce_rate),
            hard_bounce_min = coalesce($7, hard_bounce_min), marketing_enabled = $8,
            default_traffic_class = $9, trust_tier = $10, route_bindings = $11,
            feedback_reviewed_at = case when $12 then clock_timestamp() else feedback_reviewed_at end,
            suspension_reason = case when $2 <> 'suspended' then null when $13 then $14
                else suspension_reason end,
            revision = revision + 1, reviewed_at = now(), updated_at = now()
         where org_id = $1 returning to_jsonb(p) || jsonb_build_object('hard_bounce_rate', hard_bounce_rate::text)",
    )
    .bind(org_id)
    .bind(state)
    .bind(input.daily_limit)
    .bind(input.per_minute_limit)
    .bind(input.complaint_threshold)
    .bind(input.hard_bounce_rate)
    .bind(input.hard_bounce_min)
    .bind(marketing_enabled)
    .bind(class)
    .bind(tier)
    .bind(Stored(bindings))
    .bind(resuming)
    .bind(new_reason)
    .bind(&reason)
    .fetch_one(&mut **tx)
    .await?;
    retry_held(tx, org_id, None).await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.sending_policy.updated",
            metadata: json!({"reason": reason, "before": before.row, "reviewed_feedback": reviewed,
                "after": after}),
        })
        .await?;
    app.mail_ready.notify_waiters();
    one(&app, org_id).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    expected_revision: i32,
    reason: String,
    #[serde(deserialize_with = "required")]
    traffic_class: Option<TrafficClass>,
    critical_sending: bool,
}

async fn update_credential(
    State(app): State<App>,
    operator: Operator,
    Place((org_id, key_id)): Place<(Uuid, Uuid)>,
    Body(input): Body<Credential>,
) -> Result<Json<Policy>> {
    let reason = reason(&input.reason)?;
    revision(input.expected_revision)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    let policy = lock(tx, org_id, input.expected_revision).await?;
    if input.critical_sending
        && (policy.trust_tier != "pareto"
            || input.traffic_class != Some(TrafficClass::Transactional))
    {
        return Err(refused(
            "critical_not_authorized",
            "Critical sending requires Pareto transactional authorization",
        ));
    }
    if input.traffic_class == Some(TrafficClass::Marketing) && !policy.marketing_enabled {
        return Err(needs_marketing_approval());
    }
    let before: Value = sqlx::query_scalar(
        "select jsonb_build_object('id', id, 'mail_traffic_class', mail_traffic_class,
            'critical_sending', critical_sending)
         from api_keys where org_id = $1 and id = $2 and revoked_at is null for update",
    )
    .bind(org_id)
    .bind(key_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Active credential"))?;
    sqlx::query(
        "update api_keys set mail_traffic_class = $3, critical_sending = $4
         where org_id = $1 and id = $2",
    )
    .bind(org_id)
    .bind(key_id)
    .bind(input.traffic_class.map(TrafficClass::as_str))
    .bind(input.critical_sending)
    .execute(&mut **tx)
    .await?;
    bump(tx, org_id).await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.credential.updated",
            metadata: json!({"reason": reason, "expected_revision": input.expected_revision,
                "key_id": key_id, "traffic_class": input.traffic_class,
                "critical_sending": input.critical_sending, "before": before}),
        })
        .await?;
    one(&app, org_id).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Restore {
    email: String,
    reason: String,
    expected_revision: i32,
}

async fn restore_suppression(
    State(app): State<App>,
    operator: Operator,
    Place(org_id): Place<Uuid>,
    Body(input): Body<Restore>,
) -> Result<(StatusCode, Json<Value>)> {
    length("email", &input.email, 1..=320)?;
    let address = email(&input.email)?;
    let reason = reason(&input.reason)?;
    revision(input.expected_revision)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    lock(tx, org_id, input.expected_revision).await?;
    advisory_lock(tx, &format!("{org_id}/{address}/suppression")).await?;
    let previous: Value = sqlx::query_scalar(
        "delete from suppressions s where org_id = $1 and address = $2 returning to_jsonb(s)",
    )
    .bind(org_id)
    .bind(&address)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Suppression"))?;
    bump(tx, org_id).await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.suppression.restored",
            metadata: json!({"email": address, "reason": reason,
                "expected_revision": input.expected_revision, "previous": previous}),
        })
        .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"email": address, "restored": true})),
    ))
}

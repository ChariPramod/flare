use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Principal, Result};
use flare_delivery::feedback::EMAILED_SOURCES;
use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

const MAX_ATTACHMENTS: usize = 50;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/email-capabilities", get(capabilities))
        .route("/v1/sending-policy", get(policy))
}

#[derive(Serialize)]
struct Capabilities {
    attachment_max_bytes: usize,
    attachment_max_count: usize,
    mime_max_bytes: usize,
}

async fn capabilities(State(app): State<App>, _: Principal) -> Json<Capabilities> {
    Json(Capabilities {
        attachment_max_bytes: app.config.attachment_max_bytes,
        attachment_max_count: MAX_ATTACHMENTS,
        mime_max_bytes: app.config.mime_max_bytes,
    })
}

#[derive(Serialize, sqlx::FromRow)]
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
    updated_at: DateTime<Utc>,
    #[sqlx(skip)]
    usage: Usage,
    #[sqlx(skip)]
    feedback: Feedback,
}

#[derive(Default, Serialize, sqlx::FromRow)]
struct Usage {
    reserved: i64,
    sent_24h: i64,
}

#[derive(Default, Serialize, sqlx::FromRow)]
struct Feedback {
    recipients_24h: i64,
    hard_bounces: i64,
    complaints: i64,
    unknown: i64,
    latest_at: Option<DateTime<Utc>>,
}

async fn policy(State(app): State<App>, principal: Principal) -> Result<Json<Policy>> {
    let org_id = principal.tenant.org_id;
    let mut db = app.db.acquire().await?;
    let mut policy: Policy = sqlx::query_as(
        "select p.org_id, o.name, p.state, p.revision, p.daily_limit, p.per_minute_limit, p.complaint_threshold,
            p.hard_bounce_rate::float8 as hard_bounce_rate, p.hard_bounce_min, p.marketing_enabled,
            p.default_traffic_class, p.trust_tier, p.route_bindings, p.suspension_reason, p.reviewed_at, p.updated_at
         from sending_policies p join organizations o on o.id = p.org_id where p.org_id = $1",
    )
    .bind(org_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(|| ApiError::not_found("Organization"))?;
    policy.usage = sqlx::query_as(
        "select count(*) filter (where state = 'reserved') as reserved,
            count(*) filter (where state = 'consumed' and consumed_at > now() - interval '24 hours') as sent_24h
         from sending_quota where org_id = $1",
    )
    .bind(org_id)
    .fetch_one(&mut *db)
    .await?;
    policy.feedback = sqlx::query_as(
        "with observed as (
            select e.message_id, e.recipient, e.type,
                case when e.type = 'complained' then 'complaint' else e.data->>'classification' end as classification,
                min(e.created_at) as first_at, max(e.created_at) as latest_at
            from delivery_events e join messages m on m.id = e.message_id and m.org_id = e.org_id
                and m.environment_id = e.environment_id
            where e.org_id = $1 and not m.sandbox and e.type in ('bounced', 'complained')
                and e.source <> all($2) and split_part(coalesce(e.recipient, ''), '@', 2) <> all($3)
            group by 1, 2, 3, 4
         ), recent as (
            select o.*, exists (select 1 from sending_quota q where q.org_id = $1 and q.message_id = o.message_id
                and q.recipient = o.recipient and q.consumed_at > now() - interval '24 hours') as is_recent
            from observed o where first_at > now() - interval '24 hours'
         )
         select (select count(*) from sending_quota where org_id = $1
                and consumed_at > now() - interval '24 hours') as recipients_24h,
            count(*) filter (where type = 'bounced' and classification = 'hard_bounce' and is_recent) as hard_bounces,
            count(*) filter (where type = 'complained') as complaints,
            count(*) filter (where type = 'bounced' and coalesce(classification, 'unknown') = 'unknown') as unknown,
            max(latest_at) as latest_at
         from recent",
    )
    .bind(org_id)
    .bind(&EMAILED_SOURCES[..])
    .bind(&app.config.test_domains)
    .fetch_one(&mut *db)
    .await?;
    Ok(Json(policy))
}

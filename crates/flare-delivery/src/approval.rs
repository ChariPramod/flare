use crate::{
    request::TrafficClass,
    transports::{Identity, Settings, Transports},
};
use anyhow::{Context, Result, bail, ensure};
use chrono::{DateTime, Utc};
use flare_core::{
    App,
    db::{Tx, advisory_lock},
    http::is_public,
};
use serde_json::{Value, json};
use std::net::IpAddr;
use uuid::Uuid;

const ACTOR: &str = "flare-server approve";
const MIN_EVIDENCE: usize = 10;
const DAILY_LIMITS: std::ops::RangeInclusive<i32> = 1..=1_000_000;
const MINUTE_LIMITS: std::ops::RangeInclusive<i32> = 1..=10_000;

pub struct Approval {
    pub organization: String,
    pub traffic_class: TrafficClass,
    pub transports: Vec<String>,
    pub ips: Vec<IpAddr>,
    pub evidence: String,
    pub daily_limit: Option<i32>,
    pub per_minute_limit: Option<i32>,
}

#[derive(Debug)]
pub struct Approved {
    pub route_id: Uuid,
    pub route_revision: i32,
    pub transports: Vec<String>,
    pub ips: Vec<String>,
    pub daily_limit: i32,
    pub per_minute_limit: i32,
}

struct Plan {
    class: &'static str,
    trust_tier: String,
    instances: Vec<Identity>,
    ips: Vec<String>,
}

#[derive(sqlx::FromRow)]
struct Policy {
    org_id: Uuid,
    state: String,
    trust_tier: String,
    daily_limit: i32,
    per_minute_limit: i32,
    suspension_reason: Option<String>,
}

#[derive(sqlx::FromRow)]
struct Route {
    id: Uuid,
    revision: i32,
    traffic_class: String,
    trust_tier: String,
    critical: bool,
    physical_ips: Value,
    instance_snapshot: Value,
    verified_at: Option<DateTime<Utc>>,
    disabled_at: Option<DateTime<Utc>>,
}

impl Route {
    fn has_purpose_of(&self, plan: &Plan) -> bool {
        self.traffic_class == plan.class && self.trust_tier == plan.trust_tier && !self.critical
    }

    fn matches(&self, plan: &Plan) -> bool {
        self.has_purpose_of(plan)
            && self.verified_at.is_some()
            && self.disabled_at.is_none()
            && self.physical_ips == json!(plan.ips)
            && self.instance_snapshot == json!(plan.instances)
    }

    fn overlaps(&self, plan: &Plan) -> Result<bool> {
        let ips: Vec<String> = serde_json::from_value(self.physical_ips.clone())?;
        let instances: Vec<Identity> = serde_json::from_value(self.instance_snapshot.clone())?;
        let pool = |instance: &Identity| {
            (
                instance.kind.clone(),
                instance.server_id.clone(),
                instance.pool_id.clone(),
            )
        };
        Ok(ips.iter().any(|ip| plan.ips.contains(ip))
            || instances.iter().any(|known| {
                plan.instances
                    .iter()
                    .any(|planned| pool(planned) == pool(known))
            }))
    }
}

fn check(approval: &Approval) -> Result<()> {
    ensure!(
        approval.evidence.trim().chars().count() >= MIN_EVIDENCE,
        "Say in at least {MIN_EVIDENCE} characters how you checked the sending addresses"
    );
    ensure!(
        approval
            .daily_limit
            .is_none_or(|limit| DAILY_LIMITS.contains(&limit)),
        "The daily limit must be between 1 and 1,000,000 recipients"
    );
    ensure!(
        approval
            .per_minute_limit
            .is_none_or(|limit| MINUTE_LIMITS.contains(&limit)),
        "The limit per minute must be between 1 and 10,000 recipients"
    );
    Ok(())
}

fn plan(app: &App, approval: &Approval, trust_tier: String) -> Result<Plan> {
    let transports = Transports::from_config(&app.config)?;
    let mut ids = approval.transports.clone();
    if ids.is_empty() {
        ids = transports.ids();
    }
    ensure!(
        !ids.is_empty(),
        "No transport is configured. Set MAIL_TRANSPORTS first"
    );
    let mut ips = approval.ips.clone();
    let mut instances: Vec<Identity> = Vec::new();
    for id in &ids {
        let instance = transports
            .find(id)
            .with_context(|| format!("MAIL_TRANSPORTS has no transport named `{id}`"))?;
        ensure!(
            instances.iter().all(|known| known.id != *id),
            "The transport `{id}` is listed twice"
        );
        if let Settings::Direct(direct) = &instance.settings {
            ips.extend(&direct.source_ips);
        }
        instances.push(instance.identity.clone());
    }
    ensure!(
        !ips.is_empty(),
        "Name the public addresses that these transports send from with `--ip`"
    );
    if let Some(private) = ips.iter().find(|ip| !is_public(**ip)) {
        bail!("{private} is not a public address");
    }
    let mut ips: Vec<String> = ips.iter().map(|ip| ip.to_canonical().to_string()).collect();
    ips.sort();
    ips.dedup();
    Ok(Plan {
        class: approval.traffic_class.as_str(),
        trust_tier,
        instances,
        ips,
    })
}

async fn load_policy(tx: &mut Tx, slug: &str) -> Result<Policy> {
    let org_id: Uuid = sqlx::query_scalar("select id from organizations where slug = $1")
        .bind(slug)
        .fetch_optional(&mut **tx)
        .await?
        .with_context(|| format!("There is no organization with the slug `{slug}`"))?;
    advisory_lock(tx, &format!("{org_id}/sending-policy")).await?;
    sqlx::query_as(
        "select org_id, state, trust_tier, daily_limit, per_minute_limit, suspension_reason
         from sending_policies where org_id = $1 for update",
    )
    .bind(org_id)
    .fetch_optional(&mut **tx)
    .await?
    .context("The organization has no sending policy")
}

async fn find_or_create_route(tx: &mut Tx, plan: &Plan, evidence: &str) -> Result<(Uuid, i32)> {
    advisory_lock(tx, "mail-route-registry").await?;
    let routes: Vec<Route> = sqlx::query_as(
        "select id, revision, traffic_class, trust_tier, critical, physical_ips, instance_snapshot,
            verified_at, disabled_at
         from mail_routes order by created_at",
    )
    .fetch_all(&mut **tx)
    .await?;
    if let Some(route) = routes.iter().find(|route| route.matches(plan)) {
        return Ok((route.id, route.revision));
    }
    for route in &routes {
        ensure!(
            route.has_purpose_of(plan) || !route.overlaps(plan)?,
            "Route {} already uses these addresses or this server pool for {} mail. \
             Keep transactional and marketing mail on separate addresses and pools",
            route.id,
            route.traffic_class
        );
    }
    let ids: Vec<&str> = plan
        .instances
        .iter()
        .map(|instance| instance.id.as_str())
        .collect();
    let route_id = Uuid::new_v4();
    sqlx::query(
        "insert into mail_routes(id, revision, name, traffic_class, trust_tier, transport_instances,
            instance_snapshot, physical_ips, proof_reference, verified_at, created_by)
         values ($1, 1, $2, $3, $4, $5, $6, $7, $8, now(), $9)",
    )
    .bind(route_id)
    .bind(format!("{} via {}", plan.class, ids.join(", ")))
    .bind(plan.class)
    .bind(&plan.trust_tier)
    .bind(json!(ids))
    .bind(json!(plan.instances))
    .bind(json!(plan.ips))
    .bind(evidence)
    .bind(ACTOR)
    .execute(&mut **tx)
    .await?;
    Ok((route_id, 1))
}

pub async fn approve(app: &App, approval: &Approval) -> Result<Approved> {
    check(approval)?;
    let evidence = approval.evidence.trim();
    let mut tx = app.db.begin().await?;
    let policy = load_policy(&mut tx, &approval.organization).await?;
    if policy.state == "suspended" {
        bail!(
            "Sending is suspended for this organization ({}). Review the bounces and complaints, \
             then resume it in the operator dashboard",
            policy.suspension_reason.as_deref().unwrap_or("no reason")
        );
    }
    let plan = plan(app, approval, policy.trust_tier)?;
    let (route_id, route_revision) = find_or_create_route(&mut tx, &plan, evidence).await?;
    let daily_limit = approval.daily_limit.unwrap_or(policy.daily_limit);
    let per_minute_limit = approval.per_minute_limit.unwrap_or(policy.per_minute_limit);
    sqlx::query(
        "update sending_policies set state = 'approved', revision = revision + 1,
            daily_limit = $2, per_minute_limit = $3,
            marketing_enabled = marketing_enabled or $4 = 'marketing',
            default_traffic_class = coalesce(default_traffic_class, $4),
            route_bindings = route_bindings || jsonb_build_object($4, $5::jsonb),
            reviewed_at = now(), updated_at = now()
         where org_id = $1",
    )
    .bind(policy.org_id)
    .bind(daily_limit)
    .bind(per_minute_limit)
    .bind(plan.class)
    .bind(json!({"id": route_id, "revision": route_revision}))
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into audit_logs(org_id, actor_id, action, resource_id, metadata)
         values ($1, $2, 'operator.sending_policy.updated', $3, $4)",
    )
    .bind(policy.org_id)
    .bind(ACTOR)
    .bind(policy.org_id.to_string())
    .bind(
        json!({"reason": evidence, "route_id": route_id, "route_revision": route_revision,
        "traffic_class": plan.class, "previous_state": policy.state,
        "daily_limit": daily_limit, "per_minute_limit": per_minute_limit}),
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "update messages set next_attempt_at = now()
         where org_id = $1 and status = 'held' and claim_id is null",
    )
    .bind(policy.org_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Approved {
        route_id,
        route_revision,
        transports: plan
            .instances
            .into_iter()
            .map(|instance| instance.id)
            .collect(),
        ips: plan.ips,
        daily_limit,
        per_minute_limit,
    })
}

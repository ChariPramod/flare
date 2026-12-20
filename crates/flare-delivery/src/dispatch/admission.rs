use super::{
    Engine, audience::Audience, capture, claim::Claim, evidence::Question, outcome,
    schedule::attempts_allowed,
};
use crate::{
    events::emit_all,
    feedback::{recipient_return_path, return_path},
    policy::{SendingPolicy, load_policy, lock_policy, recipients_used},
    readiness::{Domain, Sender},
    request::is_test_address,
    routes::{Registered, Snapshot, check_pinned},
    transports::{Envelope, Instance, Report, Settings},
};
use anyhow::Result;
use chrono::{DateTime, Utc};
use flare_core::{App, db::Tx};
use flare_mail::{address::domain_of, smtp::Verdict};
use serde_json::{Value, json};
use sqlx::types::Json;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::Arc,
    time::Duration,
};
use tokio::sync::OwnedSemaphorePermit;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub enum Decision {
    Settled,
    Paced(Duration),
    Needs(Need),
    Send(Box<Plan>),
}

pub enum Need {
    TlsAnswer(Arc<Instance>),
    DnsEvidence(Box<Question>),
    Destination(String),
}

pub struct Plan {
    pub mime_key: Option<String>,
    pub redrives: i32,
    pub groups: Vec<Group>,
    pub leftover: bool,
    pub domain: Domain,
    pub date: DateTime<Utc>,
}

pub struct Group {
    pub attempt_id: Uuid,
    pub instance: Arc<Instance>,
    pub to: Vec<String>,
    pub last_transport: bool,
    earlier_attempts: HashMap<String, usize>,
    from: String,
    _permit: Option<OwnedSemaphorePermit>,
}

impl Group {
    pub fn attempts(&self, address: &str) -> usize {
        self.earlier_attempts.get(address).copied().unwrap_or(0) + 1
    }

    pub async fn send(
        &self,
        engine: &Engine,
        app: &App,
        raw: Option<&[u8]>,
        plan: &Plan,
        stop: &CancellationToken,
    ) -> Report {
        let Some(raw) = raw else {
            let reply = "The stored message could not be read.";
            return Report::uniform(&self.to, Verdict::Transient, reply);
        };
        let require_tls = plan.domain.enforce_tls;
        let envelope = Envelope {
            from: &self.from,
            to: &self.to,
            raw,
            require_tls,
            stop,
        };
        let domain = self.to.first().map(|address| domain_of(address));
        let Some(domain) = domain.filter(|_| self.instance.sends_per_domain()) else {
            return engine.client.send(app, &self.instance, &envelope).await;
        };
        if let Some(reason) = engine.destinations.pause_reason(domain, require_tls) {
            let reply = format!("{domain} is refusing connections for now: {reason}");
            return Report::uniform(&self.to, Verdict::Transient, &reply);
        }
        let report = engine.client.send(app, &self.instance, &envelope).await;
        engine.destinations.observe(domain, require_tls, &report);
        report
    }
}

#[derive(sqlx::FromRow)]
struct Message {
    domain_id: Uuid,
    mime_key: Option<String>,
    envelope_from: String,
    hold_reason: Option<String>,
    traffic_class: Option<String>,
    submitting_key_id: Option<Uuid>,
    route_snapshot: Option<Value>,
    redrives: i32,
    scheduled_at: DateTime<Utc>,
    waiting_seconds: f64,
    #[sqlx(flatten)]
    audience: Audience,
}

impl Message {
    async fn lock(tx: &mut Tx, claim: &Claim) -> sqlx::Result<Option<Self>> {
        sqlx::query_as(
            "select domain_id, mime_key, envelope_from, hold_reason, traffic_class, submitting_key_id,
                route_snapshot, redrives, scheduled_at, contact_id, broadcast_id, automation_run_id, audience_topic_id,
                extract(epoch from now() - scheduled_at)::float8 as waiting_seconds
             from messages where id = $1 and claim_id = $2 and lease_until > now()
                and status not in ('canceled', 'failed', 'suppressed') for update",
        )
        .bind(claim.id)
        .bind(claim.claim_id)
        .fetch_optional(&mut **tx)
        .await
    }

    fn hold_wait(&self) -> Duration {
        Duration::from_secs_f64((self.waiting_seconds / 10.0).clamp(60.0, 900.0))
    }
}

#[derive(sqlx::FromRow)]
struct PastAttempt {
    instance_id: String,
    status: String,
    recipients: Json<HashSet<String>>,
}

struct History(Vec<PastAttempt>);

impl History {
    async fn load(tx: &mut Tx, claim: &Claim, redrives: i32) -> sqlx::Result<Self> {
        sqlx::query_as(
            "select instance_id, status, recipients from transport_attempts
             where message_id = $1 and retry_cycle = $2 and not diagnostics ? 'stopped'",
        )
        .bind(claim.id)
        .bind(redrives)
        .fetch_all(&mut **tx)
        .await
        .map(Self)
    }

    fn attempts(&self, instance: &Instance, address: &str) -> usize {
        self.0
            .iter()
            .filter(|past| {
                past.instance_id == instance.identity.id && past.recipients.contains(address)
            })
            .count()
    }

    fn is_uncertain(&self, address: &str) -> bool {
        self.0.iter().any(|past| {
            matches!(past.status.as_str(), "started" | "ambiguous")
                && past.recipients.contains(address)
        })
    }
}

type Held<T> = Result<T, &'static str>;

async fn hold(
    mut tx: Tx,
    claim: &Claim,
    message: &Message,
    reason: &str,
    wait: Duration,
) -> Result<Decision> {
    sqlx::query(
        "update messages set status = 'held', hold_reason = $3, claim_id = null, lease_until = null,
            updated_at = now(), next_attempt_at = case when $4 > 0 then now() + $4 * interval '1 second'
                else next_attempt_at end
         where id = $1 and claim_id = $2",
    )
    .bind(claim.id)
    .bind(claim.claim_id)
    .bind(reason)
    .bind(wait.as_secs_f64())
    .execute(&mut *tx)
    .await?;
    if message.hold_reason.as_deref() != Some(reason) {
        let data = json!({"email_id": claim.id, "reason": reason});
        emit_all(&mut tx, claim.tenant, vec![("email.held".into(), data)]).await?;
    }
    tx.commit().await?;
    Ok(Decision::Settled)
}

async fn settle(mut tx: Tx, app: &App, claim: &Claim) -> Result<Decision> {
    let settled = claim.settle(&mut tx, Duration::ZERO).await?;
    tx.commit().await?;
    settled.clean_up(app, claim.id).await;
    Ok(Decision::Settled)
}

fn approved(policy: Option<SendingPolicy>, message: &Message) -> Held<SendingPolicy> {
    let policy = match policy {
        Some(policy) if policy.state == "approved" => policy,
        Some(policy) if policy.state == "suspended" => return Err("sending_suspended"),
        _ => return Err("sending_not_approved"),
    };
    match message.traffic_class.as_deref() {
        Some("marketing") if !policy.marketing_enabled => Err("marketing_not_approved"),
        Some("marketing" | "transactional") => Ok(policy),
        _ => Err("classification_required"),
    }
}

async fn credential_blocker(
    tx: &mut Tx,
    message: &Message,
    policy: &SendingPolicy,
    route: &Snapshot,
) -> Result<Option<&'static str>> {
    let mut may_send_critical = false;
    if let Some(key_id) = message.submitting_key_id {
        let key: Option<(Option<String>, bool)> = sqlx::query_as(
            "with recursive chain as (
                select id, replaced_by, revoked_at, expires_at from api_keys where id = $1
                union all
                select next.id, next.replaced_by, next.revoked_at, next.expires_at
                from chain join api_keys next on next.id = chain.replaced_by
                where chain.revoked_at = chain.expires_at
             )
             select mail_traffic_class, critical_sending from api_keys
             where id in (select id from chain) and revoked_at is null for share",
        )
        .bind(key_id)
        .fetch_optional(&mut **tx)
        .await?;
        let Some((bound, critical)) = key else {
            return Ok(Some("credential_unavailable"));
        };
        if bound.is_some() && bound != message.traffic_class {
            return Ok(Some("credential_class_mismatch"));
        }
        may_send_critical = critical
            && policy.trust_tier == "pareto"
            && message.traffic_class.as_deref() == Some("transactional");
    }
    Ok((route.critical && !may_send_critical).then_some("critical_grant_required"))
}

async fn pinned_instances(
    engine: &Engine,
    tx: &mut Tx,
    message: &Message,
    policy: &SendingPolicy,
) -> Result<Held<Vec<Arc<Instance>>>> {
    let route = match Snapshot::parse(message.route_snapshot.as_ref()) {
        Ok(route) => route,
        Err(refusal) => return Ok(Err(refusal.code)),
    };
    if Some(&route.traffic_class) != message.traffic_class.as_ref()
        || route.trust_tier != policy.trust_tier
    {
        return Ok(Err("route_purpose_mismatch"));
    }
    if let Some(reason) = credential_blocker(tx, message, policy, &route).await? {
        return Ok(Err(reason));
    }
    let registered = Registered::load(tx, route.id, route.revision).await?;
    Ok(check_pinned(&route, registered)
        .and_then(|()| route.instances(&engine.transports))
        .map_err(|refusal| refusal.code))
}

enum Check {
    Ready,
    Blocked(&'static str),
    Needs(Need),
}

fn check(
    engine: &Engine,
    app: &App,
    sender: &Sender,
    instance: &Arc<Instance>,
    mail_from: &str,
) -> Check {
    if let Some(reason) = sender.blocker(&app.config, instance, Utc::now()) {
        return Check::Blocked(reason);
    }
    if sender.domain.enforce_tls {
        match engine.client.known_tls_support(instance) {
            None => return Check::Needs(Need::TlsAnswer(instance.clone())),
            Some(false) => return Check::Blocked("required_tls_unavailable"),
            Some(true) => {}
        }
    }
    let Settings::Direct(direct) = &instance.settings else {
        return Check::Ready;
    };
    let question = Question {
        domain: sender.domain.clone(),
        mail_from: mail_from.to_owned(),
        sources: direct.source_ips.clone(),
    };
    match engine.evidence.known(&question) {
        None => Check::Needs(Need::DnsEvidence(Box::new(question))),
        Some(Some(reason)) => Check::Blocked(reason),
        Some(None) => Check::Ready,
    }
}

struct Selection {
    groups: Vec<Group>,
    exhausted: Vec<String>,
    blocked: Option<&'static str>,
    busy: Option<String>,
    leftover: bool,
}

struct Selector<'a> {
    engine: &'a Engine,
    app: &'a App,
    claim: &'a Claim,
    message: &'a Message,
    sender: &'a Sender,
    history: &'a History,
}

impl Selector<'_> {
    fn return_host(&self, instance: &Instance) -> Option<String> {
        let host = self.sender.domain.return_host(&self.app.config);
        host.filter(|_| instance.receives_bounces())
    }

    fn envelope_from(&self, return_host: Option<&str>, to: &[String]) -> String {
        match (return_host, to) {
            (None, _) => self.message.envelope_from.clone(),
            (Some(host), [only]) => recipient_return_path(self.app, self.claim.id, only, host),
            (Some(host), _) => return_path(self.app, self.claim.id, host),
        }
    }

    fn select(
        &self,
        instances: &[Arc<Instance>],
        mut pending: Vec<String>,
    ) -> std::result::Result<Selection, Need> {
        let mut selection = Selection {
            groups: Vec::new(),
            exhausted: Vec::new(),
            blocked: None,
            busy: None,
            leftover: false,
        };
        for (index, instance) in instances.iter().enumerate() {
            let last_transport = index + 1 == instances.len();
            let allowed = attempts_allowed(last_transport);
            let (takers, rest): (Vec<String>, Vec<String>) = pending
                .iter()
                .cloned()
                .partition(|address| self.history.attempts(instance, address) < allowed);
            if takers.is_empty() {
                continue;
            }
            let return_host = self.return_host(instance);
            let mail_from = return_host
                .as_deref()
                .unwrap_or_else(|| domain_of(&self.message.envelope_from));
            match check(self.engine, self.app, self.sender, instance, mail_from) {
                Check::Needs(need) => return Err(need),
                Check::Blocked(reason) => {
                    selection.blocked.get_or_insert(reason);
                }
                Check::Ready => {
                    let host = return_host.as_deref();
                    self.assign(&mut selection, instance, takers, host, last_transport);
                    pending = rest;
                }
            }
        }
        selection.leftover = selection.busy.is_some();
        if selection.blocked.is_some() {
            selection.leftover |= !pending.is_empty();
        } else {
            selection.exhausted = pending;
        }
        Ok(selection)
    }

    fn assign(
        &self,
        selection: &mut Selection,
        instance: &Arc<Instance>,
        takers: Vec<String>,
        return_host: Option<&str>,
        last_transport: bool,
    ) {
        let mut group = |to: Vec<String>, permit| {
            selection.groups.push(Group {
                attempt_id: Uuid::new_v4(),
                instance: instance.clone(),
                earlier_attempts: to
                    .iter()
                    .map(|address| (address.clone(), self.history.attempts(instance, address)))
                    .collect(),
                from: self.envelope_from(return_host, &to),
                to,
                last_transport,
                _permit: permit,
            });
        };
        if !instance.sends_per_domain() {
            if return_host.is_none() {
                group(takers, None);
                return;
            }
            for address in takers {
                group(vec![address], None);
            }
            return;
        }
        let mut domains: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for address in takers {
            let domain = domain_of(&address).to_owned();
            domains.entry(domain).or_default().push(address);
        }
        for (domain, to) in domains {
            match self.engine.destinations.try_enter(&domain) {
                Some(permit) => group(to, Some(permit)),
                None => selection.busy = Some(domain),
            }
        }
    }
}

struct Allowance {
    this_minute: i64,
    today: i64,
    accounted: HashSet<String>,
    charged: Vec<String>,
    cut: bool,
}

impl Allowance {
    fn take(&mut self, addresses: &mut Vec<String>, paced: bool) {
        addresses.sort_by_key(|address| !self.accounted.contains(address));
        addresses.retain(|address| {
            let accounted = self.accounted.contains(address);
            let allowed = (accounted || self.today > 0) && (!paced || self.this_minute > 0);
            if allowed {
                self.today -= i64::from(!accounted);
                self.this_minute -= i64::from(paced);
                self.charged.push(address.clone());
            } else {
                self.cut = true;
            }
            allowed
        });
    }
}

async fn recent_pace(tx: &mut Tx, claim: &Claim) -> sqlx::Result<(i64, f64)> {
    sqlx::query_as(
        "select coalesce(sum(recipients), 0),
            coalesce(greatest(1, extract(epoch from min(created_at) + interval '60 seconds' - statement_timestamp())), 60)::float8
         from sending_dispatches where org_id = $1 and created_at > statement_timestamp() - interval '60 seconds'",
    )
    .bind(claim.tenant.org_id)
    .fetch_one(&mut **tx)
    .await
}

async fn accounted_recipients(tx: &mut Tx, claim: &Claim) -> sqlx::Result<HashSet<String>> {
    let recipients: Vec<String> = sqlx::query_scalar(
        "select recipient from sending_quota where org_id = $1 and message_id = $2 and state <> 'released'",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.id)
    .fetch_all(&mut **tx)
    .await?;
    Ok(recipients.into_iter().collect())
}

async fn charge(tx: &mut Tx, claim: &Claim, charged: &[String], paced: usize) -> Result<()> {
    sqlx::query(
        "with dispatched as (
            insert into sending_dispatches(org_id, environment_id, message_id, recipients, created_at)
            select $1, $2, $3, $5, clock_timestamp() where $5 > 0
         )
         insert into sending_quota(org_id, environment_id, message_id, recipient, state, consumed_at)
         select $1, $2, $3, address, 'consumed', clock_timestamp() from unnest($4::text[]) as c(address)
         on conflict (org_id, message_id, recipient) do update set state = 'consumed',
            consumed_at = coalesce(sending_quota.consumed_at, excluded.consumed_at)
         where sending_quota.state <> 'consumed'",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.tenant.environment_id)
    .bind(claim.id)
    .bind(charged)
    .bind(paced as i32)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn mark_started(tx: &mut Tx, claim: &Claim) -> sqlx::Result<()> {
    sqlx::query(
        "update messages set delivery_started_at = coalesce(delivery_started_at, now()), hold_reason = null,
            status = case when status in ('held', 'scheduled') then 'queued' else status end
         where id = $1",
    )
    .bind(claim.id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn insert_attempts(
    tx: &mut Tx,
    claim: &Claim,
    redrives: i32,
    groups: &[Group],
) -> Result<()> {
    let ids: Vec<Uuid> = groups.iter().map(|group| group.attempt_id).collect();
    let column = |read: fn(&Group) -> &str| groups.iter().map(read).collect::<Vec<_>>();
    let recipients: Vec<Json<&[String]>> = groups
        .iter()
        .map(|group| Json(group.to.as_slice()))
        .collect();
    sqlx::query(
        "insert into transport_attempts(id, org_id, environment_id, message_id, provider, instance_id,
            ordinal, status, recipients, retry_cycle)
         select a.id, $1, $2, $3, a.provider, a.instance_id, a.position
            + (select coalesce(max(ordinal), 0) from transport_attempts where message_id = $3),
            'started', a.recipients, $4
         from unnest($5::uuid[], $6::text[], $7::text[], $8::jsonb[])
            with ordinality as a(id, provider, instance_id, recipients, position)",
    )
    .bind(claim.tenant.org_id)
    .bind(claim.tenant.environment_id)
    .bind(claim.id)
    .bind(redrives)
    .bind(ids)
    .bind(column(|group| &group.instance.identity.kind))
    .bind(column(|group| &group.instance.identity.id))
    .bind(recipients)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn admit(engine: &Engine, app: &App, claim: &Claim) -> Result<Decision> {
    let mut tx = app.tenant(claim.tenant).await?;
    lock_policy(&mut tx, claim.tenant).await?;
    sqlx::query("select pg_advisory_xact_lock_shared(hashtextextended('mail-route-registry', 0))")
        .execute(&mut *tx)
        .await?;
    let Some(message) = Message::lock(&mut tx, claim).await? else {
        return Ok(Decision::Settled);
    };
    let eligible = message.audience.eligible(&mut tx, claim).await?;
    let history = History::load(&mut tx, claim, message.redrives).await?;
    let (uncertain, eligible): (Vec<String>, Vec<String>) = eligible
        .into_iter()
        .partition(|address| history.is_uncertain(address));
    if !uncertain.is_empty() {
        let reason = outcome::AMBIGUOUS;
        outcome::fail(
            app,
            &mut tx,
            claim,
            message.redrives,
            &uncertain,
            reason,
            true,
        )
        .await?;
    }
    if eligible.is_empty() {
        return settle(tx, app, claim).await;
    }
    let wait = message.hold_wait();
    let policy = match approved(load_policy(&mut tx, claim.tenant).await?, &message) {
        Ok(policy) => policy,
        Err(reason) => return hold(tx, claim, &message, reason, wait).await,
    };
    let sender = Sender::load(&mut tx, claim.tenant, message.domain_id).await?;
    let Some(sender) = sender.filter(|sender| sender.domain.is_usable()) else {
        return hold(tx, claim, &message, "domain_unverified", wait).await;
    };
    let instances = match pinned_instances(engine, &mut tx, &message, &policy).await? {
        Ok(instances) => instances,
        Err(reason) => return hold(tx, claim, &message, reason, wait).await,
    };
    let (mut simulated, real): (Vec<String>, Vec<String>) = eligible
        .into_iter()
        .partition(|address| is_test_address(address, &app.config.test_domains));
    let selector = Selector {
        engine,
        app,
        claim,
        message: &message,
        sender: &sender,
        history: &history,
    };
    let Selection {
        mut groups,
        exhausted,
        blocked,
        busy,
        leftover,
    } = match selector.select(&instances, real) {
        Ok(selection) => selection,
        Err(need) => return Ok(Decision::Needs(need)),
    };
    if !exhausted.is_empty() {
        let reason = "Every transport of the route was tried.";
        outcome::fail(
            app,
            &mut tx,
            claim,
            message.redrives,
            &exhausted,
            reason,
            false,
        )
        .await?;
    }
    if groups.is_empty() && simulated.is_empty() {
        return match (busy, blocked) {
            (Some(domain), _) => Ok(Decision::Needs(Need::Destination(domain))),
            (None, Some(reason)) => hold(tx, claim, &message, reason, wait).await,
            (None, None) => settle(tx, app, claim).await,
        };
    }
    let (used, retry_after) = recent_pace(&mut tx, claim).await?;
    let mut allowance = Allowance {
        this_minute: i64::from(policy.per_minute_limit) - used,
        today: i64::from(policy.daily_limit) - recipients_used(&mut tx, claim.tenant).await?,
        accounted: accounted_recipients(&mut tx, claim).await?,
        charged: Vec::new(),
        cut: leftover,
    };
    if !groups.is_empty() && allowance.this_minute <= 0 {
        let reason = "sending_rate_limited";
        hold(tx, claim, &message, reason, Duration::ZERO).await?;
        return Ok(Decision::Paced(Duration::from_secs_f64(retry_after)));
    }
    if allowance.today < 0 {
        return hold(tx, claim, &message, "recipient_quota_exhausted", wait).await;
    }
    allowance.take(&mut simulated, false);
    for group in &mut groups {
        allowance.take(&mut group.to, true);
    }
    groups.retain(|group| !group.to.is_empty());
    if allowance.charged.is_empty() {
        return hold(tx, claim, &message, "recipient_quota_exhausted", wait).await;
    }
    let paced = allowance.charged.len() - simulated.len();
    charge(&mut tx, claim, &allowance.charged, paced).await?;
    mark_started(&mut tx, claim).await?;
    if !simulated.is_empty() {
        capture::simulate(app, &mut tx, claim, message.redrives, &simulated).await?;
    }
    if groups.is_empty() {
        return settle(tx, app, claim).await;
    }
    insert_attempts(&mut tx, claim, message.redrives, &groups).await?;
    tx.commit().await?;
    Ok(Decision::Send(Box::new(Plan {
        mime_key: message.mime_key,
        redrives: message.redrives,
        groups,
        leftover: allowance.cut,
        domain: sender.domain,
        date: message.scheduled_at,
    })))
}

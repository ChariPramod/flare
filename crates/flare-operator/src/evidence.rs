use crate::{
    guard::{Operator, Record},
    input::{Place, reason, revision},
    policy::{bump, lock, retry_held},
    routes::{fail, named_transports},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Result,
    db::{Tx, advisory_lock},
    v1::Body,
};
use flare_delivery::{
    readiness::{self, Assessment, Proof, Sender},
    transports::{Client, Identity, Instance, Settings, Transports},
};
use flare_identity::input::{bad, length, unavailable};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::FromRow;
use std::{collections::BTreeSet, sync::LazyLock};
use uuid::Uuid;

const FRESH_HOURS: i64 = 24;
const CLAIMED: i64 = 10;
const CHANGED: &str = "transport_evidence_configuration_changed";
const OLD_CHANGED: &str = "transport_configuration_changed";

pub fn router() -> Router<App> {
    let base = "/v1/operator/organizations/{org_id}/domains/{domain_id}/evidence";
    Router::new()
        .route(base, get(list).post(record))
        .route(&format!("{base}/{{instance}}/revoke"), post(revoke))
}

fn unprocessable(code: &'static str, message: &str) -> ApiError {
    fail(StatusCode::UNPROCESSABLE_ENTITY, code, message)
}

fn no_domain() -> ApiError {
    ApiError::not_found("Domain").code("domain_not_found")
}

#[derive(FromRow)]
struct Registered {
    id: Uuid,
    environment_id: Uuid,
    environment: String,
    policy_revision: i32,
    #[sqlx(flatten)]
    domain: readiness::Domain,
}

#[derive(FromRow)]
struct Row {
    checked_at: DateTime<Utc>,
    #[sqlx(flatten)]
    proof: Proof,
}

#[derive(Serialize)]
struct Listing {
    domain: DomainName,
    policy_revision: i32,
    evidence: Vec<Item>,
}

#[derive(Serialize)]
struct DomainName {
    id: Uuid,
    name: String,
    environment_id: Uuid,
    environment: String,
}

#[derive(Serialize)]
struct Item {
    transport_instance: String,
    instance: Option<Identity>,
    evidence: Option<Value>,
    checked_at: Option<DateTime<Utc>>,
    revoked_at: Option<DateTime<Utc>>,
    config_fingerprint: Option<String>,
    readiness: Assessment,
}

fn judge(app: &App, sender: &Sender, instance: Option<&Instance>, row: Option<&Row>) -> Assessment {
    let now = Utc::now();
    let mut found = match (instance, row) {
        (Some(instance), _) => sender.assess(&app.config, instance, now),
        (None, Some(row)) => sender.assess_unavailable(&app.config, &row.proof, now),
        (None, None) => Assessment::default(),
    };
    if row.is_none() {
        found.blockers.retain(|blocker| *blocker != CHANGED);
    }
    for blocker in &mut found.blockers {
        if *blocker == CHANGED {
            *blocker = OLD_CHANGED;
        }
    }
    found
}

async fn listing(
    app: &App,
    org_id: Uuid,
    domain_id: Uuid,
    transports: &Transports,
) -> Result<Listing> {
    let mut db = app.db.acquire().await?;
    let registered: Registered = sqlx::query_as(
        "select d.id, d.environment_id, e.name as environment, p.revision as policy_revision, d.name,
            d.status, d.sending, d.enforce_tls, d.checked_at, d.records, d.dmarc_evidence,
            d.dkim_selector, d.dkim_public, d.dkim_private_cipher, d.return_path
         from domains d join environments e on e.id = d.environment_id and e.org_id = d.org_id
         join sending_policies p on p.org_id = d.org_id where d.org_id = $1 and d.id = $2",
    )
    .bind(org_id)
    .bind(domain_id)
    .fetch_optional(&mut *db)
    .await?
    .ok_or_else(no_domain)?;
    let rows: Vec<Row> = sqlx::query_as(
        "select transport_instance, evidence, config_fingerprint, revoked_at, checked_at
         from domain_transport_readiness where org_id = $1 and domain_id = $2",
    )
    .bind(org_id)
    .bind(domain_id)
    .fetch_all(&mut *db)
    .await?;
    let mut ids: BTreeSet<String> = transports.ids().into_iter().collect();
    ids.extend(rows.iter().map(|row| row.proof.transport_instance.clone()));
    let domain = DomainName {
        id: registered.id,
        name: registered.domain.name.clone(),
        environment_id: registered.environment_id,
        environment: registered.environment,
    };
    let proofs = rows.iter().map(|row| row.proof.clone()).collect();
    let sender = Sender::new(registered.domain, true, proofs);
    let evidence = ids
        .into_iter()
        .map(|id| {
            let instance = transports.find(&id).map(AsRef::as_ref);
            let row = rows.iter().find(|row| row.proof.transport_instance == id);
            Item {
                instance: instance.map(|instance| instance.identity.clone()),
                evidence: row.map(|row| row.proof.evidence.clone()),
                checked_at: row.map(|row| row.checked_at),
                revoked_at: row.and_then(|row| row.proof.revoked_at),
                config_fingerprint: row.map(|row| row.proof.config_fingerprint.clone()),
                readiness: judge(app, &sender, instance, row),
                transport_instance: id,
            }
        })
        .collect();
    Ok(Listing {
        domain,
        policy_revision: registered.policy_revision,
        evidence,
    })
}

fn readable_transports(app: &App) -> Transports {
    named_transports(app).unwrap_or_else(|error| {
        tracing::warn!(%error, "evidence is shown without the configured transports");
        Transports::default()
    })
}

async fn list(
    State(app): State<App>,
    Place((org_id, domain_id)): Place<(Uuid, Uuid)>,
) -> Result<Json<Listing>> {
    let transports = readable_transports(&app);
    Ok(Json(listing(&app, org_id, domain_id, &transports).await?))
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    ReceivedHeaders,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Provenance {
    OperatorAttestedReceiverHeaders,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    kind: Kind,
    provenance: Provenance,
    transport_instance: String,
    proof_reference: String,
    checked_at: String,
    header_from_domain: String,
    dkim_domain: String,
    dkim_pass: bool,
    mail_from_domain: String,
    spf_pass: bool,
    dmarc_pass: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ses: Option<Value>,
}

fn dns_name(field: &str, value: &str) -> Result<String> {
    static SHAPE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")
            .expect("the pattern is valid")
    });
    let name = value.trim().to_lowercase();
    if name.len() > 253 || !SHAPE.is_match(&name) {
        return Err(bad(format!(
            "The `evidence.{field}` must be a domain name such as `example.com`."
        )));
    }
    Ok(name)
}

fn utc_time(value: &str) -> Result<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .filter(|_| value.ends_with('Z'))
        .map(|at| at.to_utc())
        .ok_or_else(|| {
            bad("The `evidence.checked_at` must be a UTC time such as `2026-01-31T09:30:00Z`.")
        })
}

impl Evidence {
    fn check(&mut self, now: DateTime<Utc>) -> Result<DateTime<Utc>> {
        length(
            "evidence.transport_instance",
            &self.transport_instance,
            1..=256,
        )?;
        length("evidence.proof_reference", &self.proof_reference, 1..=1024)?;
        if self.proof_reference.contains(['\r', '\n']) {
            return Err(bad("The `evidence.proof_reference` must be on one line."));
        }
        self.header_from_domain = dns_name("header_from_domain", &self.header_from_domain)?;
        self.dkim_domain = dns_name("dkim_domain", &self.dkim_domain)?;
        self.mail_from_domain = dns_name("mail_from_domain", &self.mail_from_domain)?;
        let checked_at = utc_time(&self.checked_at)?;
        if self.ses.is_some() {
            return Err(unprocessable(
                "provider_probe_required",
                "SES configuration evidence must come from the provider probe",
            )
            .hint("Leave `evidence.ses` out. Flare asks SES itself."));
        }
        if checked_at > now || now - checked_at >= Duration::hours(FRESH_HOURS) {
            return Err(unprocessable(
                "evidence_stale",
                "Received-header evidence must be fresh and not future dated",
            )
            .hint("Send a new test email and use headers received in the last 24 hours."));
        }
        Ok(checked_at)
    }
}

pub trait Provider: Sync {
    fn identity(
        &self,
        instance: &Instance,
        name: &str,
    ) -> impl Future<Output = anyhow::Result<Option<Value>>> + Send;
}

impl Provider for Client {
    async fn identity(&self, instance: &Instance, name: &str) -> anyhow::Result<Option<Value>> {
        self.ses_identity(instance, name).await
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    expected_revision: i32,
    reason: String,
    evidence: Evidence,
}

async fn record(
    State(app): State<App>,
    operator: Operator,
    Place((org_id, domain_id)): Place<(Uuid, Uuid)>,
    Body(input): Body<Update>,
) -> Result<(StatusCode, Json<Listing>)> {
    let provider = Client::new()?;
    let transports = save(&app, &operator, (org_id, domain_id), input, &provider).await?;
    let listing = listing(&app, org_id, domain_id, &transports).await?;
    Ok((StatusCode::CREATED, Json(listing)))
}

async fn current(
    tx: &mut Tx,
    org_id: Uuid,
    domain_id: Uuid,
    id: &str,
) -> sqlx::Result<Option<Value>> {
    sqlx::query_scalar(
        "select to_jsonb(r) from domain_transport_readiness r
         where org_id = $1 and domain_id = $2 and transport_instance = $3",
    )
    .bind(org_id)
    .bind(domain_id)
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
}

async fn save(
    app: &App,
    operator: &Operator,
    (org_id, domain_id): (Uuid, Uuid),
    mut input: Update,
    provider: &impl Provider,
) -> Result<Transports> {
    let reason = reason(&input.reason)?;
    revision(input.expected_revision)?;
    let checked_at = input.evidence.check(Utc::now())?;
    let transports = named_transports(app)?;
    let instance = transports
        .find(&input.evidence.transport_instance)
        .ok_or_else(|| {
            unprocessable(
                "transport_unavailable",
                "Evidence requires one configured named real transport",
            )
        })?;
    let identity = &instance.identity;
    let mut change = operator.begin(app).await?;
    let tx = change.tx();
    lock(tx, org_id, input.expected_revision).await?;
    let (environment_id, name): (Uuid, String) = sqlx::query_as(
        "select environment_id, name from domains where org_id = $1 and id = $2 for update",
    )
    .bind(org_id)
    .bind(domain_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(no_domain)?;
    if input.evidence.header_from_domain != name.trim_end_matches('.').to_lowercase() {
        return Err(unprocessable(
            "sender_evidence_mismatch",
            "Received-header From domain must exactly match the registered domain",
        ));
    }
    if matches!(instance.settings, Settings::Ses(_)) {
        input.evidence.ses =
            provider
                .identity(instance, &name)
                .await
                .map_err(|error| ApiError {
                    source: Some(error),
                    code: Some("provider_probe_unavailable"),
                    ..unavailable("SES identity verification is temporarily unavailable")
                })?;
    }
    let before = current(tx, org_id, domain_id, &identity.id).await?;
    let after: Value = sqlx::query_scalar(
        "insert into domain_transport_readiness as r (org_id, environment_id, domain_id,
            transport_instance, evidence, checked_at, revoked_at, actor_id, config_fingerprint)
         values ($1, $2, $3, $4, $5, $6, null, $7, $8)
         on conflict (org_id, environment_id, domain_id, transport_instance) do update
            set evidence = excluded.evidence, checked_at = excluded.checked_at, revoked_at = null,
                actor_id = excluded.actor_id, config_fingerprint = excluded.config_fingerprint,
                provider_check_after = now()
         returning to_jsonb(r)",
    )
    .bind(org_id)
    .bind(environment_id)
    .bind(domain_id)
    .bind(&identity.id)
    .bind(json!(input.evidence))
    .bind(checked_at)
    .bind(operator.actor_id)
    .bind(&identity.config_fingerprint)
    .fetch_one(&mut **tx)
    .await?;
    bump(tx, org_id).await?;
    retry_held(tx, org_id, Some(domain_id)).await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.domain_readiness.updated",
            metadata: json!({"domain_id": domain_id, "transport_instance": identity.id,
                "reason": reason, "proof_reference": input.evidence.proof_reference,
                "config_fingerprint": identity.config_fingerprint, "before": before, "after": after}),
        })
        .await?;
    app.mail_ready.notify_waiters();
    Ok(transports)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    expected_revision: i32,
    reason: String,
}

async fn revoke(
    State(app): State<App>,
    operator: Operator,
    Place((org_id, domain_id, instance)): Place<(Uuid, Uuid, String)>,
    Body(input): Body<Revoke>,
) -> Result<(StatusCode, Json<Listing>)> {
    length("transport_instance", &instance, 1..=128)?;
    let reason = reason(&input.reason)?;
    revision(input.expected_revision)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    lock(tx, org_id, input.expected_revision).await?;
    sqlx::query("select id from domains where org_id = $1 and id = $2 for update")
        .bind(org_id)
        .bind(domain_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(no_domain)?;
    let before = current(tx, org_id, domain_id, &instance)
        .await?
        .ok_or_else(|| ApiError::not_found("Transport evidence").code("evidence_not_found"))?;
    let after: Value = sqlx::query_scalar(
        "update domain_transport_readiness r set revoked_at = coalesce(revoked_at, now()), actor_id = $4
         where org_id = $1 and domain_id = $2 and transport_instance = $3 returning to_jsonb(r)",
    )
    .bind(org_id)
    .bind(domain_id)
    .bind(&instance)
    .bind(operator.actor_id)
    .fetch_one(&mut **tx)
    .await?;
    bump(tx, org_id).await?;
    retry_held(tx, org_id, Some(domain_id)).await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.domain_readiness.revoked",
            metadata: json!({"domain_id": domain_id, "transport_instance": instance,
                "reason": reason, "before": before, "after": after}),
        })
        .await?;
    app.mail_ready.notify_waiters();
    let transports = readable_transports(&app);
    let listing = listing(&app, org_id, domain_id, &transports).await?;
    Ok((StatusCode::CREATED, Json(listing)))
}

#[derive(FromRow)]
struct Due {
    org_id: Uuid,
    domain_id: Uuid,
    transport_instance: String,
    config_fingerprint: String,
    provider_check_after: DateTime<Utc>,
    name: String,
}

pub async fn refresh(app: App) -> anyhow::Result<u64> {
    refresh_with(&app, &Client::new()?).await
}

async fn refresh_with(app: &App, provider: &impl Provider) -> anyhow::Result<u64> {
    let transports = Transports::from_config(&app.config)?;
    let ses: Vec<String> = transports
        .ids()
        .into_iter()
        .filter(|id| {
            transports
                .find(id)
                .is_some_and(|instance| matches!(instance.settings, Settings::Ses(_)))
        })
        .collect();
    if ses.is_empty() {
        return Ok(0);
    }
    let due: Vec<Due> = sqlx::query_as(
        "update domain_transport_readiness r set provider_check_after = now() + interval '2 minutes'
         from (select org_id, environment_id, domain_id, transport_instance
            from domain_transport_readiness
            where revoked_at is null and provider_check_after <= now() and transport_instance = any($1)
            order by provider_check_after limit $2 for update skip locked) due
         join domains d on d.org_id = due.org_id and d.id = due.domain_id
         where r.org_id = due.org_id and r.environment_id = due.environment_id
            and r.domain_id = due.domain_id and r.transport_instance = due.transport_instance
         returning r.org_id, r.domain_id, r.transport_instance, r.config_fingerprint,
            r.provider_check_after, d.name",
    )
    .bind(ses)
    .bind(CLAIMED)
    .fetch_all(&app.db)
    .await?;
    for row in &due {
        let observed = observe(&transports, provider, row).await;
        store(app, row, observed).await?;
    }
    Ok(due.len() as u64)
}

async fn observe(transports: &Transports, provider: &impl Provider, due: &Due) -> Option<Value> {
    let instance = transports
        .find(&due.transport_instance)
        .filter(|instance| instance.identity.config_fingerprint == due.config_fingerprint)?;
    provider
        .identity(instance, &due.name)
        .await
        .unwrap_or_else(|error| {
            let instance = &due.transport_instance;
            tracing::warn!(instance, error = %format!("{error:#}"), "SES identity lookup failed");
            None
        })
}

async fn store(app: &App, due: &Due, observed: Option<Value>) -> sqlx::Result<()> {
    let mut tx = app.db.begin().await?;
    advisory_lock(&mut tx, &format!("{}/sending-policy", due.org_id)).await?;
    sqlx::query(
        "update domain_transport_readiness set provider_checked_at = now(),
            provider_check_after = now() + interval '1 hour',
            evidence = case when $4::jsonb is null then evidence - 'ses'
                else jsonb_set(evidence, '{ses}', $4) end
         where org_id = $1 and domain_id = $2 and transport_instance = $3 and revoked_at is null
            and provider_check_after = $5",
    )
    .bind(due.org_id)
    .bind(due.domain_id)
    .bind(&due.transport_instance)
    .bind(observed)
    .bind(due.provider_check_after)
    .execute(&mut *tx)
    .await?;
    tx.commit().await
}

#[cfg(test)]
mod tests;

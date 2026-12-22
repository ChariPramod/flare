use super::present;
use crate::{
    audit,
    domains::{self, Capabilities, Create, Domain, Settings, Switch, Tls},
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, db, outbox,
    v1::{Body, Id, bad_request},
};
use flare_delivery::{
    readiness::{self, Assessment, Proof},
    transports::{Instance, TlsSupport, Transports},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeSet, sync::Arc};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/domains", get(list).post(create))
        .route("/v1/domains/{id}", get(retrieve).patch(update))
        .route("/v1/domains/{id}/verify", post(verify))
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    region: String,
    receiving: bool,
    open_tracking: bool,
    click_tracking: bool,
    tracking_subdomain: String,
    verified_at: Option<DateTime<Utc>>,
    next_check_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    #[sqlx(flatten)]
    sender: readiness::Domain,
}

#[derive(sqlx::FromRow)]
struct OwnedProof {
    domain_id: Uuid,
    #[sqlx(flatten)]
    proof: Proof,
}

#[derive(Serialize)]
struct Transport {
    transport_instance: String,
    provider: String,
    #[serde(flatten)]
    assessment: Assessment,
}

#[derive(Serialize)]
struct Readiness {
    environment: String,
    blockers: Vec<&'static str>,
    transports: Vec<Transport>,
}

#[derive(Serialize)]
struct View {
    id: Uuid,
    name: String,
    region: String,
    status: String,
    sending: bool,
    receiving: bool,
    open_tracking: bool,
    click_tracking: bool,
    tracking_subdomain: String,
    enforce_tls: bool,
    records: Value,
    dmarc_evidence: Value,
    checked_at: Option<DateTime<Utc>>,
    verified_at: Option<DateTime<Utc>>,
    next_check_at: DateTime<Utc>,
    created_at: DateTime<Utc>,
    ownership_status: String,
    readiness: Readiness,
}

fn configured(app: &App) -> Transports {
    Transports::from_config(&app.config).unwrap_or_default()
}

async fn views(app: &App, principal: &Principal, id: Option<Uuid>) -> Result<Vec<View>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "select id, region, receiving, open_tracking, click_tracking, tracking_subdomain, verified_at, next_check_at,
            created_at, name, status, sending, enforce_tls, checked_at, records, dmarc_evidence, dkim_selector,
            dkim_public, dkim_private_cipher, return_path
         from domains where ($1::uuid is null or id = $1) and ($2::uuid is null or id = $2)
         order by created_at desc",
    )
    .bind(principal.domain_id)
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let environment: Option<String> =
        sqlx::query_scalar("select name from environments where id = $1")
            .bind(principal.tenant.environment_id)
            .fetch_optional(&mut *tx)
            .await?;
    let routed: Vec<Value> =
        sqlx::query_scalar("select transport_instances from mail_routes where disabled_at is null")
            .fetch_all(&mut *tx)
            .await?;
    let ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();
    let mut proofs: Vec<OwnedProof> = sqlx::query_as(
        "select domain_id, transport_instance, evidence, config_fingerprint, revoked_at
         from domain_transport_readiness where domain_id = any($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let allowed: BTreeSet<&str> = routed
        .iter()
        .filter_map(Value::as_array)
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let transports = configured(app);
    let instances: Vec<Arc<Instance>> = transports
        .ids()
        .iter()
        .filter(|id| allowed.contains(id.as_str()))
        .filter_map(|id| transports.find(id).cloned())
        .collect();
    let environment = environment.unwrap_or_else(|| "unknown".into());
    let now = Utc::now();
    Ok(rows
        .into_iter()
        .map(|row| {
            let owned = proofs
                .extract_if(.., |proof| proof.domain_id == row.id)
                .map(|owned| owned.proof)
                .collect();
            let sender = readiness::Sender::new(row.sender, environment == "Production", owned);
            let transports = instances
                .iter()
                .map(|instance| Transport {
                    transport_instance: instance.identity.id.clone(),
                    provider: instance.identity.kind.clone(),
                    assessment: sender.assess(&app.config, instance, now),
                })
                .collect();
            let readiness = Readiness {
                environment: environment.clone(),
                blockers: if instances.is_empty() {
                    vec!["approved_route_unavailable"]
                } else {
                    Vec::new()
                },
                transports,
            };
            let domain = sender.domain;
            View {
                id: row.id,
                name: domain.name,
                region: row.region,
                ownership_status: domain.status.clone(),
                status: domain.status,
                sending: domain.sending,
                receiving: row.receiving,
                open_tracking: row.open_tracking,
                click_tracking: row.click_tracking,
                tracking_subdomain: row.tracking_subdomain,
                enforce_tls: domain.enforce_tls,
                records: domain.records,
                dmarc_evidence: domain.dmarc_evidence,
                checked_at: domain.checked_at,
                verified_at: row.verified_at,
                next_check_at: row.next_check_at,
                created_at: row.created_at,
                readiness,
            }
        })
        .collect())
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<View>>> {
    Ok(Json(views(&app, &principal, None).await?))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<View>> {
    views(&app, &principal, Some(id))
        .await?
        .pop()
        .map(Json)
        .ok_or_else(|| ApiError::not_found("Domain"))
}

fn sending() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct New {
    name: String,
    #[serde(default, deserialize_with = "present")]
    region: Option<String>,
    #[serde(default = "sending")]
    sending: bool,
    #[serde(default)]
    receiving: bool,
    #[serde(default)]
    open_tracking: bool,
    #[serde(default)]
    click_tracking: bool,
    #[serde(default, deserialize_with = "present")]
    tracking_subdomain: Option<String>,
    #[serde(default)]
    enforce_tls: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    #[serde(default, deserialize_with = "present")]
    sending: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    receiving: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    open_tracking: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    click_tracking: Option<bool>,
    #[serde(default, deserialize_with = "present")]
    tracking_subdomain: Option<String>,
    #[serde(default, deserialize_with = "present")]
    enforce_tls: Option<bool>,
}

fn switch(enabled: bool) -> Switch {
    if enabled {
        Switch::Enabled
    } else {
        Switch::Disabled
    }
}

impl Change {
    fn settings(self, app: &App) -> Result<Settings> {
        if self.enforce_tls == Some(true) && !can_require_tls(app) {
            return Err(ApiError::validation(
                "No transport can guarantee required TLS",
            ));
        }
        let lowercase = self
            .tracking_subdomain
            .as_ref()
            .is_none_or(|value| value.trim() == value && *value == value.to_ascii_lowercase());
        if !lowercase {
            return Err(bad_request(ApiError::validation(
                "The `tracking_subdomain` field must be one lowercase host label, such as `track`.",
            )));
        }
        Ok(Settings {
            open_tracking: self.open_tracking,
            click_tracking: self.click_tracking,
            tracking_subdomain: self.tracking_subdomain,
            custom_return_path: None,
            tls: self.enforce_tls.map(|enforced| {
                if enforced {
                    Tls::Enforced
                } else {
                    Tls::Opportunistic
                }
            }),
            capabilities: Capabilities {
                sending: self.sending.map(switch),
                receiving: self.receiving.map(switch),
            },
        })
    }
}

fn can_require_tls(app: &App) -> bool {
    let transports = configured(app);
    transports
        .ids()
        .iter()
        .filter_map(|id| transports.find(id))
        .any(|instance| instance.tls_support() != TlsSupport::Never)
}

#[derive(Serialize)]
struct Saved {
    id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    status: String,
    records: Value,
}

impl Saved {
    fn new(domain: Domain) -> Self {
        Self {
            id: domain.id,
            name: Some(domain.name),
            status: domain.status,
            records: domain.records.0,
        }
    }
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<New>,
) -> Result<(StatusCode, Json<Saved>)> {
    let name = input.name.trim().to_ascii_lowercase();
    let is_host = name
        .rsplit('.')
        .next()
        .is_some_and(|tld| tld.len() >= 2 && tld.bytes().all(|byte| byte.is_ascii_lowercase()));
    if !is_host {
        return Err(bad_request(ApiError::validation(
            "The `name` field must be a domain name such as `example.com`.",
        )));
    }
    let settings = Change {
        sending: Some(input.sending),
        receiving: Some(input.receiving),
        open_tracking: Some(input.open_tracking),
        click_tracking: Some(input.click_tracking),
        tracking_subdomain: input.tracking_subdomain,
        enforce_tls: Some(input.enforce_tls),
    }
    .settings(&app)?;
    let request = Create {
        name,
        region: input.region,
        settings,
    };
    let new = domains::prepare(&app, &principal, request)
        .await
        .map_err(bad_request)?;
    let mut tx = app.db.begin().await?;
    if domains::owned_elsewhere(&mut tx, &new.name, principal.tenant.org_id).await? {
        return Err(domains::registered(&new.name));
    }
    db::enter_tenant(&mut tx, principal.tenant).await?;
    let domain = domains::insert(&app, &mut tx, &principal, new)
        .await
        .map_err(bad_request)?
        .ok_or_else(|| ApiError::conflict("domain_exists", "Domain already exists"))?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(Saved::new(domain))))
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Change>,
) -> Result<Json<Saved>> {
    let settings = input.settings(&app)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut domain = domains::load(&mut tx, id, true).await?;
    settings
        .apply(&mut domain, &app.config.return_path_prefix)
        .map_err(bad_request)?;
    domain.records.0 = json!([]);
    let mut domain = domains::save(&app, &mut tx, &domain).await?;
    sqlx::query("update domains set status = 'pending', verification_attempts = 0 where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    domain.status = "pending".into();
    let event = domain.event(&app.config);
    outbox::emit(&mut tx, principal.tenant, "domain.updated", event).await?;
    let details = json!({"name": domain.name});
    audit::record(&mut tx, &principal, "domain.updated", Some(id), details).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(Saved {
        name: None,
        ..Saved::new(domain)
    }))
}

async fn verify(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    let changed = sqlx::query(
        "update domains set next_check_at = now(), status = 'pending', verification_attempts = 0 where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if changed.rows_affected() == 0 {
        return Err(ApiError::not_found("Domain"));
    }
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "pending"})),
    ))
}

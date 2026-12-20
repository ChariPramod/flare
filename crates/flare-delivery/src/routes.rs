use crate::{
    policy::{Admission, SendingPolicy},
    readiness::Sender,
    transports::{Identity, Instance, TlsSupport, Transports},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, Tenant, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct PinnedRoute {
    pub id: Uuid,
    pub revision: i32,
    pub snapshot: Value,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Refusal {
    pub code: &'static str,
    message: &'static str,
}

impl From<Refusal> for ApiError {
    fn from(refusal: Refusal) -> Self {
        Self::forbidden(refusal.code, refusal.message)
    }
}

const fn refusal(code: &'static str, message: &'static str) -> Refusal {
    Refusal { code, message }
}

const REQUIRED: Refusal = refusal("route_required", "An approved sending route is required.");
const UNAVAILABLE: Refusal = refusal(
    "route_unavailable",
    "The sending route revision is unavailable.",
);
const DISABLED: Refusal = refusal(
    "route_unverified_or_disabled",
    "The sending route is unverified or disabled.",
);
const PURPOSE: Refusal = refusal(
    "route_purpose_mismatch",
    "The sending route does not match the approved traffic purpose.",
);
const CONFLICT: Refusal = refusal(
    "route_snapshot_conflict",
    "The pinned sending route does not match its registered revision.",
);
const REPEATED: Refusal = refusal(
    "route_duplicate_transport",
    "A route cannot repeat a transport instance.",
);
const NO_TRANSPORT: Refusal = refusal(
    "route_transport_unavailable",
    "The route references an unavailable transport instance.",
);
const CHANGED: Refusal = refusal(
    "route_configuration_changed",
    "The transport configuration changed. An operator must publish a new route revision.",
);
const TLS: Refusal = refusal(
    "required_tls_unavailable",
    "The domain requires TLS, but no transport of its route can enforce it.",
);
const NOT_READY: Refusal = refusal(
    "sender_not_ready",
    "The sending domain has no complete evidence for this route yet.",
);

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Snapshot {
    pub id: Uuid,
    pub revision: i32,
    pub traffic_class: String,
    pub trust_tier: String,
    pub critical: bool,
    pub physical_ips: Vec<String>,
    pub instances: Vec<Identity>,
}

impl Snapshot {
    pub fn parse(value: Option<&Value>) -> Result<Self, Refusal> {
        value
            .and_then(|value| serde_json::from_value::<Self>(value.clone()).ok())
            .filter(|snapshot| !snapshot.physical_ips.is_empty() && !snapshot.instances.is_empty())
            .ok_or(REQUIRED)
    }

    pub fn instances(&self, transports: &Transports) -> Result<Vec<Arc<Instance>>, Refusal> {
        let mut found: Vec<Arc<Instance>> = Vec::new();
        for pinned in &self.instances {
            if found.iter().any(|known| known.identity.id == pinned.id) {
                return Err(REPEATED);
            }
            let instance = transports.find(&pinned.id).ok_or(NO_TRANSPORT)?;
            if instance.identity != *pinned {
                return Err(CHANGED);
            }
            found.push(instance.clone());
        }
        Ok(found)
    }
}

#[derive(sqlx::FromRow)]
pub(crate) struct Registered {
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

impl Registered {
    pub async fn load(tx: &mut Tx, id: Uuid, revision: i32) -> sqlx::Result<Option<Self>> {
        sqlx::query_as(
            "select id, revision, traffic_class, trust_tier, critical, physical_ips, instance_snapshot,
                verified_at, disabled_at
             from mail_routes where id = $1 and revision = $2",
        )
        .bind(id)
        .bind(revision)
        .fetch_optional(&mut **tx)
        .await
    }

    fn snapshot(self) -> Result<Snapshot, Refusal> {
        if self.verified_at.is_none() || self.disabled_at.is_some() {
            return Err(DISABLED);
        }
        Ok(Snapshot {
            id: self.id,
            revision: self.revision,
            traffic_class: self.traffic_class,
            trust_tier: self.trust_tier,
            critical: self.critical,
            physical_ips: serde_json::from_value(self.physical_ips).map_err(|_| DISABLED)?,
            instances: serde_json::from_value(self.instance_snapshot).map_err(|_| DISABLED)?,
        })
    }
}

pub(crate) fn check_pinned(
    pinned: &Snapshot,
    registered: Option<Registered>,
) -> Result<(), Refusal> {
    if registered.ok_or(UNAVAILABLE)?.snapshot()? == *pinned {
        Ok(())
    } else {
        Err(CONFLICT)
    }
}

#[derive(Deserialize)]
struct Binding {
    id: Uuid,
    revision: i32,
}

fn binding(policy: &SendingPolicy, purpose: &str) -> Option<Binding> {
    serde_json::from_value(policy.route_bindings.get(purpose)?.clone()).ok()
}

pub async fn resolve(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    domain_id: Uuid,
    admission: &Admission,
) -> Result<PinnedRoute> {
    let class = admission.traffic_class.as_str();
    let purpose = if admission.critical {
        "critical"
    } else {
        class
    };
    let binding = binding(&admission.policy, purpose).ok_or(REQUIRED)?;
    let snapshot = Registered::load(tx, binding.id, binding.revision)
        .await?
        .ok_or(UNAVAILABLE)?
        .snapshot()?;
    if snapshot.traffic_class != class
        || snapshot.trust_tier != admission.policy.trust_tier
        || snapshot.critical != admission.critical
    {
        return Err(PURPOSE.into());
    }
    let instances = snapshot.instances(&Transports::from_config(&app.config)?)?;
    let sender = Sender::load(tx, tenant, domain_id)
        .await?
        .ok_or(NOT_READY)?;
    let mut usable = instances
        .iter()
        .filter(|instance| {
            !sender.domain.enforce_tls || instance.tls_support() != TlsSupport::Never
        })
        .peekable();
    if usable.peek().is_none() {
        return Err(TLS.into());
    }
    let now = Utc::now();
    let mut reason = None;
    let ready = usable.any(|instance| {
        let blocker = sender.blocker(&app.config, instance, now);
        reason = reason.or(blocker);
        blocker.is_none()
    });
    if !ready {
        return Err(ApiError::from(NOT_READY).hint(format!(
            "Reason: `{}`. Verify the domain's DNS records, then ask an operator to refresh its sending evidence.",
            reason.unwrap_or(NOT_READY.code)
        )));
    }
    Ok(PinnedRoute {
        id: snapshot.id,
        revision: snapshot.revision,
        snapshot: serde_json::to_value(&snapshot)?,
    })
}

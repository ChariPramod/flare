use crate::{
    guard::{Operator, Record},
    input::{Place, reason, revision, trimmed},
    policy::Tier,
};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    db::{Tx, advisory_lock},
    http::is_public,
    input::given,
    v1::Body,
};
use flare_delivery::{
    request::TrafficClass,
    transports::{Identity, Transports},
};
use flare_identity::input::{bad, unavailable};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{FromRow, types::Json as Stored};
use std::{
    collections::{BTreeSet, HashSet},
    net::IpAddr,
};
use uuid::Uuid;

const REGISTRY: &str = "mail-route-registry";
const MAX_TRANSPORTS: usize = 20;
const MAX_ADDRESSES: usize = 1000;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/operator/mail-routes", get(list).post(create))
        .route(
            "/v1/operator/mail-routes/{id}/{revision}/disable",
            post(disable),
        )
}

pub fn fail(status: StatusCode, code: &'static str, message: &str) -> ApiError {
    ApiError::new(status, code, message).code(code)
}

fn refused(code: &'static str, message: &str) -> ApiError {
    fail(StatusCode::FORBIDDEN, code, message)
}

pub fn named_transports(app: &App) -> Result<Transports> {
    Transports::from_config(&app.config).map_err(|error| ApiError {
        source: Some(error),
        ..unavailable("Named mail transports are unavailable")
    })
}

#[derive(Debug, Serialize, FromRow)]
struct MailRoute {
    id: Uuid,
    revision: i32,
    name: String,
    traffic_class: String,
    trust_tier: String,
    critical: bool,
    transport_instances: Stored<Vec<String>>,
    instance_snapshot: Stored<Vec<Identity>>,
    physical_ips: Stored<Vec<String>>,
    proof_reference: Option<String>,
    verified_at: Option<DateTime<Utc>>,
    disabled_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    created_by: String,
}

async fn list(State(app): State<App>) -> Result<Json<Vec<MailRoute>>> {
    let routes = sqlx::query_as(
        "select * from mail_routes order by created_at desc, id, revision desc limit 500",
    )
    .fetch_all(&app.db)
    .await?;
    Ok(Json(routes))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    #[serde(default, deserialize_with = "given")]
    id: Option<Uuid>,
    expected_revision: i32,
    name: String,
    traffic_class: TrafficClass,
    trust_tier: Tier,
    critical: bool,
    transport_instances: Vec<String>,
    physical_ips: Vec<String>,
    #[serde(default, deserialize_with = "given")]
    proof_reference: Option<String>,
    verified: bool,
    reason: String,
}

struct NewRoute {
    id: Option<Uuid>,
    expected_revision: i32,
    name: String,
    class: &'static str,
    tier: &'static str,
    critical: bool,
    instances: Vec<Identity>,
    addresses: Vec<String>,
    proof_reference: Option<String>,
    verified: bool,
}

fn is_identifier(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

fn identities(ids: &[String], transports: &Transports) -> Result<Vec<Identity>> {
    if ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(refused(
            "route_duplicate_transport",
            "A route cannot repeat a transport instance",
        ));
    }
    ids.iter()
        .map(|id| {
            transports
                .find(id)
                .map(|instance| instance.identity.clone())
                .ok_or_else(|| {
                    refused(
                        "route_transport_unavailable",
                        "Route references an unavailable real transport instance",
                    )
                })
        })
        .collect()
}

fn public_addresses(values: &[String]) -> Result<Vec<String>> {
    let addresses: BTreeSet<String> = values
        .iter()
        .map(|value| {
            value
                .parse::<IpAddr>()
                .ok()
                .filter(|address| is_public(*address))
                .map(|address| address.to_canonical().to_string())
                .ok_or_else(|| {
                    fail(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "route_invalid_ip",
                        "Route evidence must contain public IP addresses",
                    )
                })
        })
        .collect::<Result<_>>()?;
    Ok(addresses.into_iter().collect())
}

impl Create {
    fn check_shape(&self) -> Result<()> {
        revision(self.expected_revision)?;
        if !(1..=MAX_TRANSPORTS).contains(&self.transport_instances.len())
            || !self.transport_instances.iter().all(|id| is_identifier(id))
        {
            return Err(bad(format!(
                "The `transport_instances` must name between 1 and {MAX_TRANSPORTS} transports."
            )));
        }
        let sized = |address: &String| (2..=64).contains(&address.len());
        if self.physical_ips.len() > MAX_ADDRESSES || !self.physical_ips.iter().all(sized) {
            return Err(bad(format!(
                "The `physical_ips` must have at most {MAX_ADDRESSES} IP addresses."
            )));
        }
        Ok(())
    }

    fn check(self, app: &App) -> Result<NewRoute> {
        self.check_shape()?;
        let name = trimmed("name", &self.name, 1..=120)?;
        let proof_reference = self
            .proof_reference
            .map(|proof| trimmed("proof_reference", &proof, 10..=2000))
            .transpose()?;
        let transports = named_transports(app)?;
        if self.critical
            && (self.trust_tier != Tier::Pareto
                || self.traffic_class != TrafficClass::Transactional)
        {
            return Err(refused(
                "route_invalid_purpose",
                "Critical routes require Pareto transactional traffic",
            ));
        }
        let instances = identities(&self.transport_instances, &transports)?;
        let addresses = public_addresses(&self.physical_ips)?;
        if self.verified && (addresses.is_empty() || proof_reference.is_none()) {
            return Err(refused(
                "route_evidence_required",
                "Verified routes require physical IP evidence and a proof reference",
            ));
        }
        Ok(NewRoute {
            id: self.id,
            expected_revision: self.expected_revision,
            name,
            class: self.traffic_class.as_str(),
            tier: self.trust_tier.as_str(),
            critical: self.critical,
            instances,
            addresses,
            proof_reference,
            verified: self.verified,
        })
    }
}

impl NewRoute {
    fn has_purpose_of(&self, route: &MailRoute) -> bool {
        route.traffic_class == self.class
            && route.trust_tier == self.tier
            && route.critical == self.critical
    }

    fn shares_with(&self, route: &MailRoute) -> bool {
        let same_pool = |own: &Identity| {
            route.instance_snapshot.iter().any(|other| {
                other.kind == own.kind
                    && other.server_id == own.server_id
                    && other.pool_id == own.pool_id
            })
        };
        self.addresses
            .iter()
            .any(|address| route.physical_ips.contains(address))
            || self.instances.iter().any(same_pool)
    }

    fn revision_after(&self, id: Uuid, existing: &[MailRoute]) -> Result<i32> {
        let earlier = existing.iter().filter(|route| route.id == id);
        let latest = earlier
            .clone()
            .map(|route| route.revision)
            .max()
            .unwrap_or(0);
        if latest != self.expected_revision {
            return Err(fail(
                StatusCode::CONFLICT,
                "route_revision_conflict",
                "Mail route changed; refresh before editing",
            )
            .hint(format!("The current revision is {latest}.")));
        }
        if earlier.clone().any(|route| !self.has_purpose_of(route)) {
            return Err(refused(
                "route_purpose_immutable",
                "Route purpose cannot change across revisions",
            ));
        }
        if existing
            .iter()
            .any(|route| !self.has_purpose_of(route) && self.shares_with(route))
        {
            return Err(refused(
                "route_pool_overlap",
                "Physical IPs and server pools cannot cross traffic, trust, or critical boundaries",
            ));
        }
        Ok(latest + 1)
    }

    async fn insert(
        &self,
        tx: &mut Tx,
        id: Uuid,
        revision: i32,
        actor_id: Uuid,
    ) -> sqlx::Result<MailRoute> {
        let names: Vec<&str> = self.instances.iter().map(|one| one.id.as_str()).collect();
        sqlx::query_as(
            "insert into mail_routes(id, revision, name, traffic_class, trust_tier, critical,
                transport_instances, instance_snapshot, physical_ips, proof_reference, verified_at, created_by)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $11 then now() end, $12)
             returning *",
        )
        .bind(id)
        .bind(revision)
        .bind(&self.name)
        .bind(self.class)
        .bind(self.tier)
        .bind(self.critical)
        .bind(Stored(names))
        .bind(Stored(&self.instances))
        .bind(Stored(&self.addresses))
        .bind(&self.proof_reference)
        .bind(self.verified)
        .bind(actor_id.to_string())
        .fetch_one(&mut **tx)
        .await
    }
}

async fn create(
    State(app): State<App>,
    operator: Operator,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<MailRoute>)> {
    let reason = reason(&input.reason)?;
    let new = input.check(&app)?;
    let id = new.id.unwrap_or_else(Uuid::new_v4);
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    advisory_lock(tx, REGISTRY).await?;
    let existing: Vec<MailRoute> = sqlx::query_as("select * from mail_routes")
        .fetch_all(&mut **tx)
        .await?;
    let revision = new.revision_after(id, &existing)?;
    let route = new.insert(tx, id, revision, operator.actor_id).await?;
    change
        .commit(Record::Route {
            id,
            revision,
            action: "operator.mail_route.created",
            metadata: json!({"reason": reason, "route": route}),
        })
        .await?;
    Ok((StatusCode::CREATED, Json(route)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Disable {
    reason: String,
}

pub fn no_route() -> ApiError {
    ApiError::not_found("Mail route revision").code("route_not_found")
}

async fn disable(
    State(app): State<App>,
    operator: Operator,
    Place((id, revision)): Place<(Uuid, i32)>,
    Body(input): Body<Disable>,
) -> Result<(StatusCode, Json<MailRoute>)> {
    if revision < 1 {
        return Err(bad("The revision must be 1 or more."));
    }
    let reason = reason(&input.reason)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    advisory_lock(tx, REGISTRY).await?;
    let route: MailRoute = sqlx::query_as(
        "update mail_routes set disabled_at = coalesce(disabled_at, now())
         where id = $1 and revision = $2 returning *",
    )
    .bind(id)
    .bind(revision)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(no_route)?;
    change
        .commit(Record::Route {
            id,
            revision,
            action: "operator.mail_route.disabled",
            metadata: json!({"reason": reason}),
        })
        .await?;
    Ok((StatusCode::CREATED, Json(route)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_are_public_canonical_and_unique() {
        let read = |values: &[&str]| {
            public_addresses(
                &values
                    .iter()
                    .map(|value| (*value).to_owned())
                    .collect::<Vec<_>>(),
            )
        };
        assert_eq!(
            read(&["8.8.8.8", "::ffff:8.8.8.8", "2606:4700:0::1111", "1.1.1.1"]).unwrap(),
            ["1.1.1.1", "2606:4700::1111", "8.8.8.8"]
        );
        for refused in [
            "10.0.0.1",
            "127.0.0.1",
            "::1",
            "::ffff:10.0.0.1",
            "example.com",
            "8.8",
        ] {
            let error = read(&[refused]).unwrap_err();
            assert_eq!(error.code, Some("route_invalid_ip"), "{refused}");
        }
    }

    #[test]
    fn transport_names_are_plain() {
        assert!(is_identifier("ses-main.v1:a_b"));
        for refused in ["", "-a", "a b", "é"] {
            assert!(!is_identifier(refused), "{refused:?}");
        }
        assert!(!is_identifier(&"a".repeat(129)));
    }
}

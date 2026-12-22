use crate::organizations::read_only;
use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{App, Result, db::Tx};
use flare_delivery::transports::Transports;
use serde::Serialize;
use sqlx::{FromRow, types::Json as Stored};
use std::collections::{BTreeSet, HashMap};
use uuid::Uuid;

const HEARTBEAT_LASTS_SECONDS: f64 = 30.0;

pub fn router() -> Router<App> {
    Router::new().route("/v1/operator/health", get(health))
}

#[derive(Serialize)]
struct Health {
    checked_at: DateTime<Utc>,
    engine: Option<Engine>,
    mail: Mail,
    webhooks: Webhooks,
    received: Received,
    transports: Vec<Transport>,
    alerts: Alerts,
}

#[derive(Serialize, FromRow)]
struct Engine {
    engine: String,
    renewed_at: DateTime<Utc>,
    active: bool,
}

#[derive(Serialize, FromRow)]
struct Mail {
    waiting: i64,
    oldest_seconds: f64,
    held: i64,
    scheduled: i64,
    in_progress: i64,
    failed_last_hour: i64,
}

#[derive(Serialize, FromRow)]
struct Webhooks {
    waiting: i64,
    pending: i64,
    oldest_seconds: f64,
}

#[derive(Serialize, FromRow)]
struct Received {
    waiting: i64,
    oldest_seconds: f64,
}

#[derive(Serialize)]
struct Transport {
    id: String,
    kind: Option<String>,
    state: &'static str,
    accepted_last_hour: i64,
    failed_last_hour: i64,
    last_attempt_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    routes: Vec<String>,
}

#[derive(Clone, FromRow)]
struct Recent {
    instance_id: String,
    accepted: i64,
    failed: i64,
    last_attempt_at: DateTime<Utc>,
    last_error: Option<String>,
}

#[derive(FromRow)]
struct Route {
    name: String,
    revision: i32,
    transport_instances: Stored<Vec<String>>,
}

#[derive(Serialize)]
struct Alerts {
    open: i64,
    latest: Vec<Alert>,
}

#[derive(Serialize, FromRow)]
struct Alert {
    id: Uuid,
    kind: String,
    message: String,
    created_at: DateTime<Utc>,
    org_id: Uuid,
    organization: String,
    environment: String,
}

fn configured(app: &App) -> Option<HashMap<String, String>> {
    let transports = Transports::from_config(&app.config)
        .inspect_err(
            |error| tracing::warn!(error = %format!("{error:#}"), "transports cannot be read"),
        )
        .ok()?;
    Some(
        transports
            .ids()
            .iter()
            .filter_map(|id| transports.find(id))
            .map(|found| (found.identity.id.clone(), found.identity.kind.clone()))
            .collect(),
    )
}

fn state(
    configured: Option<&HashMap<String, String>>,
    id: &str,
    recent: Option<&Recent>,
) -> &'static str {
    let Some(configured) = configured else {
        return "unknown";
    };
    if !configured.contains_key(id) {
        return "missing";
    }
    match recent {
        None => "idle",
        Some(recent) if recent.failed == 0 => "working",
        Some(recent) if recent.accepted > 0 => "degraded",
        Some(_) => "failing",
    }
}

async fn transports(app: &App, tx: &mut Tx) -> sqlx::Result<Vec<Transport>> {
    let recent: Vec<Recent> = sqlx::query_as(
        "select instance_id, count(*) filter (where status = 'accepted') as accepted,
            count(*) filter (where status in ('transient_failure', 'permanent_failure', 'ambiguous')) as failed,
            max(started_at) as last_attempt_at,
            (array_agg(error order by started_at desc)
                filter (where error is not null))[1] as last_error
         from transport_attempts
         where started_at > now() - interval '1 hour' and instance_id is not null group by instance_id",
    )
    .fetch_all(&mut **tx)
    .await?;
    let routes: Vec<Route> = sqlx::query_as(
        "select name, revision, transport_instances from mail_routes
         where disabled_at is null and verified_at is not null order by name, revision",
    )
    .fetch_all(&mut **tx)
    .await?;
    let configured = configured(app);
    let mut ids: BTreeSet<String> = configured
        .iter()
        .flatten()
        .map(|(id, _)| id.clone())
        .collect();
    ids.extend(
        routes
            .iter()
            .flat_map(|route| route.transport_instances.0.clone()),
    );
    Ok(ids
        .into_iter()
        .map(|id| {
            let recent = recent.iter().find(|recent| recent.instance_id == id);
            Transport {
                kind: configured
                    .as_ref()
                    .and_then(|known| known.get(&id).cloned()),
                state: state(configured.as_ref(), &id, recent),
                accepted_last_hour: recent.map_or(0, |recent| recent.accepted),
                failed_last_hour: recent.map_or(0, |recent| recent.failed),
                last_attempt_at: recent.map(|recent| recent.last_attempt_at),
                last_error: recent.and_then(|recent| recent.last_error.clone()),
                routes: routes
                    .iter()
                    .filter(|route| route.transport_instances.0.contains(&id))
                    .map(|route| format!("{} (revision {})", route.name, route.revision))
                    .collect(),
                id,
            }
        })
        .collect())
}

async fn health(State(app): State<App>) -> Result<Json<Health>> {
    let mut tx = read_only(&app).await?;
    let engine = sqlx::query_as(
        "select engine, renewed_at, renewed_at > now() - make_interval(secs => $1) as active
         from mail_engine where id = 1",
    )
    .bind(HEARTBEAT_LASTS_SECONDS)
    .fetch_optional(&mut *tx)
    .await?;
    let mail = sqlx::query_as(
        "select count(*) filter (where due) as waiting,
            coalesce(extract(epoch from now() - min(due_at) filter (where due)), 0)::float8 as oldest_seconds,
            count(*) filter (where status = 'held') as held,
            count(*) filter (where status <> 'held' and not due and claim_id is null) as scheduled,
            count(*) filter (where claim_id is not null) as in_progress,
            (select count(*) from messages where status = 'failed'
                and delivery_finished_at > now() - interval '1 hour') as failed_last_hour
         from (select status, claim_id, greatest(next_attempt_at, scheduled_at) as due_at,
                claim_id is null and status <> 'held' and next_attempt_at <= now() and scheduled_at <= now() as due
            from messages where delivery_finished_at is null
                and status in ('queued', 'scheduled', 'held', 'sent', 'delivery_delayed')) unfinished",
    )
    .fetch_one(&mut *tx)
    .await?;
    let webhooks = sqlx::query_as(
        "select count(*) filter (where due) as waiting, count(*) as pending,
            coalesce(extract(epoch from now() - min(next_attempt_at) filter (where due)), 0)::float8 as oldest_seconds
         from (select d.next_attempt_at, w.enabled and d.next_attempt_at <= now() as due
            from webhook_deliveries d join webhook_endpoints w on w.id = d.endpoint_id
            where d.status = 'pending') pending",
    )
    .fetch_one(&mut *tx)
    .await?;
    let received = sqlx::query_as(
        "select count(*) as waiting,
            coalesce(extract(epoch from now() - min(created_at)), 0)::float8 as oldest_seconds
         from inbound_messages where status = 'pending'",
    )
    .fetch_one(&mut *tx)
    .await?;
    let transports = transports(&app, &mut tx).await?;
    let open: i64 =
        sqlx::query_scalar("select count(*) from operation_alerts where resolved_at is null")
            .fetch_one(&mut *tx)
            .await?;
    let latest = sqlx::query_as(
        "select a.id, a.kind, a.message, a.created_at, o.id as org_id, o.name as organization,
            e.name as environment
         from operation_alerts a join organizations o on o.id = a.org_id
         join environments e on e.id = a.environment_id and e.org_id = a.org_id
         where a.resolved_at is null order by a.created_at desc limit 50",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(Health {
        checked_at: Utc::now(),
        engine,
        mail,
        webhooks,
        received,
        transports,
        alerts: Alerts { open, latest },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_transport_state_follows_its_last_hour() {
        let known = HashMap::from([("a".to_owned(), "smtp".to_owned())]);
        let recent = |accepted, failed| Recent {
            instance_id: "a".into(),
            accepted,
            failed,
            last_attempt_at: Utc::now(),
            last_error: None,
        };
        let of = |id: &str, recent: Option<Recent>| state(Some(&known), id, recent.as_ref());
        assert_eq!(state(None, "a", None), "unknown");
        assert_eq!(of("b", None), "missing");
        assert_eq!(of("a", None), "idle");
        assert_eq!(of("a", Some(recent(0, 0))), "working");
        assert_eq!(of("a", Some(recent(2, 1))), "degraded");
        assert_eq!(of("a", Some(recent(0, 1))), "failing");
    }
}

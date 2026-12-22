use crate::{
    actors::Actors,
    events::{Event, OutboxRow, check_filters, enrich, push_filters},
    fields::Fields,
    range,
};
use axum::{
    Json, Router,
    extract::State,
    http::HeaderMap,
    response::{
        IntoResponse, Response, Sse,
        sse::{Event as Frame, KeepAlive},
    },
    routing::get,
};
use chrono::{DateTime, Utc};
use dashmap::DashMap;
use flare_core::{ApiError, App, Listing, Params, Principal, Result, Tenant, auth::Actor};
use futures::{StreamExt, stream};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use std::{
    collections::HashMap,
    convert::Infallible,
    sync::LazyLock,
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_STREAMS: usize = 20;
const BATCH: i64 = 200;
const POLL: Duration = Duration::from_secs(1);
const RECHECK: Duration = Duration::from_secs(30);
const HEARTBEAT: Duration = Duration::from_secs(15);
const RECONNECT: Duration = Duration::from_secs(2);
const LATE: chrono::Duration = chrono::Duration::seconds(10);

static OPEN: LazyLock<DashMap<Tenant, usize>> = LazyLock::new(DashMap::new);

pub fn router() -> Router<App> {
    Router::new()
        .route("/stream", get(live))
        .route("/activity", get(activity))
}

struct Slot(Tenant);

impl Slot {
    fn take(tenant: Tenant) -> Result<Self> {
        let mut open = OPEN.entry(tenant).or_default();
        if *open >= MAX_STREAMS {
            return Err(ApiError::too_many(
                "too_many_streams",
                format!("An environment can have up to {MAX_STREAMS} open event streams."),
                5,
            )
            .hint("Close a stream you no longer use, or share one stream between consumers."));
        }
        *open += 1;
        drop(open);
        Ok(Self(tenant))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(mut open) = OPEN.get_mut(&self.0) {
            *open = open.saturating_sub(1);
        }
        OPEN.remove_if(&self.0, |_, open| *open == 0);
    }
}

struct Listener {
    app: App,
    principal: Principal,
    types: Vec<String>,
    floor: (DateTime<Utc>, Uuid),
    newest: DateTime<Utc>,
    sent: HashMap<Uuid, DateTime<Utc>>,
    checked: Instant,
    more: bool,
    _slot: Slot,
}

impl Listener {
    async fn next(&mut self) -> Result<Vec<Event>> {
        loop {
            if !self.more {
                let _ = tokio::time::timeout(POLL, self.app.events_ready.notified()).await;
            }
            if self.checked.elapsed() >= RECHECK {
                if !still_allowed(&self.app, &self.principal).await? {
                    return Ok(Vec::new());
                }
                self.checked = Instant::now();
            }
            let events = self.poll().await?;
            if !events.is_empty() {
                return Ok(events);
            }
        }
    }

    async fn poll(&mut self) -> Result<Vec<Event>> {
        let since = self.newest - LATE;
        self.sent.retain(|_, at| *at > since);
        let sent: Vec<Uuid> = self.sent.keys().copied().collect();
        let mut query = QueryBuilder::<Postgres>::new(
            "select id, type, data, created_at, target_endpoint_id from event_outbox
             where not test and created_at > ",
        );
        query.push_bind(since);
        push_after(&mut query, self.floor);
        query.push(" and id <> all(").push_bind(sent).push(")");
        push_filters(&mut query, "type", &self.types);
        query
            .push(" order by created_at, id limit ")
            .push_bind(BATCH);
        let mut tx = self.app.tenant(self.principal.tenant).await?;
        let rows: Vec<OutboxRow> = query.build_query_as().fetch_all(&mut *tx).await?;
        self.more = rows.len() as i64 == BATCH;
        for row in &rows {
            self.sent.insert(row.id, row.created_at);
            self.newest = self.newest.max(row.created_at);
        }
        let events = enrich(&mut tx, rows).await?;
        tx.commit().await?;
        Ok(events)
    }
}

fn push_after(query: &mut QueryBuilder<Postgres>, (at, id): (DateTime<Utc>, Uuid)) {
    query
        .push(" and (created_at, id) > (")
        .push_bind(at)
        .push(", ")
        .push_bind(id)
        .push(")");
}

async fn still_allowed(app: &App, principal: &Principal) -> sqlx::Result<bool> {
    match principal.actor {
        Actor::ApiKey { key_id } => {
            sqlx::query_scalar(
                "select exists(select 1 from api_keys where id = $1 and revoked_at is null
                    and (expires_at is null or expires_at > now()))",
            )
            .bind(key_id)
            .fetch_one(&app.db)
            .await
        }
        Actor::Session {
            user_id,
            session_id,
        } => {
            sqlx::query_scalar(
                "select exists(select 1 from sessions s
                    join memberships m on m.user_id = s.user_id and m.org_id = $3
                    where s.id = $1 and s.user_id = $2 and s.revoked_at is null and s.expires_at > now())",
            )
            .bind(session_id)
            .bind(user_id)
            .bind(principal.tenant.org_id)
            .fetch_one(&app.db)
            .await
        }
    }
}

async fn start(app: &App, tenant: Tenant, resume: Option<Uuid>) -> Result<(DateTime<Utc>, Uuid)> {
    let mut tx = app.tenant(tenant).await?;
    let resumed: Option<DateTime<Utc>> =
        sqlx::query_scalar("select created_at from event_outbox where id = $1")
            .bind(resume)
            .fetch_optional(&mut *tx)
            .await?;
    let floor = match (resumed, resume) {
        (Some(at), Some(id)) => (at, id),
        _ => {
            let now = sqlx::query_scalar("select now()")
                .fetch_one(&mut *tx)
                .await?;
            (now, Uuid::nil())
        }
    };
    tx.commit().await?;
    Ok(floor)
}

fn types(fields: &Fields) -> Result<Vec<String>> {
    let types = ["events", "types", "type"]
        .map(|name| fields.list(name))
        .concat();
    if !types.is_empty() {
        check_filters(&types)?;
    }
    Ok(types)
}

async fn live(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Response> {
    let fields = Fields(query);
    let types = types(&fields)?;
    let resume = headers
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .or_else(|| fields.one("last_event_id"))
        .and_then(|value| value.parse().ok());
    let slot = Slot::take(principal.tenant)?;
    let floor = start(&app, principal.tenant, resume).await?;
    let listener = Listener {
        app,
        principal,
        types,
        floor,
        newest: floor.0,
        sent: HashMap::new(),
        checked: Instant::now(),
        more: true,
        _slot: slot,
    };
    let hello = Frame::default().retry(RECONNECT).comment("connected");
    let frames = stream::unfold(listener, |mut listener| async move {
        match listener.next().await {
            Ok(events) if events.is_empty() => None,
            Ok(events) => Some((stream::iter(events.into_iter().map(frame)), listener)),
            Err(error) => {
                tracing::warn!(%error, "event stream ended");
                None
            }
        }
    })
    .flatten();
    let frames = stream::iter([hello]).chain(frames).map(Ok::<_, Infallible>);
    let mut response = Sse::new(frames)
        .keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat"))
        .into_response();
    response.headers_mut().insert(
        "x-accel-buffering",
        axum::http::HeaderValue::from_static("no"),
    );
    Ok(response)
}

fn frame(event: Event) -> Frame {
    Frame::default()
        .id(event.id.to_string())
        .event(&event.kind)
        .data(event.payload().to_string())
}

async fn activity(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Listing<Value>>> {
    let fields = Fields(query);
    let page = fields.page()?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select id, type, data, created_at, target_endpoint_id, actor from event_outbox where not test",
    );
    push_filters(&mut query, "type", &types(&fields)?);
    if let Some(id) = fields.parsed::<Uuid>("email_id", "a valid UUID")? {
        query
            .push(" and data->>'email_id' = ")
            .push_bind(id.to_string());
    }
    let (from, to) = range::window(fields.one("from"), fields.one("to"))?;
    if let Some(from) = from {
        query.push(" and created_at >= ").push_bind(from);
    }
    if let Some(to) = to {
        query.push(" and created_at < ").push_bind(to);
    }
    page.push(&mut query, "event_outbox");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<OutboxRow> = query.build_query_as().fetch_all(&mut *tx).await?;
    let Listing { has_more, data, .. } = page.finish(rows);
    let events = enrich(&mut tx, data).await?;
    let actors = Actors::load(&app, &mut tx, &events).await?;
    tx.commit().await?;
    Ok(Json(Listing {
        object: "list",
        has_more,
        data: events
            .iter()
            .map(|event| {
                let mut entry = event.payload();
                entry["actor"] = actors.describe(event.actor.as_deref());
                entry
            })
            .collect(),
    }))
}

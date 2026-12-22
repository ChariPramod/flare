use super::{
    items::{self, Notification},
    reader::Reader,
};
use axum::{
    extract::State,
    http::{HeaderMap, HeaderValue},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event as Frame, KeepAlive},
    },
};
use chrono::{DateTime, SecondsFormat, Utc};
use dashmap::DashMap;
use flare_core::{ApiError, App, Result, Tenant};
use futures::{StreamExt, stream};
use serde_json::json;
use std::{collections::HashMap, convert::Infallible, sync::LazyLock, time::Duration};
use tokio::sync::broadcast::{self, Receiver, Sender};
use uuid::Uuid;

const MAX_STREAMS: usize = 10;
const BATCH: i64 = 100;
const POLL: Duration = Duration::from_secs(5);
const HEARTBEAT: Duration = Duration::from_secs(15);
const RECONNECT: Duration = Duration::from_secs(2);
const LATE: chrono::Duration = chrono::Duration::seconds(10);

type Address = (Tenant, String);

static OPEN: LazyLock<DashMap<Address, usize>> = LazyLock::new(DashMap::new);
static CHANGES: LazyLock<Sender<Address>> = LazyLock::new(|| broadcast::channel(1024).0);

pub fn announce(tenant: Tenant, subscriber_id: &str) {
    if CHANGES.receiver_count() > 0 {
        let _ = CHANGES.send((tenant, subscriber_id.to_owned()));
    }
}

struct Slot(Address);

impl Slot {
    fn take(address: Address) -> Result<Self> {
        let mut open = OPEN.entry(address.clone()).or_default();
        if *open >= MAX_STREAMS {
            return Err(ApiError::too_many(
                "too_many_streams",
                format!("A subscriber can have up to {MAX_STREAMS} open inbox streams."),
                5,
            ));
        }
        *open += 1;
        drop(open);
        Ok(Self(address))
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
    reader: Reader,
    changes: Receiver<Address>,
    floor: DateTime<Utc>,
    newest: DateTime<Utc>,
    sent: HashMap<Uuid, DateTime<Utc>>,
    unread: Option<i64>,
    slot: Slot,
}

impl Listener {
    async fn wait(&mut self) {
        let changed = async {
            loop {
                match self.changes.recv().await {
                    Ok(address) if address != self.slot.0 => {}
                    _ => return,
                }
            }
        };
        let _ = tokio::time::timeout(POLL, changed).await;
    }

    async fn next(&mut self) -> Result<Option<Vec<Frame>>> {
        loop {
            if self.unread.is_some() {
                self.wait().await;
            }
            if !self.reader.identity.is_current(Utc::now()) {
                return Ok(None);
            }
            let Some(frames) = self.poll().await? else {
                return Ok(None);
            };
            if !frames.is_empty() {
                return Ok(Some(frames));
            }
        }
    }

    async fn poll(&mut self) -> Result<Option<Vec<Frame>>> {
        let since = (self.newest - LATE).max(self.floor);
        let mut tx = self.app.tenant(self.reader.tenant).await?;
        if !self.reader.exists(&mut tx).await? {
            return Ok(None);
        }
        let items = items::changed(&mut tx, &self.reader.id, since, &self.sent, BATCH).await?;
        let unread = items::unread(&mut tx, &self.reader.id).await?;
        tx.commit().await?;
        let mut frames = Vec::new();
        for item in items {
            self.newest = self.newest.max(item.updated_at);
            self.sent.insert(item.id, item.updated_at);
            let id = item.updated_at.to_rfc3339_opts(SecondsFormat::Micros, true);
            let data = json!(Notification::from(item)).to_string();
            frames.push(Frame::default().id(id).event("notification").data(data));
        }
        let since = self.newest - LATE;
        self.sent.retain(|_, at| *at > since);
        if self.unread != Some(unread) {
            self.unread = Some(unread);
            let data = json!({"object": "inbox_unread_count", "unread": unread}).to_string();
            frames.push(Frame::default().event("unread_count").data(data));
        }
        Ok(Some(frames))
    }
}

pub async fn stream(
    State(app): State<App>,
    reader: Reader,
    headers: HeaderMap,
) -> Result<Response> {
    let slot = Slot::take((reader.tenant, reader.id.clone()))?;
    let changes = CHANGES.subscribe();
    let now: DateTime<Utc> = sqlx::query_scalar("select clock_timestamp()")
        .fetch_one(&app.db)
        .await?;
    let floor = headers
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
        .map_or(now, |resume| resume.to_utc());
    let listener = Listener {
        app,
        reader,
        changes,
        floor,
        newest: floor,
        sent: HashMap::new(),
        unread: None,
        slot,
    };
    let frames = stream::unfold(listener, |mut listener| async move {
        match listener.next().await {
            Ok(None) => None,
            Ok(Some(frames)) => Some((stream::iter(frames), listener)),
            Err(error) => {
                tracing::warn!(%error, "inbox stream ended");
                None
            }
        }
    })
    .flatten();
    let hello = Frame::default().retry(RECONNECT).comment("connected");
    let frames = stream::iter([hello]).chain(frames).map(Ok::<_, Infallible>);
    let mut response = Sse::new(frames)
        .keep_alive(KeepAlive::new().interval(HEARTBEAT).text("heartbeat"))
        .into_response();
    response
        .headers_mut()
        .insert("x-accel-buffering", HeaderValue::from_static("no"));
    Ok(response)
}

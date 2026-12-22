use crate::{
    feedback::EMAILED_SOURCES,
    policy::{evaluate_feedback, lock_policy},
    state::{State, summarize},
    suppression, visitor,
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, Tenant, db::Tx};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::types::Json;
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventKind {
    Sent,
    Delivered,
    DeliveryDelayed,
    Bounced,
    Complained,
    Opened,
    Clicked,
    Failed,
}

impl EventKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Sent => "sent",
            Self::Delivered => "delivered",
            Self::DeliveryDelayed => "delivery_delayed",
            Self::Bounced => "bounced",
            Self::Complained => "complained",
            Self::Opened => "opened",
            Self::Clicked => "clicked",
            Self::Failed => "failed",
        }
    }

    fn state(self) -> Option<State> {
        match self {
            Self::Opened | Self::Clicked => None,
            _ => Some(State::parse(self.as_str())),
        }
    }

    fn is_feedback(self) -> bool {
        matches!(self, Self::Bounced | Self::Complained)
    }
}

#[derive(Clone, Debug)]
pub struct DeliveryEvent {
    pub tenant: Tenant,
    pub message_id: Uuid,
    pub recipient: Option<String>,
    pub kind: EventKind,
    pub source: String,
    pub source_id: String,
    pub occurred_at: DateTime<Utc>,
    pub data: Value,
}

#[derive(Clone, Debug)]
pub(crate) struct Change {
    pub recipient: Option<String>,
    pub kind: EventKind,
    pub source: String,
    pub source_id: String,
    pub occurred_at: DateTime<Utc>,
    pub data: Value,
    pub retrying: bool,
}

impl Change {
    pub fn is_verified(&self) -> bool {
        !EMAILED_SOURCES.contains(&self.source.as_str())
    }
}

pub async fn record(app: &App, event: DeliveryEvent) -> Result<bool> {
    let change = Change {
        recipient: event.recipient,
        kind: event.kind,
        source: event.source,
        source_id: event.source_id,
        occurred_at: event.occurred_at,
        data: event.data,
        retrying: false,
    };
    let recorded = record_all(app, event.tenant, event.message_id, vec![change]).await?;
    Ok(recorded > 0)
}

pub(crate) async fn record_all(
    app: &App,
    tenant: Tenant,
    message_id: Uuid,
    changes: Vec<Change>,
) -> Result<usize> {
    let feedback = has_feedback(&changes);
    let mut tx = app.tenant(tenant).await?;
    if feedback {
        lock_policy(&mut tx, tenant).await?;
    }
    let recorded = apply(app, &mut tx, tenant, message_id, changes).await?;
    tx.commit().await?;
    if feedback {
        evaluate_feedback(app, tenant.org_id).await?;
    }
    if recorded > 0 {
        app.events_ready.notify_waiters();
    }
    Ok(recorded)
}

pub(crate) fn has_feedback(changes: &[Change]) -> bool {
    changes.iter().any(|change| change.kind.is_feedback())
}

#[derive(sqlx::FromRow)]
struct MessageRow {
    status: String,
    last_event: Option<String>,
    started: bool,
}

#[derive(sqlx::FromRow)]
struct RecipientRow {
    address: String,
    status: String,
    uncertain: bool,
}

#[derive(Serialize)]
struct RecipientUpdate {
    address: String,
    #[serde(serialize_with = "state_name")]
    status: State,
    #[serde(skip)]
    uncertain: bool,
    #[serde(skip)]
    touched: bool,
    sent_at: Option<DateTime<Utc>>,
    delivered_at: Option<DateTime<Utc>>,
    opened_at: Option<DateTime<Utc>>,
    clicked_at: Option<DateTime<Utc>>,
    bounced_at: Option<DateTime<Utc>>,
    complained_at: Option<DateTime<Utc>>,
    opens: i32,
    clicks: i32,
    error: Option<String>,
}

fn state_name<S: serde::Serializer>(state: &State, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(state.as_str())
}

impl RecipientUpdate {
    fn new(row: RecipientRow) -> Self {
        Self {
            address: row.address,
            status: State::parse(&row.status),
            uncertain: row.uncertain,
            touched: false,
            sent_at: None,
            delivered_at: None,
            opened_at: None,
            clicked_at: None,
            bounced_at: None,
            complained_at: None,
            opens: 0,
            clicks: 0,
            error: None,
        }
    }

    fn advance(&mut self, next: State, started: bool) {
        let accepted = (self.status == State::Queued && started)
            || (self.status == State::Failed && self.uncertain);
        let current = if accepted { State::Sent } else { self.status };
        if current.allows(next) || (accepted && next == State::Sent) {
            self.status = next;
        }
    }

    fn absorb(&mut self, change: &Change, started: bool) {
        self.touched = true;
        let at = change.occurred_at;
        let counted = !is_automated(&change.data);
        match change.kind {
            EventKind::Sent => self.sent_at = Some(at),
            EventKind::Delivered => self.delivered_at = Some(at),
            EventKind::Bounced => self.bounced_at = Some(at),
            EventKind::Complained => self.complained_at = Some(at),
            EventKind::Opened if counted => {
                self.opened_at.get_or_insert(at);
                self.opens += 1;
            }
            EventKind::Clicked if counted => {
                self.clicked_at.get_or_insert(at);
                self.clicks += 1;
            }
            _ => {}
        }
        if let Some(detail) = detail(change) {
            self.error = Some(detail);
        }
        if let Some(next) = change.kind.state()
            && !change.retrying
        {
            self.advance(next, started);
        }
    }
}

fn is_automated(data: &Value) -> bool {
    data["automated"] == true
}

fn detail(change: &Change) -> Option<String> {
    let text = match change.kind {
        EventKind::Bounced => &change.data["bounce"]["message"],
        EventKind::Failed => &change.data["failed"]["reason"],
        EventKind::DeliveryDelayed => &change.data["delay"]["message"],
        _ => return None,
    };
    text.as_str().map(str::to_owned)
}

pub(crate) async fn apply(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    mut changes: Vec<Change>,
) -> Result<usize> {
    let message: MessageRow = sqlx::query_as(
        "select status, last_event, delivery_started_at is not null as started
         from messages where id = $1 for update",
    )
    .bind(message_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Email"))?;
    let rows: Vec<RecipientRow> = sqlx::query_as(
        "select r.address, r.status, r.status = 'failed' and exists(select 1 from transport_attempts a
            where a.message_id = r.message_id and a.status = 'ambiguous' and a.recipients ? r.address) as uncertain
         from message_recipients r where r.message_id = $1 order by r.address for update of r",
    )
    .bind(message_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut recipients: Vec<RecipientUpdate> = rows.into_iter().map(RecipientUpdate::new).collect();
    for change in &mut changes {
        if !change.data.is_object() {
            change.data = json!({});
        }
        if change.recipient.is_none() && recipients.len() == 1 {
            change.recipient = Some(recipients[0].address.clone());
        }
        let known = change
            .recipient
            .as_ref()
            .is_none_or(|address| recipients.iter().any(|known| known.address == *address));
        if !known {
            return Err(ApiError::validation(
                "The event recipient does not belong to this email.",
            ));
        }
        visitor::annotate(&mut change.data);
        if let Some(classification) = suppression::classify(change) {
            change.data["classification"] = classification.into();
        }
    }
    let fresh = insert_events(tx, tenant, message_id, changes).await?;
    if fresh.is_empty() {
        return Ok(0);
    }
    for change in &fresh {
        for recipient in recipients.iter_mut().filter(|recipient| {
            change
                .recipient
                .as_ref()
                .is_none_or(|address| *address == recipient.address)
        }) {
            if change.recipient.is_some() || change.kind.state().is_some() {
                recipient.absorb(change, message.started);
            }
        }
        if change.kind.is_feedback()
            && let Some(address) = &change.recipient
        {
            suppression::react(app, tx, tenant, message_id, address, change).await?;
        }
    }
    update_recipients(tx, message_id, &recipients).await?;
    update_message(tx, message_id, &message, &recipients, &fresh).await?;
    let outgoing = fresh
        .iter()
        .map(|change| {
            let mut data = change.data.clone();
            data["email_id"] = message_id.to_string().into();
            if let Some(recipient) = &change.recipient {
                data["recipient"] = recipient.as_str().into();
            }
            (format!("email.{}", change.kind.as_str()), data)
        })
        .collect();
    emit_all(tx, tenant, outgoing).await?;
    Ok(fresh.len())
}

async fn insert_events(
    tx: &mut Tx,
    tenant: Tenant,
    message_id: Uuid,
    changes: Vec<Change>,
) -> Result<Vec<Change>> {
    let column = |read: fn(&Change) -> String| changes.iter().map(read).collect::<Vec<_>>();
    let recipients: Vec<Option<String>> = changes.iter().map(|c| c.recipient.clone()).collect();
    let data: Vec<Json<Value>> = changes
        .iter()
        .map(|change| {
            let mut data = change.data.clone();
            data["occurred_at"] = json!(change.occurred_at);
            Json(data)
        })
        .collect();
    let inserted: Vec<(String, String)> = sqlx::query_as(
        "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data, created_at)
         select $1, $2, $3, e.source, e.source_id, e.type, e.recipient, e.data,
            clock_timestamp() + e.position * interval '1 microsecond'
         from unnest($4::text[], $5::text[], $6::text[], $7::text[], $8::jsonb[])
            with ordinality as e(source, source_id, type, recipient, data, position)
         on conflict (source, source_id) do nothing returning source, source_id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(message_id)
    .bind(column(|change| change.source.clone()))
    .bind(column(|change| change.source_id.clone()))
    .bind(column(|change| change.kind.as_str().to_owned()))
    .bind(recipients)
    .bind(data)
    .fetch_all(&mut **tx)
    .await?;
    let mut inserted: HashSet<(String, String)> = inserted.into_iter().collect();
    let mut fresh = Vec::with_capacity(inserted.len());
    for change in changes {
        let is_new = inserted.remove(&(change.source.clone(), change.source_id.clone()));
        if is_new && !is_repeated_feedback(tx, message_id, &change).await? {
            fresh.push(change);
        }
    }
    Ok(fresh)
}

async fn is_repeated_feedback(
    tx: &mut Tx,
    message_id: Uuid,
    change: &Change,
) -> sqlx::Result<bool> {
    if !change.kind.is_feedback() {
        return Ok(false);
    }
    sqlx::query_scalar(
        "select exists(select 1 from delivery_events
            where message_id = $1 and recipient is not distinct from $2 and type = $3
                and (source, source_id) is distinct from ($4, $5)
                and (type = 'complained' or data->>'classification' = $6)
                and (source <> all($7) or $4 = any($7)))",
    )
    .bind(message_id)
    .bind(&change.recipient)
    .bind(change.kind.as_str())
    .bind(&change.source)
    .bind(&change.source_id)
    .bind(change.data["classification"].as_str())
    .bind(&EMAILED_SOURCES[..])
    .fetch_one(&mut **tx)
    .await
}

async fn update_recipients(
    tx: &mut Tx,
    message_id: Uuid,
    recipients: &[RecipientUpdate],
) -> Result<()> {
    let touched: Vec<&RecipientUpdate> = recipients.iter().filter(|row| row.touched).collect();
    if touched.is_empty() {
        return Ok(());
    }
    sqlx::query(
        "update message_recipients r set status = c.status,
            sent_at = coalesce(r.sent_at, c.sent_at), delivered_at = coalesce(r.delivered_at, c.delivered_at),
            opened_at = coalesce(r.opened_at, c.opened_at), clicked_at = coalesce(r.clicked_at, c.clicked_at),
            bounced_at = coalesce(r.bounced_at, c.bounced_at), complained_at = coalesce(r.complained_at, c.complained_at),
            open_count = r.open_count + c.opens, click_count = r.click_count + c.clicks,
            error = case when c.status in ('sent', 'delivered') then null else coalesce(c.error, r.error) end
         from jsonb_to_recordset($2) as c(address text, status text, sent_at timestamptz, delivered_at timestamptz,
            opened_at timestamptz, clicked_at timestamptz, bounced_at timestamptz, complained_at timestamptz,
            opens integer, clicks integer, error text)
         where r.message_id = $1 and r.address = c.address",
    )
    .bind(message_id)
    .bind(Json(touched))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn last_event(current: &str, status: State, status_changed: bool, changes: &[Change]) -> String {
    let mut last = current.to_owned();
    let on_the_way = matches!(
        status,
        State::Sent | State::Delivered | State::DeliveryDelayed
    );
    if status_changed && !(on_the_way && matches!(current, "opened" | "clicked")) {
        status.as_str().clone_into(&mut last);
    }
    for change in changes.iter().filter(|change| !is_automated(&change.data)) {
        let ended = matches!(last.as_str(), "bounced" | "complained" | "failed");
        match change.kind {
            EventKind::Opened if !ended && last != "clicked" => "opened".clone_into(&mut last),
            EventKind::Clicked if !ended => "clicked".clone_into(&mut last),
            _ => {}
        }
    }
    last
}

async fn update_message(
    tx: &mut Tx,
    message_id: Uuid,
    message: &MessageRow,
    recipients: &[RecipientUpdate],
    changes: &[Change],
) -> Result<()> {
    let states: Vec<State> = recipients.iter().map(|row| row.status).collect();
    let moved = changes.iter().any(|change| change.kind.state().is_some());
    let retrying = changes.iter().any(|change| change.retrying)
        || message.status == State::DeliveryDelayed.as_str();
    let status = if moved {
        summarize(&states, retrying).as_str()
    } else {
        message.status.as_str()
    };
    let last = last_event(
        message.last_event.as_deref().unwrap_or(&message.status),
        State::parse(status),
        status != message.status,
        changes,
    );
    let sent_at = changes
        .iter()
        .find(|change| change.kind == EventKind::Sent)
        .map(|change| change.occurred_at);
    let error = match status {
        "failed" | "bounced" => changes.iter().rev().find_map(detail),
        _ => None,
    };
    sqlx::query(
        "update messages set status = $2, last_event = $3, sent_at = coalesce(sent_at, $4),
            error = coalesce($5, error), updated_at = now() where id = $1",
    )
    .bind(message_id)
    .bind(status)
    .bind(last)
    .bind(sent_at)
    .bind(error)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(crate) async fn emit_all(
    tx: &mut Tx,
    tenant: Tenant,
    events: Vec<(String, Value)>,
) -> sqlx::Result<()> {
    let (kinds, data): (Vec<String>, Vec<Json<Value>>) = events
        .into_iter()
        .map(|(kind, data)| (kind, Json(data)))
        .unzip();
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data, created_at)
         select $1, $2, e.type, e.data, clock_timestamp() + e.position * interval '1 microsecond'
         from unnest($3::text[], $4::jsonb[]) with ordinality as e(type, data, position)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(kinds)
    .bind(data)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub fn public_event<'a>(status: &'a str, last_event: Option<&'a str>) -> &'a str {
    match status {
        "canceled" | "failed" | "suppressed" | "bounced" | "complained" => status,
        "held" => "queued",
        _ => match last_event.unwrap_or(status) {
            "held" => "queued",
            event => event,
        },
    }
}

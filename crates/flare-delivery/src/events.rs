use chrono::{DateTime, Utc};
use flare_core::{App, Result, Tenant};
use serde_json::Value;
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

pub async fn record(_app: &App, _event: DeliveryEvent) -> Result<bool> {
    Ok(false)
}

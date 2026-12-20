use crate::{client::Flare, error::Result};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, Default, Serialize)]
pub struct Event {
    event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    contact_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    email: Option<String>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    payload: Map<String, Value>,
    #[serde(skip)]
    idempotency_key: Option<String>,
}

impl Event {
    pub fn for_email(event: impl Into<String>, email: impl Into<String>) -> Self {
        Self {
            event: event.into(),
            email: Some(email.into()),
            ..Self::default()
        }
    }

    pub fn for_contact(event: impl Into<String>, contact_id: impl Into<String>) -> Self {
        Self {
            event: event.into(),
            contact_id: Some(contact_id.into()),
            ..Self::default()
        }
    }

    pub fn payload(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.payload.insert(name.into(), value.into());
        self
    }

    pub fn idempotency_key(mut self, key: impl Into<String>) -> Self {
        self.idempotency_key = Some(key.into());
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AcceptedEvent {
    pub event: String,
}

pub struct Events<'a>(pub(crate) &'a Flare);

impl Events<'_> {
    pub async fn send(&self, event: Event) -> Result<AcceptedEvent> {
        self.0
            .post("/events/send")
            .json(&event)?
            .idempotency_key(event.idempotency_key)
            .send()
            .await
    }
}

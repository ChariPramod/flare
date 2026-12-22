use crate::{
    client::Flare,
    error::Result,
    page::{Created, Deleted, ExportFormat, List, Page},
    path::segment,
    segments::Segment,
};
use reqwest::Response;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Clone, Debug, Serialize)]
struct Reference {
    id: String,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct NewContact {
    email: String,
    #[serde(flatten)]
    fields: ContactUpdate,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    segments: Vec<Reference>,
}

impl NewContact {
    pub fn new(email: impl Into<String>) -> Self {
        Self {
            email: email.into(),
            ..Self::default()
        }
    }

    pub fn first_name(mut self, name: impl Into<String>) -> Self {
        self.fields = self.fields.first_name(name);
        self
    }

    pub fn last_name(mut self, name: impl Into<String>) -> Self {
        self.fields = self.fields.last_name(name);
        self
    }

    pub fn unsubscribed(mut self, unsubscribed: bool) -> Self {
        self.fields = self.fields.unsubscribed(unsubscribed);
        self
    }

    pub fn property(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.fields = self.fields.property(name, value);
        self
    }

    pub fn segment(mut self, id: impl Into<String>) -> Self {
        self.segments.push(Reference { id: id.into() });
        self
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct ContactUpdate {
    #[serde(skip_serializing_if = "Option::is_none")]
    first_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unsubscribed: Option<bool>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    properties: Map<String, Value>,
}

impl ContactUpdate {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn first_name(mut self, name: impl Into<String>) -> Self {
        self.first_name = Some(name.into());
        self
    }

    pub fn last_name(mut self, name: impl Into<String>) -> Self {
        self.last_name = Some(name.into());
        self
    }

    pub fn unsubscribed(mut self, unsubscribed: bool) -> Self {
        self.unsubscribed = Some(unsubscribed);
        self
    }

    pub fn property(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.properties.insert(name.into(), value.into());
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Contact {
    pub id: String,
    pub email: String,
    #[serde(default)]
    pub first_name: Option<String>,
    #[serde(default)]
    pub last_name: Option<String>,
    #[serde(default)]
    pub unsubscribed: bool,
    #[serde(default)]
    pub properties: Map<String, Value>,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ContactActivity {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub created_at: String,
    #[serde(flatten)]
    pub details: Map<String, Value>,
}

pub struct Contacts<'a>(pub(crate) &'a Flare);

impl Contacts<'_> {
    pub async fn create(&self, contact: NewContact) -> Result<Created> {
        self.0.post("/contacts").json(&contact)?.send().await
    }

    pub async fn get(&self, id_or_email: &str) -> Result<Contact> {
        self.0.get(path(id_or_email)?).send().await
    }

    pub async fn list(&self, list: List) -> Result<Page<Contact>> {
        self.0.get("/contacts").query(&list)?.send().await
    }

    pub async fn update(&self, id_or_email: &str, update: ContactUpdate) -> Result<Created> {
        self.0.patch(path(id_or_email)?).json(&update)?.send().await
    }

    pub async fn delete(&self, id_or_email: &str) -> Result<Deleted> {
        self.0.delete(path(id_or_email)?).send().await
    }

    pub async fn activity(&self, id_or_email: &str, list: List) -> Result<Page<ContactActivity>> {
        self.0
            .get(format!("{}/activity", path(id_or_email)?))
            .query(&list)?
            .send()
            .await
    }

    pub async fn export(&self, format: ExportFormat, filter: &impl Serialize) -> Result<Response> {
        self.0
            .get("/contacts/export")
            .query(&format.parameter())?
            .query(filter)?
            .timeout(None)
            .response()
            .await
    }

    pub async fn segments(&self, id_or_email: &str, list: List) -> Result<Page<Segment>> {
        self.0
            .get(format!("{}/segments", path(id_or_email)?))
            .query(&list)?
            .send()
            .await
    }

    pub async fn add_to_segment(&self, id_or_email: &str, segment_id: &str) -> Result<Created> {
        self.0
            .post(membership(id_or_email, segment_id)?)
            .send()
            .await
    }

    pub async fn remove_from_segment(
        &self,
        id_or_email: &str,
        segment_id: &str,
    ) -> Result<Deleted> {
        self.0
            .delete(membership(id_or_email, segment_id)?)
            .send()
            .await
    }
}

fn path(id_or_email: &str) -> Result<String> {
    Ok(format!("/contacts/{}", segment(id_or_email)?))
}

fn membership(id_or_email: &str, segment_id: &str) -> Result<String> {
    Ok(format!(
        "{}/segments/{}",
        path(id_or_email)?,
        segment(segment_id)?
    ))
}

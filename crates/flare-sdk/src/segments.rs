use crate::{
    client::Flare,
    contacts::Contact,
    error::Result,
    page::{Created, Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Operator {
    Eq,
    Neq,
    Contains,
    Gt,
    Lt,
    Exists,
}

#[derive(Clone, Debug, Serialize)]
struct Rule {
    field: String,
    op: Operator,
    value: Value,
}

#[derive(Clone, Debug, Serialize)]
pub struct Filter {
    mode: &'static str,
    rules: Vec<Rule>,
}

impl Filter {
    pub fn all() -> Self {
        Self {
            mode: "all",
            rules: Vec::new(),
        }
    }

    pub fn any() -> Self {
        Self {
            mode: "any",
            ..Self::all()
        }
    }

    pub fn rule(mut self, field: impl Into<String>, op: Operator, value: impl Into<Value>) -> Self {
        self.rules.push(Rule {
            field: field.into(),
            op,
            value: value.into(),
        });
        self
    }
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct SegmentDraft {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    filter: Option<Filter>,
}

impl SegmentDraft {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn filter(mut self, filter: Filter) -> Self {
        self.filter = Some(filter);
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Segment {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub filter: Option<Value>,
    #[serde(default)]
    pub created_at: Option<String>,
}

pub struct Segments<'a>(pub(crate) &'a Flare);

impl Segments<'_> {
    pub async fn create(&self, segment: SegmentDraft) -> Result<Segment> {
        self.0.post("/segments").json(&segment)?.send().await
    }

    pub async fn get(&self, id: &str) -> Result<Segment> {
        self.0
            .get(format!("/segments/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn list(&self, list: List) -> Result<Page<Segment>> {
        self.0.get("/segments").query(&list)?.send().await
    }

    pub async fn update(&self, id: &str, draft: SegmentDraft) -> Result<Created> {
        self.0
            .patch(format!("/segments/{}", segment(id)?))
            .json(&draft)?
            .send()
            .await
    }

    pub async fn delete(&self, id: &str) -> Result<Deleted> {
        self.0
            .delete(format!("/segments/{}", segment(id)?))
            .send()
            .await
    }

    pub async fn contacts(&self, id: &str, list: List) -> Result<Page<Contact>> {
        self.0
            .get(format!("/segments/{}/contacts", segment(id)?))
            .query(&list)?
            .send()
            .await
    }
}

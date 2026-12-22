use crate::{
    client::Flare,
    error::Result,
    page::{Created, Deleted, List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum VariableKind {
    String,
    Number,
    Boolean,
    Object,
    List,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Variable {
    pub key: String,
    #[serde(rename = "type")]
    pub kind: VariableKind,
    #[serde(default)]
    pub fallback_value: Value,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct TemplateDraft {
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alias: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reply_to: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    variables: Vec<Variable>,
}

impl TemplateDraft {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn alias(mut self, alias: impl Into<String>) -> Self {
        self.alias = Some(alias.into());
        self
    }

    pub fn from(mut self, address: impl Into<String>) -> Self {
        self.from = Some(address.into());
        self
    }

    pub fn subject(mut self, subject: impl Into<String>) -> Self {
        self.subject = Some(subject.into());
        self
    }

    pub fn reply_to(mut self, address: impl Into<String>) -> Self {
        self.reply_to.push(address.into());
        self
    }

    pub fn html(mut self, html: impl Into<String>) -> Self {
        self.html = Some(html.into());
        self
    }

    pub fn text(mut self, text: impl Into<String>) -> Self {
        self.text = Some(text.into());
        self
    }

    pub fn variable(
        mut self,
        key: impl Into<String>,
        kind: VariableKind,
        fallback_value: impl Into<Value>,
    ) -> Self {
        self.variables.push(Variable {
            key: key.into(),
            kind,
            fallback_value: fallback_value.into(),
        });
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Template {
    pub id: String,
    pub name: String,
    pub status: String,
    #[serde(default)]
    pub alias: Option<String>,
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub reply_to: Option<Vec<String>>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub variables: Vec<Variable>,
    #[serde(default)]
    pub published_at: Option<String>,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct TemplatePreview {
    #[serde(default)]
    pub subject: Option<String>,
    pub html: String,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub missing_variables: Vec<String>,
}

pub struct Templates<'a>(pub(crate) &'a Flare);

impl Templates<'_> {
    pub async fn create(&self, template: TemplateDraft) -> Result<Created> {
        self.0.post("/templates").json(&template)?.send().await
    }

    pub async fn get(&self, id_or_alias: &str) -> Result<Template> {
        self.0.get(path(id_or_alias)?).send().await
    }

    pub async fn list(&self, list: List) -> Result<Page<Template>> {
        self.0.get("/templates").query(&list)?.send().await
    }

    pub async fn update(&self, id_or_alias: &str, template: TemplateDraft) -> Result<Created> {
        self.0
            .patch(path(id_or_alias)?)
            .json(&template)?
            .send()
            .await
    }

    pub async fn publish(&self, id_or_alias: &str) -> Result<Created> {
        self.0
            .post(format!("{}/publish", path(id_or_alias)?))
            .send()
            .await
    }

    pub async fn duplicate(&self, id_or_alias: &str) -> Result<Created> {
        self.0
            .post(format!("{}/duplicate", path(id_or_alias)?))
            .send()
            .await
    }

    pub async fn preview(
        &self,
        id_or_alias: &str,
        variables: Map<String, Value>,
    ) -> Result<TemplatePreview> {
        self.0
            .post(format!("{}/preview", path(id_or_alias)?))
            .json(&json!({"variables": variables}))?
            .send()
            .await
    }

    pub async fn delete(&self, id_or_alias: &str) -> Result<Deleted> {
        self.0.delete(path(id_or_alias)?).send().await
    }
}

fn path(id_or_alias: &str) -> Result<String> {
    Ok(format!("/templates/{}", segment(id_or_alias)?))
}

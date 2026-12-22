use crate::{
    client::Flare,
    error::Result,
    page::{List, Page},
    path::segment,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize)]
pub struct NewApiKey {
    name: String,
    permission: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    domain_id: Option<String>,
}

impl NewApiKey {
    pub fn full_access(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            permission: "full_access",
            domain_id: None,
        }
    }

    pub fn sending_access(name: impl Into<String>) -> Self {
        Self {
            permission: "sending_access",
            ..Self::full_access(name)
        }
    }

    pub fn domain(mut self, domain_id: impl Into<String>) -> Self {
        self.domain_id = Some(domain_id.into());
        self
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct NewApiKeyToken {
    pub id: String,
    pub token: String,
}

impl std::fmt::Debug for NewApiKeyToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("NewApiKeyToken")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ApiKey {
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
}

pub struct ApiKeys<'a>(pub(crate) &'a Flare);

impl ApiKeys<'_> {
    pub async fn create(&self, key: NewApiKey) -> Result<NewApiKeyToken> {
        self.0.post("/api-keys").json(&key)?.send().await
    }

    pub async fn list(&self, list: List) -> Result<Page<ApiKey>> {
        self.0.get("/api-keys").query(&list)?.send().await
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        self.0
            .delete(format!("/api-keys/{}", segment(id)?))
            .response()
            .await?;
        Ok(())
    }
}

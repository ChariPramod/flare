use crate::{
    client::Flare,
    error::Result,
    page::{Created, Deleted, ExportFormat, List, Page},
    path::segment,
};
use reqwest::Response;
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Suppression {
    pub id: String,
    pub email: String,
    pub origin: String,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub protected: bool,
    pub created_at: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RefusedLine {
    pub line: u64,
    pub message: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct SuppressionImport {
    pub added: u64,
    pub already_suppressed: u64,
    pub refused: u64,
    #[serde(default)]
    pub errors: Vec<RefusedLine>,
}

pub struct Suppressions<'a>(pub(crate) &'a Flare);

impl Suppressions<'_> {
    pub async fn add(&self, email: &str) -> Result<Created> {
        self.0
            .post("/suppressions")
            .json(&json!({"email": email}))?
            .send()
            .await
    }

    pub async fn get(&self, id_or_email: &str) -> Result<Suppression> {
        self.0
            .get(format!("/suppressions/{}", segment(id_or_email)?))
            .send()
            .await
    }

    pub async fn list(&self, list: List) -> Result<Page<Suppression>> {
        self.0.get("/suppressions").query(&list)?.send().await
    }

    pub async fn remove(&self, id_or_email: &str) -> Result<Deleted> {
        self.0
            .delete(format!("/suppressions/{}", segment(id_or_email)?))
            .send()
            .await
    }

    pub async fn import(&self, csv: impl Into<Vec<u8>>) -> Result<SuppressionImport> {
        self.0
            .post("/suppressions/import")
            .body("text/csv", csv.into())
            .timeout(None)
            .send()
            .await
    }

    pub async fn export(&self, format: ExportFormat, origin: Option<&str>) -> Result<Response> {
        self.0
            .get("/suppressions/export")
            .query(&format.parameter())?
            .query(&json!({"origin": origin}))?
            .timeout(None)
            .response()
            .await
    }
}

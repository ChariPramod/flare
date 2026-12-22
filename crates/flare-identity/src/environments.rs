use crate::{
    audit,
    input::{bad, given, length, person},
};
use axum::{
    Extension, Json, Router,
    extract::State,
    routing::{get, patch},
};
use flare_core::{
    ApiError, App, Principal, Result,
    auth::Action,
    input::nullable,
    v1::{Body, Id},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/environments", get(list))
        .route("/v1/environments/{id}", patch(update))
}

#[derive(Serialize, sqlx::FromRow)]
struct Environment {
    id: Uuid,
    name: String,
    novu_configured: bool,
    novu_application_id: Option<String>,
    bridge_url: Option<String>,
    novu_webhook_configured: bool,
}

async fn list(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Environment>>> {
    principal.require(Action::Read)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let environments = sqlx::query_as(
        "select id, name, novu_key_cipher is not null as novu_configured, novu_application_id, bridge_url,
            novu_webhook_secret_cipher is not null as novu_webhook_configured
         from environments order by name",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(environments))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    #[serde(default, deserialize_with = "given")]
    novu_api_key: Option<String>,
    #[serde(default, deserialize_with = "given")]
    novu_webhook_secret: Option<String>,
    #[serde(default, deserialize_with = "given")]
    novu_application_id: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    bridge_url: Option<Option<String>>,
}

fn check_webhook_secret(secret: &str) -> Result<()> {
    let encoded = secret.strip_prefix("whsec_").unwrap_or_default();
    let digits = encoded
        .strip_suffix("==")
        .or_else(|| encoded.strip_suffix('='))
        .unwrap_or(encoded);
    let base64 = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/');
    if digits.is_empty() || !digits.bytes().all(base64) || !(38..=512).contains(&secret.len()) {
        return Err(bad(
            "The `novu_webhook_secret` must start with `whsec_` and hold a base64 secret.",
        ));
    }
    Ok(())
}

impl Update {
    fn check(&self) -> Result<()> {
        if let Some(key) = &self.novu_api_key {
            length("novu_api_key", key, 1..=1024)?;
        }
        if let Some(id) = &self.novu_application_id {
            length("novu_application_id", id, 1..=128)?;
        }
        if let Some(secret) = &self.novu_webhook_secret {
            check_webhook_secret(secret)?;
        }
        if let Some(Some(url)) = &self.bridge_url
            && !Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
        {
            return Err(bad("The `bridge_url` must be an HTTP or HTTPS URL."));
        }
        Ok(())
    }
}

async fn update(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Id(id): Id,
    Body(input): Body<Update>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    person(&principal)?;
    input.check()?;
    let scope = format!("{}/{id}", principal.tenant.org_id);
    let seal = |value: &Option<String>, scope: &str| {
        value
            .as_deref()
            .map(|value| app.cipher.encrypt(value, scope))
            .transpose()
    };
    let key = seal(&input.novu_api_key, &scope)?;
    let secret = seal(&input.novu_webhook_secret, &format!("{scope}/novu-webhook"))?;
    let mut tx = app.tenant(principal.tenant).await?;
    let updated = sqlx::query(
        "update environments set novu_key_cipher = coalesce($2, novu_key_cipher),
            novu_webhook_secret_cipher = coalesce($3, novu_webhook_secret_cipher),
            novu_application_id = coalesce($4, novu_application_id),
            bridge_url = case when $5 then $6 else bridge_url end
         where id = $1",
    )
    .bind(id)
    .bind(key)
    .bind(secret)
    .bind(input.novu_application_id)
    .bind(input.bridge_url.is_some())
    .bind(input.bridge_url.flatten())
    .execute(&mut *tx)
    .await?;
    if updated.rows_affected() == 0 {
        return Err(ApiError::not_found("Environment"));
    }
    audit::record(&mut tx, &principal, "environment.updated", id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(json!({"id": id, "updated": true})))
}

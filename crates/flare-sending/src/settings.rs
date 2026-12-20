use crate::{audit, input::nullable};
use axum::{Json, Router, extract::State, routing::get};
use flare_core::{ApiError, App, Body, Principal, Result, config::DeliveryMode, db::Tx};
use flare_delivery::EnvironmentSettings;
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_RETENTION_DAYS: i32 = 3650;

pub fn router() -> Router<App> {
    Router::new().route("/settings", get(retrieve).patch(update))
}

fn view(settings: &EnvironmentSettings) -> Value {
    json!({
        "object": "settings",
        "delivery_mode": settings.delivery_mode.as_str(),
        "redirect_to": settings.redirect_to,
        "store_content": settings.store_content,
        "content_retention_days": settings.content_retention_days,
    })
}

async fn retrieve(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, principal.tenant).await?;
    tx.commit().await?;
    Ok(Json(view(&settings)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    #[serde(default, deserialize_with = "nullable")]
    delivery_mode: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    redirect_to: Option<Option<String>>,
    store_content: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    content_retention_days: Option<Option<i32>>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Update>,
) -> Result<Json<Value>> {
    let mode = input
        .delivery_mode
        .map(|mode| {
            mode.map(|mode| {
                mode.parse::<DeliveryMode>().map_err(|_| {
                    ApiError::validation(
                        "The `delivery_mode` must be `live`, `capture` or `redirect`.",
                    )
                })
            })
            .transpose()
        })
        .transpose()?;
    let redirect_to = input
        .redirect_to
        .map(|address| {
            address
                .map(|address| {
                    Mailbox::parse(&address)
                        .map(|mailbox| mailbox.address)
                        .map_err(|error| {
                            ApiError::validation(format!("Invalid `redirect_to` field. {error}"))
                        })
                })
                .transpose()
        })
        .transpose()?;
    if let Some(Some(days)) = input.content_retention_days
        && !(1..=MAX_RETENTION_DAYS).contains(&days)
    {
        return Err(ApiError::validation(format!(
            "The `content_retention_days` must be between 1 and {MAX_RETENTION_DAYS}, or null to keep content."
        )));
    }
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let (current_mode, current_redirect) = current(&mut tx).await?;
    let mode = mode.unwrap_or(current_mode);
    let redirect_to = redirect_to.unwrap_or(current_redirect);
    if mode == Some(DeliveryMode::Redirect) && redirect_to.is_none() {
        return Err(ApiError::missing_field("redirect_to")
            .hint("The `redirect` delivery mode sends every email to the `redirect_to` address."));
    }
    sqlx::query(
        "update environment_settings set delivery_mode = $1, redirect_to = $2, store_content = coalesce($3, store_content),
            content_retention_days = case when $4 then $5 else content_retention_days end, updated_at = now()",
    )
    .bind(mode.map(DeliveryMode::as_str))
    .bind(redirect_to)
    .bind(input.store_content)
    .bind(input.content_retention_days.is_some())
    .bind(input.content_retention_days.flatten())
    .execute(&mut *tx)
    .await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, tenant).await?;
    let updated = view(&settings);
    audit::record(
        &mut tx,
        &principal,
        "settings.updated",
        Some(tenant.environment_id),
        updated.clone(),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(updated))
}

async fn current(tx: &mut Tx) -> Result<(Option<DeliveryMode>, Option<String>)> {
    ensure_row(tx).await?;
    let (mode, redirect_to): (Option<String>, Option<String>) =
        sqlx::query_as("select delivery_mode, redirect_to from environment_settings for update")
            .fetch_one(&mut **tx)
            .await?;
    Ok((mode.map(|mode| mode.parse()).transpose()?, redirect_to))
}

pub async fn ensure_row(tx: &mut Tx) -> sqlx::Result<()> {
    sqlx::query(
        "insert into environment_settings(org_id, environment_id)
         values (current_setting('flare.org_id')::uuid, current_setting('flare.environment_id')::uuid)
         on conflict do nothing",
    )
    .execute(&mut **tx)
    .await?;
    Ok(())
}

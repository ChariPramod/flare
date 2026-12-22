mod facts;

use crate::{audit, input::nullable};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use flare_core::{ApiError, App, Body, Principal, Result, config::DeliveryMode, db::Tx};
use flare_delivery::{EnvironmentSettings, check_domain};
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};

const MAX_RETENTION_DAYS: i32 = 3650;
const MAX_SENDER: usize = 320;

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
        "default_from": settings.default_from,
        "default_reply_to": settings.default_reply_to,
        "log_bodies": settings.log_bodies,
        "log_retention_days": settings.log_retention_days,
    })
}

async fn with_facts(app: &App, principal: &Principal, mut view: Value) -> Result<Value> {
    facts::add(app, principal, &mut view).await?;
    Ok(view)
}

async fn retrieve(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, principal.tenant).await?;
    tx.commit().await?;
    with_facts(&app, &principal, view(&settings))
        .await
        .map(Json)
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
    #[serde(default, deserialize_with = "nullable")]
    default_from: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    default_reply_to: Option<Option<String>>,
    log_bodies: Option<bool>,
    #[serde(default, deserialize_with = "nullable")]
    log_retention_days: Option<Option<i32>>,
}

fn sender(field: &str, value: Option<Option<String>>) -> Result<Option<Option<Mailbox>>> {
    value
        .map(|value| {
            value
                .map(|value| {
                    if value.chars().count() > MAX_SENDER {
                        return Err(ApiError::validation(format!(
                            "The `{field}` can have at most {MAX_SENDER} characters."
                        )));
                    }
                    Mailbox::parse(&value).map_err(|error| {
                        ApiError::validation(format!("Invalid `{field}` field. {error}"))
                    })
                })
                .transpose()
        })
        .transpose()
}

fn written(value: &Option<Option<String>>) -> Option<&str> {
    value.as_ref()?.as_deref().map(str::trim)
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
    if let Some(Some(days)) = input.log_retention_days {
        let most = app.config.log_retention_days.max(1);
        if !(1..=most).contains(&days) {
            return Err(ApiError::validation(format!(
                "The `log_retention_days` must be between 1 and {most}, or null for the {most} days of this server."
            )));
        }
    }
    let default_from = sender("default_from", input.default_from.clone())?;
    sender("default_reply_to", input.default_reply_to.clone())?;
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
            content_retention_days = case when $4 then $5 else content_retention_days end,
            default_from = case when $6 then $7 else default_from end,
            default_reply_to = case when $8 then $9 else default_reply_to end,
            log_bodies = coalesce($10, log_bodies),
            log_retention_days = case when $11 then $12 else log_retention_days end, updated_at = now()",
    )
    .bind(mode.map(DeliveryMode::as_str))
    .bind(redirect_to)
    .bind(input.store_content)
    .bind(input.content_retention_days.is_some())
    .bind(input.content_retention_days.flatten())
    .bind(input.default_from.is_some())
    .bind(written(&input.default_from))
    .bind(input.default_reply_to.is_some())
    .bind(written(&input.default_reply_to))
    .bind(input.log_bodies)
    .bind(input.log_retention_days.is_some())
    .bind(input.log_retention_days.flatten())
    .execute(&mut *tx)
    .await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, tenant).await?;
    if let Some(Some(sender)) = default_from {
        check_domain(&mut tx, &settings, sender.domain())
            .await
            .map_err(|error| ApiError {
                status: StatusCode::UNPROCESSABLE_ENTITY,
                ..error
            })?;
    }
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
    with_facts(&app, &principal, updated).await.map(Json)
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

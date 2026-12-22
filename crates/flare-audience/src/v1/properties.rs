use crate::{
    input,
    properties::{self, Kind, check_fallback, check_key, is_key, is_scalar},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    v1::{Body, bad_request},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/v1/contact-properties", get(list).post(save))
}

#[derive(Serialize, sqlx::FromRow)]
struct Property {
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    r#type: Kind,
    fallback: Option<Value>,
    id: Uuid,
    created_at: DateTime<Utc>,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Property>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let properties = sqlx::query_as("select * from contact_properties order by name")
        .fetch_all(&mut *tx)
        .await?;
    Ok(Json(properties))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    name: String,
    r#type: Kind,
    #[serde(default, deserialize_with = "input::given")]
    fallback: Option<Value>,
}

async fn save(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Save>,
) -> Result<(StatusCode, Json<Property>)> {
    if !is_key(&body.name) {
        check_key(&body.name).map_err(bad_request)?;
    }
    if !body.fallback.as_ref().is_none_or(is_scalar) {
        return Err(bad_request(ApiError::validation(
            "The `fallback` must be a text of at most 4000 characters, a number, true, false or null.",
        )));
    }
    let fallback = check_fallback(body.r#type, body.fallback)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let existing: Option<(Uuid, Kind)> =
        sqlx::query_as("select id, type from contact_properties where name = $1 for update")
            .bind(&body.name)
            .fetch_optional(&mut *tx)
            .await?;
    let id = match existing {
        Some((_, kind)) if kind != body.r#type => {
            return Err(ApiError::conflict(
                "validation_error",
                "The type of a property cannot change.",
            )
            .hint("Create a property with another name."));
        }
        Some((id, _)) => {
            properties::set_fallback(&mut tx, id, fallback).await?;
            id
        }
        None => {
            check_key(&body.name).map_err(bad_request)?;
            properties::insert(&mut tx, &principal, &body.name, body.r#type, fallback).await?
        }
    };
    let property = sqlx::query_as("select * from contact_properties where id = $1")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(property)))
}

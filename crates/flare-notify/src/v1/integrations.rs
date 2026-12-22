use crate::integrations::{self, Change, NewIntegration, Row};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, put},
};
use flare_core::{
    App, Principal, Result,
    auth::Action,
    v1::{Body, Id, bad_request},
};
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/integrations/catalog", get(catalog))
        .route("/v1/integrations", get(list).post(create))
        .route("/v1/integrations/{id}", put(change).delete(remove))
}

async fn catalog(_: Principal) -> Json<Value> {
    Json(json!({"channels": integrations::catalog()}))
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    Ok(Json(json!({"data": integrations::list(&mut tx).await?})))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<NewIntegration>,
) -> Result<(StatusCode, Json<Row>)> {
    principal.require(Action::ManageIntegrations)?;
    let row = integrations::create(&app, &principal, input)
        .await
        .map_err(bad_request)?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn change(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(input): Body<Change>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    integrations::change(&app, &principal, id, &input)
        .await
        .map(Json)
        .map_err(bad_request)
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    integrations::remove(&app, &principal, id).await?;
    Ok(Json(json!({"id": id, "deleted": true})))
}

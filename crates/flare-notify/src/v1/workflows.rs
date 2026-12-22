use super::{Key, Search, valid};
use crate::{
    model::Workflow,
    workflows::{self, Row},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use flare_core::{
    App, Principal, Result,
    v1::{Body, Params, Rows},
};
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/workflows", get(list).post(create))
        .route(
            "/v1/workflows/{id}",
            get(retrieve).put(change).delete(remove),
        )
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(search): Params<Search>,
) -> Result<Json<Rows<Row>>> {
    let numbered = search.numbered()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = workflows::search(&mut tx, &search.q, numbered.limit, numbered.offset()).await?;
    Ok(Json(numbered.rows(rows)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Key(id): Key) -> Result<Json<Row>> {
    let mut tx = app.tenant(principal.tenant).await?;
    workflows::find(&mut tx, &id).await.map(Json)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(mut workflow): Body<Workflow>,
) -> Result<(StatusCode, Json<Row>)> {
    valid(workflow.check())?;
    let row = workflows::create(&app, &principal, workflow).await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn change(
    State(app): State<App>,
    principal: Principal,
    Key(id): Key,
    Body(mut workflow): Body<Workflow>,
) -> Result<Json<Row>> {
    valid(workflow.check())?;
    workflows::change(&app, &principal, &id, workflow)
        .await
        .map(Json)
}

async fn remove(State(app): State<App>, principal: Principal, Key(id): Key) -> Result<Json<Value>> {
    workflows::remove(&app, &principal, &id).await?;
    Ok(Json(json!({"id": id, "deleted": true})))
}

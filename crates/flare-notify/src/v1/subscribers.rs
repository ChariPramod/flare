use super::{Key, Search, valid};
use crate::{
    audience::{self, Subscriber},
    inbox::token,
    model::Profile,
    preferences::Saved,
    subscribers::{self, Choice},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use flare_core::{
    App, Principal, Result,
    auth::Action,
    v1::{Body, Params, Rows},
};
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/subscribers", get(list).post(save))
        .route("/v1/subscribers/{id}", get(retrieve))
        .route(
            "/v1/subscribers/{id}/preferences",
            get(preferences).put(set_preferences),
        )
        .route("/v1/subscribers/{id}/inbox-token", get(inbox_token))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(search): Params<Search>,
) -> Result<Json<Rows<Subscriber>>> {
    let numbered = search.numbered()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select * from subscribers where subscriber_id ilike $1 or profile->>'email' ilike $1
         order by created_at desc, id limit $2 offset $3",
    )
    .bind(format!("%{}%", search.q))
    .bind(numbered.limit)
    .bind(numbered.offset())
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(numbered.rows(rows)))
}

async fn save(
    State(app): State<App>,
    principal: Principal,
    Body(profile): Body<Profile>,
) -> Result<(StatusCode, Json<Subscriber>)> {
    valid(profile.check())?;
    let mut tx = app.tenant(principal.tenant).await?;
    let subscriber = audience::save(&mut tx, principal.tenant, &profile).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(subscriber)))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Key(id): Key,
) -> Result<Json<Subscriber>> {
    let mut tx = app.tenant(principal.tenant).await?;
    subscribers::find(&mut tx, &id).await.map(Json)
}

async fn preferences(
    State(app): State<App>,
    principal: Principal,
    Key(id): Key,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    subscribers::preferences(&mut tx, &id).await.map(Json)
}

async fn set_preferences(
    State(app): State<App>,
    principal: Principal,
    Key(id): Key,
    Body(choice): Body<Choice>,
) -> Result<Json<Saved>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let saved = subscribers::set_preferences(&mut tx, &id, choice).await?;
    tx.commit().await?;
    Ok(Json(saved))
}

async fn inbox_token(
    State(app): State<App>,
    principal: Principal,
    Key(id): Key,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let subscriber = subscribers::find(&mut tx, &id).await?;
    let read_only = !principal.can(Action::Write);
    let issued = token::issue(&app, principal.tenant, &subscriber, read_only)?;
    Ok(Json(json!({
        "subscriberId": id,
        "applicationIdentifier": principal.tenant.environment_id,
        "backendUrl": app.config.public_api_url,
        "token": issued.token,
        "expiresAt": issued.expires_at,
    })))
}

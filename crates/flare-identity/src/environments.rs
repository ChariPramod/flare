use axum::{Extension, Json, Router, extract::State, routing::get};
use flare_core::{App, Principal, Result, auth::Action};
use serde::Serialize;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/v1/environments", get(list))
}

#[derive(Serialize, sqlx::FromRow)]
struct Environment {
    id: Uuid,
    name: String,
}

async fn list(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
) -> Result<Json<Vec<Environment>>> {
    principal.require(Action::Read)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let environments = sqlx::query_as("select id, name from environments order by name")
        .fetch_all(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(environments))
}

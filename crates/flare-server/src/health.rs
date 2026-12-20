use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use flare_core::{App, db};
use serde_json::{Value, json};
use std::time::Duration;

const CHECK_TIMEOUT: Duration = Duration::from_secs(5);

pub fn router() -> Router<App> {
    Router::new()
        .route("/livez", get(|| async { Json(json!({"status": "ok"})) }))
        .route("/readyz", get(ready))
}

async fn check(work: impl Future<Output = anyhow::Result<String>>) -> (bool, String) {
    match tokio::time::timeout(CHECK_TIMEOUT, work).await {
        Ok(Ok(problem)) if problem.is_empty() => (true, "ok".into()),
        Ok(Ok(problem)) => (false, problem),
        Ok(Err(error)) => {
            tracing::warn!(error = %format!("{error:#}"), "readiness check failed");
            (false, "unavailable".into())
        }
        Err(_) => (false, "timed out".into()),
    }
}

async fn ready(State(app): State<App>) -> (StatusCode, Json<Value>) {
    let database = async {
        sqlx::query("select 1").execute(&app.db).await?;
        Ok(String::new())
    };
    let storage = async { app.store.ready().await.map(|()| String::new()) };
    let migrations = async {
        let pending = db::pending_migrations(&app.db).await?;
        Ok(match pending.len() {
            0 => String::new(),
            count => format!("{count} pending"),
        })
    };
    let (database, storage, migrations) =
        tokio::join!(check(database), check(storage), check(migrations));
    let ready = database.0 && storage.0 && migrations.0;
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    let body = json!({
        "status": if ready { "ready" } else { "unavailable" },
        "checks": {"database": database.1, "storage": storage.1, "migrations": migrations.1},
    });
    (status, Json(body))
}

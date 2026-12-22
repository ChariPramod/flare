use anyhow::{Context, ensure};
use axum::{Json, Router, body::Body, extract::State, http::StatusCode, routing::get};
use flare_core::{App, db};
use hyper_util::{client::legacy::Client, rt::TokioExecutor};
use serde_json::{Value, json};
use std::time::Duration;

const CHECK_TIMEOUT: Duration = Duration::from_secs(5);

pub fn router(service: &'static str) -> Router<App> {
    let health = move || async move { Json(json!({"status": "ok", "service": service})) };
    Router::new()
        .route("/health", get(health))
        .route("/ready", get(short_ready))
        .route("/livez", get(|| async { Json(json!({"status": "ok"})) }))
        .route("/readyz", get(ready))
}

pub async fn probe(port: u16) -> anyhow::Result<()> {
    let client = Client::builder(TokioExecutor::new()).build_http::<Body>();
    let address = format!("http://127.0.0.1:{port}/readyz").parse()?;
    let answer = tokio::time::timeout(CHECK_TIMEOUT, client.get(address))
        .await
        .context("the server did not answer in time")?
        .context("the server does not answer")?;
    ensure!(
        answer.status().is_success(),
        "the server is not ready: {}",
        answer.status()
    );
    Ok(())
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

async fn short_ready(state: State<App>) -> (StatusCode, Json<Value>) {
    let (status, Json(body)) = ready(state).await;
    (status, Json(json!({"status": body["status"]})))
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

use crate::support::{EVERYTHING, Running};
use flare_core::testing::TestApp;
use serde_json::json;
use std::time::Duration;
use tokio::time::{sleep, timeout};

async fn status(test: &TestApp) -> String {
    sqlx::query_scalar("select status from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn mail_waits_while_the_typescript_engine_is_sending() {
    let test = TestApp::with_env(&[("PORT", "0"), ("WORKER_PORT", "0")]).await;
    sqlx::query("insert into mail_engine(id, engine, renewed_at) values (1, 'typescript', now())")
        .execute(&test.app.db)
        .await
        .unwrap();
    let email = json!({"from": "team@example.com", "to": "ann@example.org", "subject": "Hi", "text": "Hello"});
    flare_delivery::submit(
        &test.app,
        &test.principal(),
        vec![email],
        Default::default(),
    )
    .await
    .unwrap();

    let server = Running::with(test, EVERYTHING).await;
    sleep(Duration::from_secs(1)).await;
    let test = server.stop().await;
    assert_eq!(status(&test).await, "queued");

    sqlx::query("update mail_engine set renewed_at = now() - interval '31 seconds'")
        .execute(&test.app.db)
        .await
        .unwrap();
    let server = Running::with(test, EVERYTHING).await;
    timeout(Duration::from_secs(10), async {
        while status(&server.test).await == "queued" {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    let engine: String = sqlx::query_scalar("select engine from mail_engine")
        .fetch_one(&server.test.app.db)
        .await
        .unwrap();
    assert_eq!(engine, "rust");
    server.stop().await;
}

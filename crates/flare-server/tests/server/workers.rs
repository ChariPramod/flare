use crate::support::{EVERYTHING, Running};
use flare_core::testing::TestApp;
use flare_server::Server;
use serde_json::json;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

const EMAILS: usize = 40;

async fn count(test: &TestApp, query: &'static str) -> i64 {
    sqlx::query_scalar(query)
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn two_servers_share_the_work_and_send_each_email_once() {
    let test = TestApp::with_env(&[("PORT", "0"), ("WORKER_PORT", "0")]).await;
    sqlx::query("insert into mail_engine(id, engine, renewed_at) values (1, 'other', now())")
        .execute(&test.app.db)
        .await
        .unwrap();
    let emails = (0..EMAILS)
        .map(|index| {
            json!({"from": "team@example.com", "to": format!("r{index}@example.org"),
                "subject": "Hi", "text": "Hello"})
        })
        .collect();
    flare_delivery::submit(&test.app, &test.principal(), emails, Default::default())
        .await
        .unwrap();
    let second = Server::bind(test.app.clone(), EVERYTHING).await.unwrap();
    let stop = CancellationToken::new();
    let second = tokio::spawn(second.run(stop.clone()));
    let first = Running::with(test, EVERYTHING).await;
    let unfinished = "select count(*) from messages where delivery_finished_at is null";
    let heartbeats = "select count(*) from mail_engine where engine = 'rust' and renewed_at > now() - interval '30 seconds'";
    timeout(Duration::from_secs(20), async {
        while count(&first.test, unfinished).await > 0 || count(&first.test, heartbeats).await == 0
        {
            sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    stop.cancel();
    second.await.unwrap().unwrap();
    let test = first.stop().await;
    for query in [
        "select count(*) from messages where last_event = 'delivered'",
        "select count(*) from transport_attempts",
        "select count(distinct message_id) from transport_attempts",
    ] {
        assert_eq!(count(&test, query).await, EMAILS as i64, "{query}");
    }
}

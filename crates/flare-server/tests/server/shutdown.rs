use crate::support::Running;
use serde_json::json;
use std::time::{Duration, Instant};
use tokio::{io::AsyncWriteExt, net::TcpStream, time::sleep};

#[tokio::test]
async fn jobs_stop_at_once_and_unfinished_requests_get_the_configured_time() {
    let server = Running::start(&[("SHUTDOWN_TIMEOUT_MS", "1500")]).await;
    let mut unfinished = TcpStream::connect(server.http).await.unwrap();
    let request = format!(
        "POST /emails HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{{",
        server.test.key
    );
    unfinished.write_all(request.as_bytes()).await.unwrap();
    sleep(Duration::from_millis(200)).await;

    let begun = Instant::now();
    server.begin_stop();
    let email = json!({"from": "team@example.com", "to": "ann@example.org", "subject": "Hi", "text": "Hello"});
    let principal = server.test.principal();
    flare_delivery::submit(
        &server.test.app,
        &principal,
        vec![email],
        Default::default(),
    )
    .await
    .unwrap();
    let test = server.stop().await;
    let taken = begun.elapsed();
    assert!(taken >= Duration::from_millis(1400), "{taken:?}");
    assert!(taken < Duration::from_secs(5), "{taken:?}");
    let status: String = sqlx::query_scalar("select status from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    assert_eq!(status, "queued");
}

#[test]
fn the_container_is_given_longer_than_the_server_takes_to_stop() {
    let overlay = include_str!("../../../../docker-compose.rust.yml");
    let setting = |name: &str| -> u64 {
        let line = overlay
            .lines()
            .find_map(|line| line.trim().strip_prefix(name));
        line.unwrap().trim_end_matches('s').trim().parse().unwrap()
    };
    let server = Duration::from_millis(setting("SHUTDOWN_TIMEOUT_MS:"));
    let container = Duration::from_secs(setting("stop_grace_period:"));
    assert!(container >= server + Duration::from_secs(10));
}

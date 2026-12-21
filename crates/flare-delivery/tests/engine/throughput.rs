use crate::{
    live::{dispatch, through_relay},
    support::{send, with_files},
};
use flare_core::testing::TestApp;
use futures::{StreamExt, stream};
use std::time::Instant;

const MESSAGES: usize = 5_000;
const SENDERS: usize = 32;

fn report(step: &str, count: usize, started: Instant) {
    let seconds = started.elapsed().as_secs_f64();
    println!("{step}: {:.0} messages/s", count as f64 / seconds);
}

async fn submit_many(test: &TestApp, count: usize) {
    let addresses: Vec<String> = (0..count).map(|n| format!("r{n}@example.org")).collect();
    stream::iter(&addresses)
        .for_each_concurrent(SENDERS, |address| async move {
            send(test, &[address]).await;
        })
        .await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "benchmark"]
async fn captured_throughput() {
    let mut test = TestApp::new().await;
    let _files = with_files(&mut test).await;
    let started = Instant::now();
    submit_many(&test, MESSAGES).await;
    report("submit", MESSAGES, started);
    let started = Instant::now();
    dispatch(&test).await;
    report("capture", MESSAGES, started);
    let delivered: i64 =
        sqlx::query_scalar("select count(*) from messages where status = 'delivered'")
            .fetch_one(&test.app.db)
            .await
            .unwrap();
    assert_eq!(delivered, MESSAGES as i64);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "benchmark"]
async fn relayed_throughput() {
    let (mut test, server) = through_relay().await;
    let _files = with_files(&mut test).await;
    let started = Instant::now();
    submit_many(&test, MESSAGES).await;
    report("submit with quota and route checks", MESSAGES, started);
    let started = Instant::now();
    dispatch(&test).await;
    report("deliver over SMTP", MESSAGES, started);
    assert_eq!(server.received().len(), MESSAGES);
}

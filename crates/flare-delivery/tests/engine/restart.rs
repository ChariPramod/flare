use crate::{
    live::{attempts, directly_to, dispatch, dispatch_again, publish_dns, relay, with_transports},
    server::MailServer,
    support::{emitted_kinds, message, send, status},
};
use flare_core::{jobs, testing::TestApp};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
    time::{sleep, timeout},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

struct Worker {
    stop: CancellationToken,
    running: JoinHandle<()>,
}

impl Worker {
    fn start(test: &TestApp) -> Self {
        let stop = CancellationToken::new();
        let work = flare_delivery::jobs(&test.app);
        let running = tokio::spawn(jobs::run(test.app.clone(), work, stop.clone()));
        Self { stop, running }
    }

    async fn stop(self) {
        self.stop.cancel();
        let stopped = timeout(Duration::from_secs(10), self.running);
        stopped.await.unwrap().unwrap();
    }
}

async fn listen() -> (TcpListener, u16) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    (listener, port)
}

async fn with_server() -> (TestApp, TcpListener) {
    let (listener, port) = listen().await;
    let test = with_transports(&[relay("relay-main", port)], &[]).await;
    (test, listener)
}

async fn connection(listener: &TcpListener) -> TcpStream {
    let accepted = timeout(Duration::from_secs(10), listener.accept()).await;
    accepted.unwrap().unwrap().0
}

async fn take_message(stream: TcpStream) -> BufReader<TcpStream> {
    let mut stream = BufReader::new(stream);
    stream.write_all(b"220 slow\r\n").await.unwrap();
    let mut line = String::new();
    let mut in_body = false;
    while line != ".\r\n" {
        line.clear();
        stream.read_line(&mut line).await.unwrap();
        if !in_body {
            in_body = line == "DATA\r\n";
            let reply = if in_body { "354 go\r\n" } else { "250 ok\r\n" };
            stream.write_all(reply.as_bytes()).await.unwrap();
        }
    }
    stream
}

async fn lose_the_worker(test: &TestApp, id: Uuid) {
    sqlx::query("update messages set lease_until = now() - interval '1 second' where id = $1")
        .bind(id)
        .execute(&test.app.db)
        .await
        .unwrap();
    crate::support::run_job(&test.app, "mail-recovery").await;
}

#[tokio::test]
async fn a_restart_while_the_server_is_slow_to_greet_loses_nothing() {
    let (test, listener) = with_server().await;
    let id = send(&test, &["a@example.org"]).await;
    for _ in 0..11 {
        let worker = Worker::start(&test);
        let _silent = connection(&listener).await;
        worker.stop().await;
    }
    let waiting = message(&test.app, id).await;
    assert_eq!(waiting["status"], "queued");
    assert!(waiting["claim_id"].is_null());
    assert_eq!(attempts(&test, id).await[0].1, "transient_failure");
    assert_eq!(emitted_kinds(&test.app, id).await, ["email.queued"]);

    let server = MailServer::on(listener);
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn a_restart_cuts_direct_deliveries_too() {
    let (listener, port) = listen().await;
    let test = directly_to(port).await;
    publish_dns(&test);
    let id = send(&test, &["a@example.org"]).await;
    let worker = Worker::start(&test);
    let _silent = connection(&listener).await;
    worker.stop().await;
    assert_eq!(status(&test.app, id).await, "queued");
    let _server = MailServer::on(listener);
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "delivered");
}

#[tokio::test]
async fn a_restart_waits_for_the_final_answer() {
    let (test, listener) = with_server().await;
    let id = send(&test, &["a@example.org"]).await;
    let worker = Worker::start(&test);
    let mut stream = take_message(connection(&listener).await).await;
    let answer = async {
        sleep(Duration::from_millis(500)).await;
        stream.write_all(b"250 2.0.0 taken\r\n").await.unwrap();
    };
    tokio::join!(worker.stop(), answer);
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(attempts(&test, id).await[0].1, "accepted");
}

#[tokio::test]
async fn a_killed_worker_leaves_an_unknown_outcome() {
    let (test, listener) = with_server().await;
    let id = send(&test, &["a@example.org"]).await;
    let worker = Worker::start(&test);
    let stream = take_message(connection(&listener).await).await;
    worker.running.abort();
    drop(stream);
    lose_the_worker(&test, id).await;
    assert_eq!(attempts(&test, id).await[0].1, "ambiguous");
    let error = message(&test.app, id).await["error"].clone();
    assert!(error.as_str().unwrap().starts_with("It is unknown whether"));

    let server = MailServer::on(listener);
    dispatch_again(&test, id).await;
    assert!(server.received().is_empty());
}

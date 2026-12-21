use crate::{
    proxy::upstream,
    smtp::Client,
    support::{EVERYTHING, Running},
};
use axum::{Router, body::Bytes, extract::State, http::HeaderMap, routing::post};
use flare_mail::smtp::Verdict;
use flare_sdk::{Email, Method, NewWebhook, Verifier, WaitFor};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{collections::HashSet, time::Duration};
use tokio::{
    net::TcpListener,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::timeout,
};
use tokio_tungstenite::{connect_async, tungstenite::Message};

pub type Hook = (HeaderMap, Bytes);

async fn keep(State(hooks): State<UnboundedSender<Hook>>, headers: HeaderMap, body: Bytes) {
    hooks.send((headers, body)).unwrap();
}

pub async fn receiver() -> (String, UnboundedReceiver<Hook>) {
    let (sender, hooks) = unbounded_channel();
    let router = Router::new().route("/hook", post(keep)).with_state(sender);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    (origin, hooks)
}

#[tokio::test]
async fn an_email_travels_through_the_whole_server() {
    let (origin, mut hooks) = receiver().await;
    let upstream = upstream().await;
    let server = Running::start(&[
        ("WEBHOOK_ALLOWED_ORIGINS", &origin),
        ("FLARE_UPSTREAM_URL", &upstream),
    ])
    .await;
    let flare = server.flare();
    let webhook = flare
        .webhooks()
        .create(NewWebhook::new(
            format!("{origin}/hook"),
            ["email.delivered"],
        ))
        .await
        .unwrap();
    let verifier = Verifier::new(&webhook.signing_secret.unwrap()).unwrap();

    let email = Email::new("Acme <team@example.com>", "ann@example.org")
        .subject("Your code")
        .html("<p>Your verification code is 493021</p>");
    let sent = flare.emails().send(email).await.unwrap();

    let (headers, body) = timeout(Duration::from_secs(20), hooks.recv())
        .await
        .expect("a webhook arrives")
        .unwrap();
    let event = verifier.verify(&headers, &body).unwrap();
    assert_eq!(event.kind, "email.delivered");
    assert_eq!(event.data["email_id"], json!(sent.id));

    let captured = flare
        .test_inbox()
        .wait(WaitFor::any().to("ann@example.org"))
        .await
        .unwrap();
    assert_eq!(captured.email.id, sent.id);
    assert_eq!(captured.codes, ["493021"]);

    let timeline = async {
        loop {
            let timeline: Value = flare
                .request(Method::GET, format!("/emails/{}/timeline", sent.id))
                .send()
                .await
                .unwrap();
            let kinds: Vec<String> = timeline["data"]
                .as_array()
                .unwrap()
                .iter()
                .map(|entry| entry["type"].as_str().unwrap().to_owned())
                .collect();
            if kinds.contains(&"webhook.delivered".to_owned()) {
                return kinds;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let kinds = timeout(Duration::from_secs(20), timeline).await.unwrap();
    assert_eq!(kinds[0], "email.queued");
    assert!(kinds.contains(&"email.delivered".to_owned()), "{kinds:?}");

    let proxied: Value = flare.request(Method::GET, "/v1/me").send().await.unwrap();
    assert_eq!(proxied["uri"], "/v1/me");
    let url = format!("ws://{}/socket.io/?EIO=4", server.http);
    let (mut socket, _) = connect_async(url).await.unwrap();
    socket.send(Message::text("hello")).await.unwrap();
    let reply = socket.next().await.unwrap().unwrap();
    assert_eq!(reply.into_text().unwrap(), "echo hello");
    server.stop().await;
}

#[tokio::test]
async fn mail_sent_and_received_over_smtp_is_reported_by_webhook() {
    let (origin, mut hooks) = receiver().await;
    let server = Running::start(&[
        ("WEBHOOK_ALLOWED_ORIGINS", &origin),
        ("SUBMISSION_SMTP_PORT", "0"),
        ("INBOUND_SMTP_PORT", "0"),
    ])
    .await;
    let flare = server.flare();
    let webhook = flare
        .webhooks()
        .create(NewWebhook::new(
            format!("{origin}/hook"),
            ["email.delivered", "email.received"],
        ))
        .await
        .unwrap();
    let verifier = Verifier::new(&webhook.signing_secret.unwrap()).unwrap();

    let submitted = Client::plain(server.submission.unwrap())
        .send(
            ("resend", &server.test.key),
            "team@example.com",
            &["ann@example.org"],
            "From: team@example.com\r\nTo: ann@example.org\r\nSubject: Out\r\n\r\nHi Ann\r\n",
        )
        .await;
    assert_eq!(submitted.recipients[0].verdict, Verdict::Accepted);
    let received = Client::plain(server.inbound.unwrap())
        .exchange(
            None,
            "ann@example.org",
            &["support@example.com"],
            "From: ann@example.org\r\nTo: support@example.com\r\nMessage-ID: <1@example.org>\r\nSubject: In\r\n\r\nHello\r\n",
        )
        .await;
    assert_eq!(received.recipients[0].verdict, Verdict::Accepted);

    let mut subjects = HashSet::new();
    while subjects.len() < 2 {
        let (headers, body) = timeout(Duration::from_secs(20), hooks.recv())
            .await
            .expect("both webhooks arrive")
            .unwrap();
        let event = verifier.verify(&headers, &body).unwrap();
        let subject = event.data["subject"].as_str().unwrap().to_owned();
        subjects.insert((event.kind, subject));
    }
    let expected = [("email.delivered", "Out"), ("email.received", "In")]
        .map(|(kind, subject)| (kind.to_owned(), subject.to_owned()));
    assert_eq!(subjects, HashSet::from(expected));
    server.stop().await;
}

#[tokio::test]
async fn a_restart_loses_no_email_and_no_request_log() {
    const EMAILS: usize = 40;
    let server = Running::start(&[]).await;
    let flare = server.flare();
    let sends = (0..EMAILS).map(|number| {
        let email = Email::new("team@example.com", "ann@example.org")
            .subject(format!("Number {number}"))
            .text("Hello");
        let flare = flare.clone();
        async move { flare.emails().send(email).await.unwrap().id }
    });
    let sent: HashSet<String> = futures::future::join_all(sends).await.into_iter().collect();
    let test = server.stop().await;
    let count = async |query: &'static str| -> i64 {
        sqlx::query_scalar(query)
            .fetch_one(&test.app.db)
            .await
            .unwrap()
    };
    assert_eq!(sent.len(), EMAILS);
    let logs = "select count(*) from request_logs where path = '/emails' and status = 200";
    assert_eq!(count(logs).await, EMAILS as i64);
    let claimed = "select count(*) from messages where claim_id is not null";
    assert_eq!(count(claimed).await, 0);

    let server = Running::with(test, EVERYTHING).await;
    let delivered = async {
        loop {
            let (total, delivered): (i64, i64) = sqlx::query_as(
                "select count(*), count(*) filter (where status = 'delivered') from messages",
            )
            .fetch_one(&server.test.app.db)
            .await
            .unwrap();
            assert_eq!(total, EMAILS as i64);
            if delivered == total {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    timeout(Duration::from_secs(20), delivered).await.unwrap();
    server.stop().await;
}

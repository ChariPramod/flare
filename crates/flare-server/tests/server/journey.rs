use crate::{proxy::upstream, support::Running};
use axum::{Router, body::Bytes, extract::State, http::HeaderMap, routing::post};
use flare_sdk::{Email, Method, NewWebhook, Verifier, WaitFor};
use futures::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::{
    net::TcpListener,
    sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    time::timeout,
};
use tokio_tungstenite::{connect_async, tungstenite::Message};

type Hook = (HeaderMap, Bytes);

async fn keep(State(hooks): State<UnboundedSender<Hook>>, headers: HeaderMap, body: Bytes) {
    hooks.send((headers, body)).unwrap();
}

async fn receiver() -> (String, UnboundedReceiver<Hook>) {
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

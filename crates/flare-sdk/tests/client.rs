use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use flare_sdk::{
    Batch, Email, Error, Flare, List, NewDomain, Verifier,
    header::{HeaderMap as Headers, HeaderValue},
};
use serde_json::{Value, json};
use std::{
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tokio::net::TcpListener;

#[derive(Clone, Default)]
struct Server {
    answers: Arc<Mutex<Vec<(u16, Value)>>>,
    seen: Arc<Mutex<Vec<(String, HeaderMap, Value)>>>,
}

impl Server {
    async fn start(answers: Vec<(u16, Value)>) -> (Self, Flare) {
        let server = Self::default();
        *server.answers.lock().unwrap() = answers;
        let router = Router::new().fallback(answer).with_state(server.clone());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await });
        let flare = Flare::builder("fl_test").base_url(url).build().unwrap();
        (server, flare)
    }

    fn seen(&self) -> Vec<(String, HeaderMap, Value)> {
        self.seen.lock().unwrap().clone()
    }
}

async fn answer(
    State(server): State<Server>,
    uri: Uri,
    headers: HeaderMap,
    body: String,
) -> Response {
    let body = serde_json::from_str(&body).unwrap_or(Value::Null);
    server
        .seen
        .lock()
        .unwrap()
        .push((uri.to_string(), headers, body));
    let (status, body) = server.answers.lock().unwrap().remove(0);
    let mut response = (StatusCode::from_u16(status).unwrap(), Json(body)).into_response();
    response
        .headers_mut()
        .insert("x-request-id", HeaderValue::from_static("req-1"));
    if status == 429 {
        response
            .headers_mut()
            .insert("retry-after", HeaderValue::from_static("1"));
    }
    response
}

fn email() -> Email {
    Email::new("a@example.com", "b@example.org")
        .subject("Hi")
        .text("Hello")
}

#[tokio::test]
async fn retries_reuse_one_idempotency_key_and_respect_retry_after() {
    let (server, flare) = Server::start(vec![
        (500, json!({})),
        (429, json!({})),
        (200, json!({"id": "1"})),
    ])
    .await;
    let started = Instant::now();
    assert_eq!(flare.emails().send(email()).await.unwrap().id, "1");
    assert!(started.elapsed().as_millis() >= 1200);
    let seen = server.seen();
    let keys: Vec<_> = seen
        .iter()
        .map(|(_, headers, _)| headers["idempotency-key"].clone())
        .collect();
    assert_eq!(keys.len(), 3);
    assert!(keys.iter().all(|key| *key == keys[0]));
    assert_eq!(seen[0].1["authorization"], "Bearer fl_test");
    assert_eq!(
        seen[0].2,
        json!({"from": "a@example.com", "to": ["b@example.org"], "subject": "Hi", "text": "Hello"})
    );
}

#[tokio::test]
async fn requests_that_could_run_twice_are_not_repeated() {
    let (server, flare) = Server::start(vec![(503, json!({}))]).await;
    let error = flare
        .domains()
        .create(NewDomain::new("example.com"))
        .await
        .unwrap_err();
    assert_eq!(error.response().unwrap().status, 503);
    assert_eq!(server.seen().len(), 1);
}

#[tokio::test]
async fn api_errors_keep_their_name_hint_and_request_id() {
    let body = json!({"statusCode": 403, "name": "validation_error", "message": "Not verified.", "hint": "Verify it."});
    let (server, flare) = Server::start(vec![(403, body)]).await;
    let batch = Batch::new([email()]).permissive().idempotency_key("k");
    let error = flare.emails().send_batch(batch).await.unwrap_err();
    let Error::Api(response) = &error else {
        panic!("{error}");
    };
    assert_eq!(response.name, "validation_error");
    assert_eq!(response.hint.as_deref(), Some("Verify it."));
    assert_eq!(response.request_id.as_deref(), Some("req-1"));
    let (path, headers, _) = &server.seen()[0];
    assert_eq!(path, "/emails/batch");
    assert_eq!(headers["idempotency-key"], "k");
    assert_eq!(headers["x-batch-validation"], "permissive");
}

#[tokio::test]
async fn lists_send_their_cursor() {
    let (server, flare) = Server::start(vec![(200, json!({"data": [], "has_more": true}))]).await;
    let page = flare
        .emails()
        .list(List::new().limit(5).after("abc"))
        .await
        .unwrap();
    assert!(page.has_more);
    assert_eq!(server.seen()[0].0, "/emails?after=abc&limit=5");
}

const EXAMPLE: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

#[test]
fn webhooks_are_verified() {
    let verifier = Verifier::new(EXAMPLE).unwrap();
    assert_eq!(
        verifier.sign(
            "msg_p5jXN8AQM9LWM0D4loKWxJek",
            1614265330,
            br#"{"test": 2432232314}"#
        ),
        "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="
    );

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let body = br#"{"type":"email.sent","created_at":"2026-01-01T00:00:00Z","data":{}}"#;
    let headers = |timestamp: u64, signature: String| {
        let mut headers = Headers::new();
        headers.insert("svix-id", HeaderValue::from_static("evt"));
        headers.insert("svix-timestamp", HeaderValue::from(timestamp));
        headers.insert("svix-signature", signature.parse().unwrap());
        headers
    };
    let valid = headers(now, format!("v1,AAAA {}", verifier.sign("evt", now, body)));
    assert_eq!(verifier.verify(&valid, body).unwrap().kind, "email.sent");
    assert!(verifier.verify(&valid, b"{}").is_err());
    let old = headers(now - 600, verifier.sign("evt", now - 600, body));
    assert!(verifier.verify(&old, body).is_err());
    assert!(verifier.verify(&Headers::new(), body).is_err());
}

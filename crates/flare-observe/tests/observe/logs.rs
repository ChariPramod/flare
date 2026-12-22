use crate::support::Bench;
use axum::{
    Json, Router,
    body::Body,
    middleware::from_fn_with_state,
    routing::{get, post},
};
use flare_core::App;
use futures::stream;
use serde_json::{Value, json};
use std::time::Duration;

const SECRETS: [&str; 5] = [
    "private words",
    "cGRmIGJ5dGVz",
    "fl_abcdefghijklmnopqrstuvwxyz0123456789",
    "whsec_abcdefghijklmnopqrstuvwxyz",
    "hunter2",
];

fn routes() -> Router<App> {
    let answer =
        json!({"id": "1", "text": SECRETS[0], "token": SECRETS[2], "signing_secret": SECRETS[3]});
    Router::new()
        .route("/emails", post(async move || Json(answer)))
        .route(
            "/slow/{id}",
            get(async || std::future::pending::<()>().await),
        )
        .route(
            "/endless",
            get(async || Body::from_stream(stream::pending::<Result<String, std::io::Error>>())),
        )
        .route("/panic", get(async || axum::http::StatusCode::NOT_FOUND))
}

async fn logged(bench: &Bench) -> Router {
    let app = bench.test.app.clone();
    bench
        .test
        .authenticated(flare_observe::router().merge(routes()))
        .layer(from_fn_with_state(app, flare_observe::log_requests))
}

#[tokio::test]
async fn requests_are_logged_without_content_or_secrets() {
    let bench = Bench::new(&[]).await;
    let api = logged(&bench).await;
    let body = json!({"from": "Acme <a@example.com>", "to": "ada@gmail.com", "subject": SECRETS[0],
        "html": format!("<p>{}</p>", SECRETS[0]), "text": "private words\u{0}",
        "attachments": [{"filename": "a.pdf", "content": SECRETS[1]}], "password": SECRETS[4],
        "note": format!("key {}", SECRETS[2])});
    let id = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    let headers = [("x-request-id", id), ("user-agent", "resend-node:6.1.0")];
    let path = format!("/emails?dry_run=true&api_key={}", SECRETS[2]);
    let sent = bench
        .test
        .call_with(&api, "POST", &path, Some(body), &headers)
        .await;
    assert_eq!(sent.headers["x-request-id"], id);
    assert_eq!(sent.json["token"], SECRETS[2]);
    bench
        .test
        .call(&api, "GET", "/panic", None)
        .await
        .expect(404);
    flare_observe::flush_request_logs(&bench.test.app).await;

    let stored: Vec<String> =
        sqlx::query_scalar("select row_to_json(request_logs)::text from request_logs")
            .fetch_all(&bench.test.app.db)
            .await
            .unwrap();
    assert_eq!(stored.len(), 2);
    for secret in SECRETS {
        assert!(stored.iter().all(|row| !row.contains(secret)), "{secret}");
    }
    let log = bench
        .test
        .call(&api, "GET", &format!("/logs/{id}"), None)
        .await
        .expect(200);
    assert_eq!(log["object"], "log");
    assert_eq!(log["endpoint"], "/emails");
    assert_eq!(log["method"], "POST");
    assert_eq!(log["response_status"], 200);
    assert_eq!(log["user_agent"], "resend-node:6.1.0");
    assert_eq!(
        log["api_key"],
        json!({"id": bench.test.key_id, "name": "test"})
    );
    assert_eq!(log["request_body"]["to"], "ada@gmail.com");
    assert_eq!(log["request_body"]["attachments"][0]["filename"], "a.pdf");
    assert_eq!(log["query"]["dry_run"], "true");
    assert_eq!(log["response_body"]["id"], "1");

    for (filter, count) in [
        ("", 2),
        ("?status=4xx", 1),
        ("?status=200&method=post&endpoint=/emails", 1),
        ("?endpoint=/pan*", 1),
        ("?status=500", 0),
        ("?to=2020-01-01", 0),
    ] {
        let found = bench
            .test
            .call(&api, "GET", &format!("/logs{filter}"), None)
            .await
            .expect(200);
        assert_eq!(found["data"].as_array().unwrap().len(), count, "{filter}");
    }
    bench
        .test
        .call(&api, "GET", "/logs?status=ok", None)
        .await
        .expect(422);

    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    let other = async |path: String| {
        bench
            .test
            .call_with(&api, "GET", &path, None, &headers)
            .await
    };
    assert_eq!(other("/logs".into()).await.expect(200)["data"], json!([]));
    other(format!("/logs/{id}")).await.expect(404);
}

#[tokio::test]
async fn streams_pass_through_and_anonymous_requests_are_not_stored() {
    let bench = Bench::new(&[]).await;
    let api = logged(&bench).await;
    let request = axum::http::Request::get("/endless")
        .header("authorization", format!("Bearer {}", bench.test.key))
        .body(Body::empty())
        .unwrap();
    let answer = tower::ServiceExt::oneshot(api.clone(), request);
    let response = tokio::time::timeout(Duration::from_secs(5), answer)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(response.status(), 200);
    let headers = [("authorization", "Bearer fl_wrong")];
    bench
        .test
        .call_with(&api, "POST", "/emails", Some(json!({})), &headers)
        .await
        .expect(401);
    flare_observe::flush_request_logs(&bench.test.app).await;
    let rows: Vec<(String, Value)> = sqlx::query_as("select path, response_body from request_logs")
        .fetch_all(&bench.test.app.db)
        .await
        .unwrap();
    assert_eq!(rows, [("/endless".into(), json!("[NOT STORED: not JSON]"))]);
}

#[tokio::test]
async fn a_request_the_client_gave_up_on_is_counted_once_as_499() {
    let token = "metrics-token-that-is-long-enough-000";
    let bench = Bench::new(&[("METRICS_TOKEN", token)]).await;
    let api = logged(&bench).await;
    let request = bench.test.call(&api, "GET", "/slow/private-id", None);
    let gave_up = tokio::time::timeout(Duration::from_millis(500), request).await;
    assert!(gave_up.is_err());
    let public = flare_observe::public_router().with_state(bench.test.app.clone());
    let authorization = format!("Bearer {token}");
    let headers = [("authorization", authorization.as_str())];
    let page = bench
        .test
        .call_with(&public, "GET", "/internal/metrics", None, &headers)
        .await;
    let text = String::from_utf8(page.bytes.to_vec()).unwrap();
    let line = "flare_http_seconds_count{method=\"GET\",route=\"/slow/{id}\",status=\"499\",service=\"flare\"} 1";
    assert!(text.contains(line), "{text}");
    assert!(!text.contains("private-id"));
}

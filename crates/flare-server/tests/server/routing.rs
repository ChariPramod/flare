use crate::support::{EVERYTHING, Running};
use axum::{Router, routing::get};
use flare_core::{ApiError, testing::TestApp};
use flare_server::{Options, health};
use reqwest::{Client, Method};
use serde_json::{Value, json};

#[tokio::test]
async fn unknown_paths_and_methods_answer_in_json() {
    let server = Running::start(&[]).await;
    let http = Client::new();
    let missing = http.get(server.url("/nope")).send().await.unwrap();
    assert_eq!(missing.status(), 404);
    assert!(missing.headers().contains_key("x-request-id"));
    assert_eq!(
        missing.json::<Value>().await.unwrap(),
        json!({"statusCode": 404, "name": "not_found", "message": "The requested endpoint does not exist."})
    );
    for path in [
        "/v1",
        "/v1/elsewhere",
        "/V1/emails",
        "/v10/emails",
        "/socket.io/",
        "/docs",
        "/internal/elsewhere",
    ] {
        let missing = http.post(server.url(path)).bearer_auth(&server.test.key);
        let missing = missing.send().await.unwrap();
        assert_eq!(missing.status(), 404, "{path}");
        assert!(missing.headers().contains_key("x-request-id"), "{path}");
        assert_eq!(
            missing.json::<Value>().await.unwrap(),
            json!({"statusCode": 404, "name": "not_found", "message": "The requested endpoint does not exist."}),
            "{path}"
        );
    }
    let wrong = http.delete(server.url("/livez")).send().await.unwrap();
    assert_eq!(wrong.status(), 405);
    assert_eq!(
        wrong.json::<Value>().await.unwrap()["name"],
        "method_not_allowed"
    );
    server.stop().await;
}

#[tokio::test]
async fn readiness_reports_pending_migrations() {
    let server = Running::start(&[]).await;
    let http = Client::new();
    let live = http.get(server.url("/livez")).send().await.unwrap();
    assert_eq!(live.status(), 200);
    let ready = http.get(server.url("/readyz")).send().await.unwrap();
    assert_eq!(ready.status(), 200);
    health::probe(server.http.port()).await.unwrap();
    sqlx::query("delete from flare_migrations where name like '0000%'")
        .execute(&server.test.app.db)
        .await
        .unwrap();
    let pending = http.get(server.url("/readyz")).send().await.unwrap();
    assert_eq!(pending.status(), 503);
    assert_eq!(
        pending.json::<Value>().await.unwrap()["checks"],
        json!({"database": "ok", "storage": "ok", "migrations": "1 pending"})
    );
    assert!(health::probe(server.http.port()).await.is_err());
    server.stop().await;
}

#[tokio::test]
async fn only_the_dashboard_origin_may_call_from_a_browser() {
    let server = Running::start(&[("WEB_ORIGIN", "https://app.example.com")]).await;
    let preflight = |origin: &'static str| {
        Client::new()
            .request(Method::OPTIONS, server.url("/emails"))
            .header("origin", origin)
            .header("access-control-request-method", "POST")
            .header(
                "access-control-request-headers",
                "authorization,idempotency-key",
            )
            .send()
    };
    let allowed = preflight("https://app.example.com").await.unwrap();
    assert_eq!(allowed.status(), 200);
    let headers = allowed.headers();
    assert_eq!(
        headers["access-control-allow-origin"],
        "https://app.example.com"
    );
    assert_eq!(
        headers["access-control-allow-headers"],
        "authorization,idempotency-key"
    );
    let refused = preflight("https://evil.example.com").await.unwrap();
    assert!(
        !refused
            .headers()
            .contains_key("access-control-allow-origin")
    );
    server.stop().await;
}

async fn boom() -> &'static str {
    panic!("boom")
}

#[tokio::test]
async fn panics_and_slow_handlers_become_json_errors() {
    let test = TestApp::new().await;
    let stop = tokio_util::sync::CancellationToken::new();
    let router = flare_server::router::guarded(
        Router::new()
            .route("/panic", get(boom))
            .route(
                "/busy",
                get(|| async { Err::<(), ApiError>(sqlx::Error::PoolTimedOut.into()) }),
            )
            .route(
                "/stream",
                get(|| async { std::future::pending::<()>().await }),
            ),
        &stop,
    )
    .with_state(test.app.clone());
    let failed = test.call(&router, "GET", "/panic", None).await.expect(500);
    assert_eq!(failed["name"], "internal_server_error");
    assert!(!failed.to_string().contains("boom"));
    let busy = test.call(&router, "GET", "/busy", None).await;
    assert_eq!(busy.headers["retry-after"], "5");
    assert_eq!(busy.expect(503)["name"], "service_unavailable");
    stop.cancel();
    let stopped = test.call(&router, "GET", "/stream", None).await;
    assert_eq!(stopped.headers["retry-after"], "1");
    stopped.expect(503);
}

#[tokio::test]
async fn a_usable_request_id_is_kept() {
    let server = Running::start(&[]).await;
    let long = "a".repeat(129);
    for (given, kept) in [
        ("order-42/retry.1", true),
        ("two words", false),
        ("", false),
        (long.as_str(), false),
    ] {
        for path in ["/emails", "/nope"] {
            let answer = Client::new()
                .get(server.url(path))
                .bearer_auth(&server.test.key)
                .header("x-request-id", given)
                .send()
                .await
                .unwrap();
            let id = answer.headers()["x-request-id"].to_str().unwrap();
            assert_eq!(id == given, kept, "{path} {given:?} became {id}");
            assert!(kept || id.parse::<uuid::Uuid>().is_ok());
        }
    }
    server.stop().await;
}

#[tokio::test]
async fn a_worker_serves_only_its_own_monitoring() {
    const TOKEN: &str = "a-long-token-for-the-metrics-scraper";
    let settings = [("WORKER_PORT", "0"), ("METRICS_TOKEN", TOKEN)];
    let test = TestApp::with_env(&settings).await;
    let options = Options {
        api: false,
        ..EVERYTHING
    };
    let worker = Running::with(test, options).await;
    let status = async |path: &str, token: &str| {
        let request = Client::new().get(worker.url(path)).bearer_auth(token);
        request.send().await.unwrap().status().as_u16()
    };
    assert_eq!(status("/livez", "").await, 200);
    assert_eq!(status("/readyz", "").await, 200);
    assert_eq!(status("/health", "").await, 200);
    assert_eq!(status("/ready", "").await, 200);
    for path in ["/internal/metrics", "/metrics"] {
        assert_eq!(status(path, TOKEN).await, 200);
        assert_eq!(status(path, "wrong").await, 404);
    }
    assert_eq!(status("/emails", &worker.test.key).await, 404);
    worker.stop().await;
}

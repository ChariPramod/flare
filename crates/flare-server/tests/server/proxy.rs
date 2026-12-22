use crate::support::Running;
use axum::{
    Json, Router,
    body::Body,
    extract::{
        Request, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, Uri},
    response::Response,
    routing::{any, get},
};
use futures::{SinkExt, StreamExt};
use reqwest::Client;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio_tungstenite::{connect_async, tungstenite};

async fn describe(uri: Uri, headers: HeaderMap, request: Request) -> Json<Value> {
    let body = axum::body::to_bytes(request.into_body(), usize::MAX)
        .await
        .unwrap();
    let headers: Value = headers
        .iter()
        .map(|(name, value)| (name.to_string(), value.to_str().unwrap().into()))
        .collect::<serde_json::Map<_, _>>()
        .into();
    Json(json!({"uri": uri.to_string(), "headers": headers, "size": body.len()}))
}

async fn echo(mut socket: WebSocket) {
    while let Some(Ok(Message::Text(text))) = socket.recv().await {
        let reply = Message::Text(format!("echo {text}").into());
        if socket.send(reply).await.is_err() {
            break;
        }
    }
}

pub async fn upstream() -> String {
    let router = Router::new()
        .route("/v1/{*rest}", any(describe))
        .route(
            "/v1/slow",
            get(|| async {
                let chunks = futures::stream::iter(["one", "two"])
                    .then(|chunk| async move { Ok::<_, std::io::Error>(chunk) })
                    .chain(futures::stream::pending());
                Response::builder()
                    .header("connection", "x-hop")
                    .header("x-hop", "1")
                    .header("x-kept", "1")
                    .body(Body::from_stream(chunks))
                    .unwrap()
            }),
        )
        .route(
            "/socket.io/",
            get(|upgrade: WebSocketUpgrade| async { upgrade.on_upgrade(echo) }),
        );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });
    url
}

#[tokio::test]
async fn requests_stream_both_ways_with_safe_headers() {
    let upstream = upstream().await;
    let server = Running::start(&[("FLARE_UPSTREAM_URL", &upstream)]).await;
    let http = Client::new();
    let echoed: Value = http
        .post(server.url("/v1/elsewhere?q='x'&y=%27"))
        .header("x-forwarded-for", "6.6.6.6")
        .header("authorization", "Bearer token")
        .body(vec![7; 3_000_000])
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(echoed["uri"], "/v1/elsewhere?q=%27x%27&y=%27");
    assert_eq!(echoed["size"], 3_000_000);
    assert_eq!(echoed["headers"]["x-forwarded-for"], "127.0.0.1");
    assert_eq!(
        echoed["headers"]["x-forwarded-host"],
        server.http.to_string()
    );
    assert_eq!(echoed["headers"]["authorization"], "Bearer token");
    assert_eq!(echoed["headers"]["content-length"], "3000000");

    let response = http.get(server.url("/v1/slow")).send().await.unwrap();
    assert!(!response.headers().contains_key("x-hop"));
    assert_eq!(response.headers()["x-kept"], "1");
    let mut body = response.bytes_stream();
    assert_eq!(body.next().await.unwrap().unwrap(), "one");
    drop(body);
    server.stop().await;
}

#[tokio::test]
async fn websockets_pass_through() {
    let upstream = upstream().await;
    let server = Running::start(&[("FLARE_UPSTREAM_URL", &upstream)]).await;
    let url = format!("ws://{}/socket.io/?EIO=4", server.http);
    let (mut socket, _) = connect_async(url).await.unwrap();
    for word in ["hello", "again"] {
        socket.send(tungstenite::Message::text(word)).await.unwrap();
        let reply = socket.next().await.unwrap().unwrap();
        assert_eq!(reply.into_text().unwrap(), format!("echo {word}"));
    }
    socket.close(None).await.unwrap();
    server.stop().await;
}

#[tokio::test]
async fn an_unreachable_upstream_is_a_clear_error() {
    let server = Running::start(&[("FLARE_UPSTREAM_URL", "http://127.0.0.1:1")]).await;
    let response = Client::new()
        .get(server.url("/v1/elsewhere"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 502);
    let error: Value = response.json().await.unwrap();
    assert_eq!(error["name"], "service_unavailable");
    server.stop().await;
}

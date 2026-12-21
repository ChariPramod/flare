use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use serde_json::{Map, Value, json};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;

#[derive(Default)]
struct Script {
    status: Option<u16>,
    calls: Vec<(String, Value)>,
}

#[derive(Clone, Default)]
pub struct Provider {
    port: u16,
    script: Arc<Mutex<Script>>,
}

async fn answer(
    State(script): State<Arc<Mutex<Script>>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> Response {
    let mut script = script.lock().unwrap();
    let key = headers["x-server-api-key"].to_str().unwrap().to_owned();
    script.calls.push((key, body.clone()));
    if let Some(status) = script.status {
        let status = StatusCode::from_u16(status).unwrap();
        return (status, [("retry-after", "300")]).into_response();
    }
    let messages: Map<String, Value> = body["rcpt_to"]
        .as_array()
        .unwrap()
        .iter()
        .map(|address| address.as_str().unwrap())
        .map(|address| {
            (
                address.to_owned(),
                json!({"token": format!("token-{address}")}),
            )
        })
        .collect();
    Json(json!({"status": "success", "data": {"messages": messages}})).into_response()
}

impl Provider {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = Self {
            port: listener.local_addr().unwrap().port(),
            ..Self::default()
        };
        let router = Router::new()
            .route("/api/v1/send/raw", post(answer))
            .with_state(provider.script.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        provider
    }

    pub fn postal(&self) -> Value {
        json!({"id": "postal-main", "kind": "postal", "server_id": "server", "pool_id": "pool",
            "credential_version": "v1", "url": format!("http://127.0.0.1:{}", self.port),
            "api_key_env": "POSTAL_KEY", "webhook_public_key_env": "POSTAL_KEY"})
    }

    pub fn answer_with(&self, status: u16) {
        self.script.lock().unwrap().status = Some(status);
    }

    pub fn calls(&self) -> Vec<(String, Value)> {
        self.script.lock().unwrap().calls.clone()
    }
}

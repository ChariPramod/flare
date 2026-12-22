use axum::{
    Router,
    body::Bytes,
    extract::State,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use flare_core::{
    Tenant,
    testing::{TestApp, TestResponse},
};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    ops::Deref,
    sync::{Arc, Mutex},
};
use tokio::net::TcpListener;
use uuid::Uuid;

#[derive(Clone, Debug)]
pub struct Call {
    pub method: Method,
    pub path: String,
    pub headers: HeaderMap,
    pub body: String,
}

impl Call {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }

    pub fn header(&self, name: &str) -> &str {
        self.headers[name].to_str().unwrap()
    }
}

#[derive(Default)]
struct Script {
    calls: Mutex<Vec<Call>>,
    answers: Mutex<VecDeque<(u16, Value)>>,
}

pub struct Server {
    pub url: String,
    script: Arc<Script>,
}

async fn answer(
    State(script): State<Arc<Script>>,
    method: Method,
    uri: Uri,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    script.calls.lock().unwrap().push(Call {
        method,
        path: uri.to_string(),
        headers,
        body: String::from_utf8(body.to_vec()).unwrap(),
    });
    let (status, body) = script
        .answers
        .lock()
        .unwrap()
        .pop_front()
        .unwrap_or((200, json!({"ok": true})));
    (
        StatusCode::from_u16(status).unwrap(),
        [("apns-id", "apple-message")],
        axum::Json(body),
    )
        .into_response()
}

impl Server {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let script = Arc::new(Script::default());
        let router = Router::new().fallback(answer).with_state(script.clone());
        tokio::spawn(async move { axum::serve(listener, router).await });
        Self { url, script }
    }

    pub fn answers(&self, status: u16, body: Value) {
        self.script
            .answers
            .lock()
            .unwrap()
            .push_back((status, body));
    }

    pub fn calls(&self) -> Vec<Call> {
        self.script.calls.lock().unwrap().clone()
    }
}

pub struct Fixture {
    pub test: TestApp,
    pub router: Router,
    pub public: Router,
}

impl Deref for Fixture {
    type Target = TestApp;

    fn deref(&self) -> &TestApp {
        &self.test
    }
}

pub fn step(id: &str, kind: &str, controls: Value) -> Value {
    json!({"stepId": id, "name": id, "type": kind, "controlValues": controls})
}

pub fn in_app(id: &str, body: &str) -> Value {
    step(id, "in_app", json!({"body": body}))
}

pub fn delay(id: &str, minutes: u32) -> Value {
    step(id, "delay", json!({"amount": minutes, "unit": "minutes"}))
}

pub fn workflow(id: &str, steps: Vec<Value>) -> Value {
    json!({"workflowId": id, "name": id, "steps": steps})
}

impl Fixture {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(env: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(env).await;
        let router = test.authenticated(flare_notify::router(&test.app.config));
        let public = flare_notify::public_router(&test.app.config)
            .layer(axum::middleware::from_fn(flare_notify::inbox_cors))
            .with_state(test.app.clone());
        Self {
            test,
            router,
            public,
        }
    }

    pub async fn with_server() -> (Self, Server) {
        let server = Server::start().await;
        let url = server.url.as_str();
        let env = [
            ("WEBHOOK_ALLOWED_ORIGINS", url),
            ("TWILIO_API_URL", url),
            ("PLIVO_API_URL", url),
            ("APNS_API_URL", url),
        ];
        (Self::with_env(&env).await, server)
    }

    pub async fn request(&self, method: &str, path: &str, body: Value) -> TestResponse {
        let body = (!body.is_null()).then_some(body);
        self.call(&self.router, method, path, body).await
    }

    pub async fn as_key(&self, key: &str, method: &str, path: &str, body: Value) -> TestResponse {
        let body = (!body.is_null()).then_some(body);
        let authorization = format!("Bearer {key}");
        let headers = [("authorization", authorization.as_str())];
        self.call_with(&self.router, method, path, body, &headers)
            .await
    }

    pub async fn as_owner(&self, method: &str, path: &str, body: Value) -> TestResponse {
        let body = (!body.is_null()).then_some(body);
        let authorization = format!("Bearer {}", self.session_token());
        let organization = self.org_id.to_string();
        let environment = self.development.to_string();
        let headers = [
            ("authorization", authorization.as_str()),
            ("x-org-id", organization.as_str()),
            ("x-environment-id", environment.as_str()),
        ];
        self.call_with(&self.router, method, path, body, &headers)
            .await
    }

    pub async fn get(&self, path: &str) -> Value {
        self.request("GET", path, Value::Null).await.expect(200)
    }

    pub async fn post(&self, path: &str, body: Value) -> Value {
        self.request("POST", path, body).await.expect(201)
    }

    pub async fn workflow(&self, id: &str, steps: Vec<Value>) -> Value {
        self.post("/v1/workflows", workflow(id, steps)).await
    }

    pub async fn subscriber(&self, id: &str) {
        let profile = json!({"subscriberId": id, "firstName": "Ada", "email": format!("{id}@example.org"), "phone": "+15550001"});
        self.post("/v1/subscribers", profile).await;
    }

    pub async fn trigger(&self, name: &str, to: Value, payload: Value) -> Value {
        self.post(
            "/v1/events/trigger",
            json!({"name": name, "to": to, "payload": payload}),
        )
        .await
    }

    pub async fn sender(&self) {
        self.integration("email", "smtp", json!({"from": "Acme <hi@example.com>"}))
            .await;
    }

    pub async fn integration(&self, channel: &str, provider: &str, credentials: Value) -> Value {
        let body = json!({"identifier": format!("{provider}-main"), "name": provider, "provider": provider,
            "channel": channel, "credentials": credentials});
        self.post("/v1/integrations", body).await
    }

    pub async fn settle(&self) {
        let jobs = flare_notify::jobs(&self.app);
        loop {
            let mut worked = 0;
            for job in &jobs {
                worked += job.run_once(&self.app).await.unwrap();
            }
            if worked == 0 {
                return;
            }
        }
    }

    pub async fn sql(&self, statement: &'static str) {
        sqlx::raw_sql(statement)
            .execute(&self.app.db)
            .await
            .unwrap();
    }

    pub async fn wake(&self) {
        self.sql(
            "update workflow_executions set next_step_at = now() where status in ('queued', 'waiting')",
        )
        .await;
        self.settle().await;
    }

    pub async fn count(&self, query: &'static str) -> i64 {
        sqlx::query_scalar(query)
            .fetch_one(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn values(&self, query: &'static str) -> Vec<Value> {
        sqlx::query_scalar(query)
            .fetch_all(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn emails(&self) -> Vec<Value> {
        self.values("select request from messages order by created_at, id")
            .await
    }

    pub async fn runs(&self, workflow: &str) -> Vec<Value> {
        let mut runs = self.get(&format!("/workflows/{workflow}/runs")).await;
        runs["data"]
            .as_array_mut()
            .unwrap()
            .drain(..)
            .rev()
            .collect()
    }

    pub async fn detail(&self, run: &Value) -> Value {
        let path = format!(
            "/workflows/{}/runs/{}",
            text(run, "workflow_id"),
            text(run, "id")
        );
        self.get(&path).await
    }

    pub async fn run(&self, workflow: &str) -> Value {
        let runs = self.runs(workflow).await;
        assert_eq!(runs.len(), 1, "{runs:?}");
        self.detail(&runs[0]).await
    }

    pub async fn once(&self, steps: Vec<Value>, payload: Value) -> Value {
        self.subscriber("ada").await;
        self.workflow("once", steps).await;
        self.trigger("once", json!("ada"), payload).await;
        self.settle().await;
        self.run("once").await
    }

    pub async fn inbox_token(&self, subscriber: &str) -> String {
        let issued = self
            .get(&format!("/v1/subscribers/{subscriber}/inbox-token"))
            .await;
        text(&issued, "token").to_owned()
    }

    pub async fn inbox(&self, token: &str, method: &str, path: &str, body: Value) -> TestResponse {
        let body = (!body.is_null()).then_some(body);
        let authorization = format!("Bearer {token}");
        let headers = [("authorization", authorization.as_str())];
        self.call_with(&self.public, method, path, body, &headers)
            .await
    }

    pub fn production_tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.production,
        }
    }

    pub async fn production_key(&self) -> String {
        self.create_key(self.production_tenant(), "full_access", None)
            .await
            .1
    }

    pub async fn read_only_key(&self) -> String {
        let (id, key) = self.create_key(self.tenant(), "full_access", None).await;
        sqlx::query(
            "with full_key as (update api_keys set revoked_at = now() where id = $1 returning *)
             insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission)
             select org_id, environment_id, name, 'restricted:' || token_hash, prefix, 'read_only' from full_key",
        )
        .bind(id)
        .execute(&self.app.db)
        .await
        .unwrap();
        key
    }

    pub async fn set_role(&self, role: &str) {
        sqlx::query("update memberships set role = $1")
            .bind(role)
            .execute(&self.app.db)
            .await
            .unwrap();
    }

    pub async fn foreign_key(&self) -> String {
        let org: Uuid = sqlx::query_scalar(
            "insert into organizations(name, slug) values ('Other', 'other') returning id",
        )
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        let environment: Uuid = sqlx::query_scalar(
            "insert into environments(org_id, name) values ($1, 'Development') returning id",
        )
        .bind(org)
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        let tenant = Tenant {
            org_id: org,
            environment_id: environment,
        };
        self.create_key(tenant, "full_access", None).await.1
    }
}

pub fn text<'a>(value: &'a Value, field: &str) -> &'a str {
    value[field]
        .as_str()
        .unwrap_or_else(|| panic!("no {field} in {value}"))
}

pub fn find<'a>(run: &'a Value, step: &str) -> &'a Value {
    run["steps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|found| found["id"] == step)
        .unwrap()
}

pub fn statuses(run: &Value) -> Vec<&str> {
    run["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| text(step, "status"))
        .collect()
}

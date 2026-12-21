use axum::{Router, body::Bytes, extract::State, http::HeaderMap, http::StatusCode, routing::post};
use chrono::Utc;
use flare_core::{Principal, Tenant, crypto::new_webhook_secret, testing::TestApp};
use flare_delivery::{
    Submission,
    events::{DeliveryEvent, EventKind, record},
    submit,
};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU16, AtomicU64, AtomicUsize, Ordering},
    },
    time::Duration,
};
use uuid::Uuid;

#[derive(Clone)]
pub struct Hook {
    pub headers: HeaderMap,
    pub body: String,
}

impl Hook {
    pub fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }

    pub fn header(&self, name: &str) -> &str {
        self.headers[name].to_str().unwrap()
    }
}

#[derive(Default)]
pub struct Inner {
    hooks: Mutex<Vec<Hook>>,
    status: AtomicU16,
    delay_ms: AtomicU64,
    active: AtomicUsize,
    pub most_active: AtomicUsize,
}

#[derive(Clone)]
pub struct Receiver {
    pub url: String,
    pub origin: String,
    pub inner: Arc<Inner>,
}

async fn receive(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    body: Bytes,
) -> (StatusCode, &'static str) {
    let active = inner.active.fetch_add(1, Ordering::SeqCst) + 1;
    inner.most_active.fetch_max(active, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(inner.delay_ms.load(Ordering::SeqCst))).await;
    inner.active.fetch_sub(1, Ordering::SeqCst);
    inner.hooks.lock().unwrap().push(Hook {
        headers,
        body: String::from_utf8(body.to_vec()).unwrap(),
    });
    let status = StatusCode::from_u16(inner.status.load(Ordering::SeqCst)).unwrap();
    (status, "seen by the receiver")
}

impl Receiver {
    pub async fn start() -> Self {
        let inner = Arc::new(Inner::default());
        inner.status.store(200, Ordering::SeqCst);
        let router = Router::new()
            .route("/hook", post(receive))
            .with_state(inner.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self {
            url: format!("{origin}/hook"),
            origin,
            inner,
        }
    }

    pub fn answer(&self, status: u16) {
        self.inner.status.store(status, Ordering::SeqCst);
    }

    pub fn delay(&self, delay: Duration) {
        let delay = delay.as_millis() as u64;
        self.inner.delay_ms.store(delay, Ordering::SeqCst);
    }

    pub fn hooks(&self) -> Vec<Hook> {
        self.inner.hooks.lock().unwrap().clone()
    }

    pub fn take(&self) -> Vec<Hook> {
        std::mem::take(&mut self.inner.hooks.lock().unwrap())
    }
}

pub struct Bench {
    pub test: TestApp,
    pub api: Router,
}

impl Bench {
    pub async fn new(env: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(env).await;
        let api = test.authenticated(flare_observe::router());
        Self { test, api }
    }

    pub async fn with(receivers: &[&Receiver]) -> Self {
        let origins: Vec<&str> = receivers.iter().map(|one| one.origin.as_str()).collect();
        Self::new(&[("WEBHOOK_ALLOWED_ORIGINS", &origins.join(","))]).await
    }

    pub async fn ok(&self, method: &str, path: &str, body: Value) -> Value {
        let response = self.test.call(&self.api, method, path, Some(body)).await;
        let status = response.status.as_u16();
        assert!(
            (200..300).contains(&status),
            "{method} {path}: {}",
            response.json
        );
        response.json
    }

    pub async fn get(&self, path: &str) -> Value {
        self.test
            .call(&self.api, "GET", path, None)
            .await
            .expect(200)
    }

    pub async fn fails(&self, method: &str, path: &str, body: Value, status: u16) -> Value {
        self.test
            .call(&self.api, method, path, Some(body))
            .await
            .expect(status)
    }

    pub async fn webhook(&self, url: &str, events: &[&str]) -> (String, String) {
        let body = json!({"endpoint": url, "events": events});
        let created = self.ok("POST", "/webhooks", body).await;
        let text = |name: &str| created[name].as_str().unwrap().to_owned();
        (text("id"), text("signing_secret"))
    }

    pub fn other(&self) -> Tenant {
        Tenant {
            org_id: self.test.org_id,
            environment_id: self.test.production,
        }
    }

    pub async fn customer(&self) -> Tenant {
        let (org_id, environment_id) = sqlx::query_as(
            "with customer as (insert into organizations(name, slug)
                values ('Another customer', gen_random_uuid()::text) returning id)
             insert into environments(org_id, name) select id, 'Production' from customer
             returning org_id, id",
        )
        .fetch_one(&self.test.app.db)
        .await
        .unwrap();
        Tenant {
            org_id,
            environment_id,
        }
    }

    pub async fn endpoints(&self, tenant: Tenant, url: &str, count: usize) {
        let (ids, secrets): (Vec<Uuid>, Vec<String>) = (0..count)
            .map(|_| {
                let id = Uuid::new_v4();
                let scope = format!("{}/{}/webhook/{id}", tenant.org_id, tenant.environment_id);
                let secret = new_webhook_secret();
                (id, self.test.app.cipher.encrypt(&secret, &scope).unwrap())
            })
            .unzip();
        sqlx::query(
            "insert into webhook_endpoints(id, org_id, environment_id, name, url, secret_cipher)
             select e.id, $1, $2, 'Bulk', $3, e.secret from unnest($4::uuid[], $5::text[]) as e(id, secret)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(url)
        .bind(ids)
        .bind(secrets)
        .execute(&self.test.app.db)
        .await
        .unwrap();
    }

    pub async fn emit(&self, kind: &str, data: Value) -> Uuid {
        self.emit_as(self.test.tenant(), kind, data).await
    }

    pub async fn emit_as(&self, tenant: Tenant, kind: &str, data: Value) -> Uuid {
        let mut tx = self.test.app.tenant(tenant).await.unwrap();
        let id = flare_core::outbox::emit(&mut tx, tenant, kind, data)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        id
    }

    pub async fn send(&self, email: Value) -> Uuid {
        self.send_as(&self.test.principal(), email).await
    }

    pub async fn send_as(&self, principal: &Principal, email: Value) -> Uuid {
        let mut request = json!({"from": "Acme <hello@example.com>", "to": "ada@gmail.com",
            "subject": "Receipt", "html": "<p>Thanks</p>"});
        let fields = email.as_object().unwrap().clone();
        request.as_object_mut().unwrap().extend(fields);
        submit(
            &self.test.app,
            principal,
            vec![request],
            Submission::default(),
        )
        .await
        .unwrap()
        .data[0]
            .id
    }

    pub async fn happened(&self, email: Uuid, kind: EventKind, to: &str, data: Value) {
        let event = DeliveryEvent {
            tenant: self.test.tenant(),
            message_id: email,
            recipient: Some(to.to_owned()),
            kind,
            source: "test".into(),
            source_id: Uuid::new_v4().to_string(),
            occurred_at: Utc::now(),
            data,
        };
        record(&self.test.app, event).await.unwrap();
    }

    pub async fn job(&self, name: &str) -> u64 {
        let jobs = flare_observe::jobs(&self.test.app);
        let job = jobs.iter().find(|job| job.name == name).unwrap();
        job.run_once(&self.test.app).await.unwrap()
    }

    pub async fn deliver(&self) {
        while self.job("webhook-dispatch").await + self.job("webhook-delivery").await > 0 {}
    }

    pub async fn exhaust(&self) {
        for _ in 0..8 {
            self.sql(
                "update webhook_deliveries set next_attempt_at = now() where status = 'pending'",
            )
            .await;
            self.deliver().await;
        }
    }

    pub async fn sql(&self, statement: &'static str) {
        sqlx::raw_sql(statement)
            .execute(&self.test.app.db)
            .await
            .unwrap();
    }

    pub async fn count(&self, query: &'static str) -> i64 {
        sqlx::query_scalar(query)
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }
}

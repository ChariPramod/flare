use bytes::Bytes;
use flare_core::{
    Tenant,
    testing::{TestApp, TestResponse},
};
use flare_inbox::{jobs, receive};
use flare_mail::smtp_server::{Handler, Reply, Session};
use serde_json::{Value, json};
use uuid::Uuid;

pub struct Fixture {
    pub test: TestApp,
    pub router: axum::Router,
}

impl Fixture {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(env: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(env).await;
        let router = test.authenticated(flare_inbox::router());
        Self { test, router }
    }

    pub async fn call(&self, method: &str, path: &str, body: Option<Value>) -> TestResponse {
        self.test.call(&self.router, method, path, body).await
    }

    pub async fn call_as(
        &self,
        key: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        let header = format!("Bearer {key}");
        self.test
            .call_with(
                &self.router,
                method,
                path,
                body,
                &[("authorization", &header)],
            )
            .await
    }

    pub async fn call_with_role(
        &self,
        role: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        sqlx::query("update memberships set role = $1 where user_id = $2")
            .bind(role)
            .bind(self.test.user_id)
            .execute(&self.test.app.db)
            .await
            .unwrap();
        let headers = [
            (
                "authorization",
                format!("Bearer {}", self.test.session_token()),
            ),
            ("x-org-id", self.test.org_id.to_string()),
            ("x-environment-id", self.test.development.to_string()),
        ];
        let headers = headers
            .iter()
            .map(|(name, value)| (*name, value.as_str()))
            .collect::<Vec<_>>();
        self.test
            .call_with(&self.router, method, path, body, &headers)
            .await
    }

    pub async fn get(&self, path: &str) -> Value {
        self.call("GET", path, None).await.expect(200)
    }

    pub async fn smtp(&self, from: &str, to: &str, raw: &[u8]) -> Result<String, Reply> {
        self.deliver("203.0.113.9", from, &[to.to_owned()], raw)
            .await
    }

    pub async fn deliver(
        &self,
        ip: &str,
        from: &str,
        to: &[String],
        raw: &[u8],
    ) -> Result<String, Reply> {
        let handler = receive::handler(self.test.app.clone());
        let session = Session {
            peer: format!("{ip}:40000").parse().unwrap(),
            helo: "mail.example.org".into(),
            tls: true,
            account: None,
        };
        for recipient in to {
            handler.recipient(&session, from, recipient).await?;
        }
        let raw = Bytes::copy_from_slice(raw);
        handler.message(&session, from, to, raw).await
    }

    pub async fn second_organization(&self) -> Tenant {
        let (org_id, environment_id) = sqlx::query_as(
            "with org as (insert into organizations(name, slug) values ('Other', 'other') returning id)
             insert into environments(org_id, name) select id, 'Development' from org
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

    pub async fn run_jobs(&self) {
        for job in jobs(&self.test.app) {
            job.run_once(&self.test.app).await.unwrap();
        }
    }

    pub async fn receive(&self, from: &str, to: &str, raw: &str) -> String {
        let raw = raw.replace('\n', "\r\n");
        let id = self.smtp(from, to, raw.as_bytes()).await.unwrap();
        self.run_jobs().await;
        id
    }

    pub async fn inbox(&self, address: &str) -> String {
        let created = self
            .call("POST", "/inboxes", Some(json!({"email_address": address})))
            .await
            .expect(201);
        id(&created)
    }

    pub async fn count(&self, sql: &'static str) -> i64 {
        sqlx::query_scalar(sql)
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }

    pub async fn events(&self, kind: &str) -> Vec<Value> {
        sqlx::query_scalar("select data from event_outbox where type = $1 order by created_at, id")
            .bind(kind)
            .fetch_all(&self.test.app.db)
            .await
            .unwrap()
    }

    pub async fn sent(&self, id: &str) -> Value {
        sqlx::query_scalar("select request from messages where id = $1")
            .bind(id.parse::<Uuid>().unwrap())
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }
}

pub fn id(value: &Value) -> String {
    value["id"].as_str().unwrap().to_owned()
}

pub fn ids(listing: &Value) -> Vec<&str> {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap())
        .collect()
}

pub fn letter(from: &str, subject: &str, message_id: &str, extra: &str, body: &str) -> String {
    format!(
        "From: {from}\nTo: support@example.com\nSubject: {subject}\nMessage-ID: <{message_id}>\nDate: Mon, 4 May 2026 10:00:00 +0000\n{extra}Content-Type: text/plain; charset=utf-8\n\n{body}\n"
    )
}

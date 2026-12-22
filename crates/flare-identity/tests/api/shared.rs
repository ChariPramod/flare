use async_trait::async_trait;
use axum::{Router, middleware::from_fn_with_state};
use bytes::Bytes;
use flare_core::{
    Tenant,
    crypto::sha256_hex,
    testing::{TestApp, TestResponse},
};
use flare_identity::{
    forwarding::{self, Forwarding},
    password, transfers,
};
use flare_mail::smtp_server::{self, Handler, Reply, ServerOptions, serve};
use mail_parser::MessageParser;
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use std::sync::Arc;
use tokio::{
    net::TcpListener,
    sync::{
        Mutex,
        mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel},
    },
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

pub const PASSWORD: &str = "correct horse battery";

pub struct Api {
    pub test: TestApp,
    pub router: Router,
}

pub struct Stranger {
    pub tenant: Tenant,
    pub key: String,
    pub domain_id: Uuid,
    pub user_id: Uuid,
}

#[derive(Clone)]
pub struct Session {
    pub token: String,
    pub org_id: String,
    pub environment_id: String,
}

impl Api {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(overrides: &[(&str, &str)]) -> Self {
        let mut env = vec![("AUTH_RATE_LIMIT", "1000"), ("AUTH_RATE_BURST", "1000")];
        env.extend_from_slice(overrides);
        let test = TestApp::with_env(&env).await;
        let app = test.app.clone();
        let router = test
            .authenticated(flare_identity::router())
            .merge(flare_identity::public_router(&app).with_state(app.clone()))
            .layer(from_fn_with_state(
                Forwarding::new(app.clone()).unwrap(),
                forwarding::middleware,
            ))
            .layer(from_fn_with_state(app, transfers::cors));
        Self { test, router }
    }

    pub async fn with_password() -> Self {
        let api = Self::new().await;
        api.set_password(PASSWORD).await;
        api
    }

    pub async fn set_password(&self, value: &str) {
        let hash = password::hash(value).await.unwrap();
        sqlx::query("update users set password_hash = $1 where id = $2")
            .bind(hash)
            .bind(self.test.user_id)
            .execute(&self.test.app.db)
            .await
            .unwrap();
    }

    pub fn owner(&self) -> Session {
        Session {
            token: self.test.session_token(),
            org_id: self.test.org_id.to_string(),
            environment_id: self.test.development.to_string(),
        }
    }

    pub fn session(&self, issued: &Value) -> Session {
        Session {
            token: issued["token"].as_str().unwrap().to_owned(),
            ..self.owner()
        }
    }

    pub async fn as_role(&self, role: &str) -> Session {
        let user: Uuid = sqlx::query_scalar(
            "insert into users(email, name, password_hash) values ($1 || '-' || gen_random_uuid() || '@example.com', $1, $2) returning id",
        )
        .bind(role)
        .bind(password::hash(PASSWORD).await.unwrap())
        .fetch_one(&self.test.app.db)
        .await
        .unwrap();
        self.join(user, self.test.org_id, role).await;
        let email: String = self
            .value(&format!("select email from users where id = '{user}'"))
            .await;
        let issued = self
            .public(
                "POST",
                "/v1/auth/login",
                json!({"email": email, "password": PASSWORD}),
            )
            .await
            .expect(201);
        self.session(&issued)
    }

    pub async fn join(&self, user: Uuid, org: Uuid, role: &str) {
        sqlx::query("insert into memberships(org_id, user_id, role) values ($1, $2, $3)")
            .bind(org)
            .bind(user)
            .bind(role)
            .execute(&self.test.app.db)
            .await
            .unwrap();
    }

    pub async fn public(&self, method: &str, path: &str, body: Value) -> TestResponse {
        self.with_headers(method, path, Some(body), &[("authorization", "")])
            .await
    }

    pub async fn with_headers(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        headers: &[(&str, &str)],
    ) -> TestResponse {
        self.test
            .call_with(&self.router, method, path, body, headers)
            .await
    }

    pub async fn call_as(
        &self,
        key: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        let bearer = format!("Bearer {key}");
        self.with_headers(method, path, body, &[("authorization", &bearer)])
            .await
    }

    pub async fn call(&self, method: &str, path: &str, body: Option<Value>) -> TestResponse {
        self.call_as(&self.test.key, method, path, body).await
    }

    pub async fn call_in(
        &self,
        session: &Session,
        method: &str,
        path: &str,
        body: Option<Value>,
        extra: &[(&str, &str)],
    ) -> TestResponse {
        let bearer = format!("Bearer {}", session.token);
        let mut headers = vec![
            ("authorization", bearer.as_str()),
            ("x-org-id", session.org_id.as_str()),
            ("x-environment-id", session.environment_id.as_str()),
        ];
        headers.extend_from_slice(extra);
        self.with_headers(method, path, body, &headers).await
    }

    pub async fn call_as_session(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        self.call_in(&self.owner(), method, path, body, &[]).await
    }

    pub async fn invite(&self, email: &str, role: &str, token: &str) -> Uuid {
        sqlx::query_scalar(
            "insert into invites(org_id, email, role, token_hash, expires_at)
             values ($1, $2, $3, $4, now() + interval '1 day') returning id",
        )
        .bind(self.test.org_id)
        .bind(email)
        .bind(role)
        .bind(sha256_hex(token))
        .fetch_one(&self.test.app.db)
        .await
        .unwrap()
    }

    pub async fn stranger(&self) -> Stranger {
        let db = &self.test.app.db;
        let org_id: Uuid = sqlx::query_scalar(
            "insert into organizations(name, slug) values ('Globex', 'globex') returning id",
        )
        .fetch_one(db)
        .await
        .unwrap();
        let environment_id: Uuid = sqlx::query_scalar(
            "insert into environments(org_id, name) values ($1, 'Production') returning id",
        )
        .bind(org_id)
        .fetch_one(db)
        .await
        .unwrap();
        let user_id: Uuid = sqlx::query_scalar(
            "insert into users(email, name) values ('hank@globex.com', 'Hank') returning id",
        )
        .fetch_one(db)
        .await
        .unwrap();
        self.join(user_id, org_id, "owner").await;
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let (_, key) = self.test.create_key(tenant, "full_access", None).await;
        Stranger {
            tenant,
            key,
            domain_id: self.test.create_domain(tenant, "globex.com").await,
            user_id,
        }
    }

    pub async fn run_job(&self, name: &str) -> u64 {
        flare_identity::jobs(&self.test.app)
            .into_iter()
            .find(|job| job.name == name)
            .unwrap()
            .run_once(&self.test.app)
            .await
            .unwrap()
    }

    pub async fn execute(&self, sql: &str) -> u64 {
        sqlx::query(AssertSqlSafe(sql.to_owned()))
            .execute(&self.test.app.db)
            .await
            .unwrap()
            .rows_affected()
    }

    pub async fn value<T>(&self, sql: &str) -> T
    where
        T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
    {
        sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }

    pub async fn actions(&self) -> Vec<String> {
        sqlx::query_scalar("select action from audit_logs order by created_at, id")
            .fetch_all(&self.test.app.db)
            .await
            .unwrap()
    }
}

pub fn won(answers: &[TestResponse], status: u16) -> usize {
    answers
        .iter()
        .filter(|answer| answer.status.as_u16() == status)
        .count()
}

struct Inbox(UnboundedSender<String>);

#[async_trait]
impl Handler for Inbox {
    type Account = ();

    async fn recipient(&self, _: &smtp_server::Session<()>, _: &str, _: &str) -> Result<(), Reply> {
        Ok(())
    }

    async fn message(
        &self,
        _: &smtp_server::Session<()>,
        _: &str,
        _: &[String],
        raw: Bytes,
    ) -> Result<String, Reply> {
        self.0
            .send(String::from_utf8_lossy(&raw).into_owned())
            .unwrap();
        Ok("kept".into())
    }
}

pub struct Relay {
    pub port: u16,
    messages: Mutex<UnboundedReceiver<String>>,
}

impl Relay {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, messages) = unbounded_channel();
        let options = ServerOptions {
            hostname: "relay.example.test".into(),
            tls: None,
            require_auth: false,
            require_tls_for_auth: true,
            max_message_bytes: 1024 * 1024,
            max_recipients: 5,
            max_connections: 5,
            max_connections_per_ip: 5,
        };
        tokio::spawn(serve(
            listener,
            options,
            Arc::new(Inbox(sender)),
            CancellationToken::new(),
        ));
        Self {
            port,
            messages: Mutex::new(messages),
        }
    }

    pub async fn next(&self) -> String {
        self.messages.lock().await.recv().await.unwrap()
    }
}

pub fn text_of(mail: &str) -> String {
    MessageParser::default()
        .parse(mail.as_bytes())
        .unwrap()
        .body_text(0)
        .unwrap()
        .into_owned()
}

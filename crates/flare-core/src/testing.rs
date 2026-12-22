use crate::{
    app::App,
    auth::{Actor, Principal, Role, Tenant},
    config::{Config, StorageConfig},
    crypto::{new_api_key, random_bytes},
    db,
    dkim_keys::DkimPair,
    dns::FakeDns,
};
use axum::{
    Router,
    body::{Body, Bytes},
    http::{HeaderMap, Request, StatusCode, header},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use http_body_util::BodyExt;
use serde_json::Value;
use sqlx::{Connection, PgConnection};
use std::{
    collections::HashMap,
    sync::{Arc, OnceLock},
};
use tokio::sync::OnceCell;
use tower::ServiceExt;
use uuid::Uuid;

static TEMPLATE: OnceCell<String> = OnceCell::const_new();

pub fn admin_url() -> String {
    std::env::var("TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://flare:flare_dev@127.0.0.1:55440/flare".into())
}

fn with_database(url: &str, name: &str) -> String {
    let mut url = url::Url::parse(url).expect("TEST_DATABASE_URL is a URL");
    url.set_path(name);
    url.into()
}

async fn template() -> &'static str {
    TEMPLATE
        .get_or_init(|| async {
            let url = admin_url();
            let fingerprint = db::migrations_fingerprint().unwrap();
            let name = format!("flare_template_{}", &fingerprint[..16]);
            let mut admin = PgConnection::connect(&url)
                .await
                .expect("run scripts/rust-db.sh start first");
            sqlx::query("select pg_advisory_lock(hashtextextended('flare-test-template', 0))")
                .execute(&mut admin)
                .await
                .unwrap();
            let exists: bool =
                sqlx::query_scalar("select exists(select 1 from pg_database where datname = $1)")
                    .bind(&name)
                    .fetch_one(&mut admin)
                    .await
                    .unwrap();
            if !exists {
                let building = format!("{name}_building");
                for statement in [
                    format!("drop database if exists {building} with (force)"),
                    format!("create database {building}"),
                ] {
                    sqlx::raw_sql(sqlx::AssertSqlSafe(statement))
                        .execute(&mut admin)
                        .await
                        .unwrap();
                }
                let pool = db::connect(&with_database(&url, &building), 1)
                    .await
                    .unwrap();
                db::migrate(&pool).await.unwrap();
                pool.close().await;
                sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
                    "alter database {building} rename to {name}"
                )))
                .execute(&mut admin)
                .await
                .unwrap();
            }
            admin.close().await.unwrap();
            name
        })
        .await
}

pub fn dkim_pair() -> &'static DkimPair {
    static PAIR: OnceLock<DkimPair> = OnceLock::new();
    PAIR.get_or_init(|| {
        let path = std::env::temp_dir().join("flare-test-dkim-2048.pem");
        if let Ok(pem) = std::fs::read_to_string(&path)
            && let Ok(pair) = DkimPair::from_private_pem(&pem)
        {
            return pair;
        }
        let pair = DkimPair::generate_rsa().unwrap();
        let staging = path.with_extension(Uuid::new_v4().to_string());
        std::fs::write(&staging, &pair.private_pem).unwrap();
        std::fs::rename(&staging, &path).unwrap();
        pair
    })
}

pub struct TestApp {
    pub app: App,
    pub dns: Arc<FakeDns>,
    pub org_id: Uuid,
    pub user_id: Uuid,
    pub session_id: Uuid,
    pub development: Uuid,
    pub production: Uuid,
    pub key_id: Uuid,
    pub key: String,
    pub domain_id: Uuid,
    database: String,
}

#[derive(Debug)]
pub struct TestResponse {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub bytes: Bytes,
    pub json: Value,
}

impl TestResponse {
    #[track_caller]
    pub fn expect(self, status: u16) -> Value {
        assert_eq!(
            self.status.as_u16(),
            status,
            "unexpected response: {}",
            String::from_utf8_lossy(&self.bytes)
        );
        self.json
    }
}

impl TestApp {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(overrides: &[(&str, &str)]) -> Self {
        let admin = admin_url();
        let source = template().await;
        let database = format!("flare_t_{}", Uuid::new_v4().simple());
        let mut connection = PgConnection::connect(&admin).await.unwrap();
        sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
            "create database {database} template {source}"
        )))
        .execute(&mut connection)
        .await
        .unwrap();
        connection.close().await.unwrap();

        let mut env: HashMap<String, String> = [
            ("DATABASE_URL", with_database(&admin, &database)),
            (
                "JWT_SECRET",
                "test-jwt-secret-that-is-long-enough-00".into(),
            ),
            (
                "FLARE_ENCRYPTION_KEY",
                STANDARD.encode(random_bytes::<32>()),
            ),
            (
                "FLARE_STORAGE_DIR",
                "/nonexistent/replaced-by-memory".into(),
            ),
            ("MAIL_DEFAULT_DELIVERY_MODE", "capture".into()),
            ("MAIL_HELO_NAME", "mx.flare.test".into()),
            ("API_RATE_LIMIT", "10000".into()),
            ("API_RATE_BURST", "10000".into()),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), value))
        .collect();
        for (name, value) in overrides {
            env.insert((*name).to_owned(), (*value).to_owned());
        }
        let mut config = Config::from_map(env).unwrap();
        config.storage = StorageConfig::Memory;
        let pool = db::connect(&config.database_url, 8).await.unwrap();
        sqlx::raw_sql(
            "alter table event_outbox add constraint every_event_names_its_actor check (actor is not null)",
        )
        .execute(&pool)
        .await
        .unwrap();
        let dns = Arc::new(FakeDns::default());
        let app = App::assemble(config, pool, dns.clone()).unwrap();

        let org_id: Uuid = sqlx::query_scalar(
            "insert into organizations(name, slug) values ('Acme', 'acme') returning id",
        )
        .fetch_one(&app.db)
        .await
        .unwrap();
        sqlx::query(
            "update sending_policies set state = 'approved', daily_limit = 1000000, per_minute_limit = 10000,
                marketing_enabled = true, default_traffic_class = 'transactional' where org_id = $1",
        )
        .bind(org_id)
        .execute(&app.db)
        .await
        .unwrap();
        let user_id: Uuid = sqlx::query_scalar(
            "insert into users(email, name) values ('owner@example.com', 'Owner') returning id",
        )
        .fetch_one(&app.db)
        .await
        .unwrap();
        sqlx::query("insert into memberships(org_id, user_id, role) values ($1, $2, 'owner')")
            .bind(org_id)
            .bind(user_id)
            .execute(&app.db)
            .await
            .unwrap();
        let session_id: Uuid = sqlx::query_scalar(
            "insert into sessions(user_id, expires_at) values ($1, now() + interval '1 day') returning id",
        )
        .bind(user_id)
        .fetch_one(&app.db)
        .await
        .unwrap();
        let mut environments = Vec::new();
        for name in ["Development", "Production"] {
            let id: Uuid = sqlx::query_scalar(
                "insert into environments(org_id, name) values ($1, $2) returning id",
            )
            .bind(org_id)
            .bind(name)
            .fetch_one(&app.db)
            .await
            .unwrap();
            environments.push(id);
        }
        let [development, production] = environments[..] else {
            unreachable!()
        };
        let mut test = Self {
            app,
            dns,
            org_id,
            user_id,
            session_id,
            development,
            production,
            key_id: Uuid::nil(),
            key: String::new(),
            domain_id: Uuid::nil(),
            database,
        };
        (test.key_id, test.key) = test.create_key(test.tenant(), "full_access", None).await;
        test.domain_id = test.create_domain(test.tenant(), "example.com").await;
        test
    }

    pub fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.development,
        }
    }

    pub fn principal(&self) -> Principal {
        Principal {
            tenant: self.tenant(),
            actor: Actor::ApiKey {
                key_id: self.key_id,
            },
            role: Role::Developer,
            sending_only: false,
            domain_id: None,
            can_manage_keys: false,
            allow_publish: false,
            production: false,
        }
    }

    pub fn session_token(&self) -> String {
        let claims = serde_json::json!({
            "sub": self.user_id, "jti": self.session_id, "iss": "flare", "aud": "flare-dashboard",
            "exp": chrono::Utc::now().timestamp() + 3600,
        });
        jsonwebtoken::encode(
            &jsonwebtoken::Header::default(),
            &claims,
            &jsonwebtoken::EncodingKey::from_secret(self.app.config.jwt_secret.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    pub async fn create_key(
        &self,
        tenant: Tenant,
        permission: &str,
        domain_id: Option<Uuid>,
    ) -> (Uuid, String) {
        let key = new_api_key();
        let id = sqlx::query_scalar(
            "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id)
             values ($1, $2, 'test', $3, $4, $5, $6) returning id",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(&key.hash)
        .bind(&key.prefix)
        .bind(permission)
        .bind(domain_id)
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        (id, key.token)
    }

    pub async fn create_domain(&self, tenant: Tenant, name: &str) -> Uuid {
        let scope = format!("{}/{}", tenant.org_id, tenant.environment_id);
        let private = self
            .app
            .cipher
            .encrypt(&dkim_pair().private_pem, &scope)
            .unwrap();
        sqlx::query_scalar(
            "insert into domains(org_id, environment_id, name, status, receiving, dkim_selector, dkim_public, dkim_private_cipher, verified_at)
             values ($1, $2, $3, 'verified', true, 'flaretest', $4, $5, now()) returning id",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(name)
        .bind(&dkim_pair().public_key)
        .bind(private)
        .fetch_one(&self.app.db)
        .await
        .unwrap()
    }

    pub async fn call(
        &self,
        router: &Router,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        self.call_with(router, method, path, body, &[]).await
    }

    pub async fn call_with(
        &self,
        router: &Router,
        method: &str,
        path: &str,
        body: Option<Value>,
        headers: &[(&str, &str)],
    ) -> TestResponse {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::CONTENT_TYPE, "application/json");
        if !headers
            .iter()
            .any(|(name, _)| name.eq_ignore_ascii_case("authorization"))
        {
            request = request.header(header::AUTHORIZATION, format!("Bearer {}", self.key));
        }
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let body = body.map_or_else(Body::empty, |body| Body::from(body.to_string()));
        let response = router
            .clone()
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap();
        let (parts, body) = response.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes();
        TestResponse {
            status: parts.status,
            headers: parts.headers,
            json: serde_json::from_slice(&bytes).unwrap_or(Value::Null),
            bytes,
        }
    }

    pub fn authenticated(&self, router: Router<App>) -> Router {
        router
            .layer(axum::middleware::from_fn_with_state(
                self.app.clone(),
                crate::auth::middleware,
            ))
            .with_state(self.app.clone())
    }
}

impl Drop for TestApp {
    fn drop(&mut self) {
        let database = self.database.clone();
        let (done, finished) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let _done = done;
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                if let Ok(mut admin) = PgConnection::connect(&admin_url()).await {
                    let drop = format!("drop database if exists {database} with (force)");
                    let _ = sqlx::raw_sql(sqlx::AssertSqlSafe(drop))
                        .execute(&mut admin)
                        .await;
                }
            });
        });
        let _ = finished.recv_timeout(std::time::Duration::from_secs(2));
    }
}

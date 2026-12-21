use axum::Router;
use flare_core::{
    Tenant,
    testing::{TestApp, TestResponse},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub struct Api {
    pub test: TestApp,
    pub router: Router,
    pub public: Router,
}

pub struct Stranger {
    pub tenant: Tenant,
    pub key: String,
    pub domain_id: Uuid,
}

impl Api {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(overrides: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(overrides).await;
        Self {
            router: test.authenticated(flare_sending::router()),
            public: flare_sending::public_router().with_state(test.app.clone()),
            test,
        }
    }

    pub async fn call(&self, method: &str, path: &str, body: Option<Value>) -> TestResponse {
        self.test.call(&self.router, method, path, body).await
    }

    pub async fn get(&self, path: &str) -> Value {
        self.call("GET", path, None).await.expect(200)
    }

    pub async fn post(&self, path: &str, body: Value, status: u16) -> Value {
        self.call("POST", path, Some(body)).await.expect(status)
    }

    pub async fn call_as(
        &self,
        key: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        let bearer = format!("Bearer {key}");
        self.test
            .call_with(
                &self.router,
                method,
                path,
                body,
                &[("authorization", &bearer)],
            )
            .await
    }

    pub async fn call_as_session(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        let bearer = format!("Bearer {}", self.test.session_token());
        let (org, environment) = (
            self.test.org_id.to_string(),
            self.test.development.to_string(),
        );
        let headers = [
            ("authorization", bearer.as_str()),
            ("x-org-id", org.as_str()),
            ("x-environment-id", environment.as_str()),
        ];
        self.test
            .call_with(&self.router, method, path, body, &headers)
            .await
    }

    pub async fn open(&self, url: &str) -> TestResponse {
        let path = url
            .strip_prefix(&self.test.app.config.public_api_url)
            .unwrap_or(url);
        self.test.call(&self.public, "GET", path, None).await
    }

    pub async fn send(&self, changes: Value) -> Uuid {
        let sent = self.post("/emails", email(changes), 200).await;
        sent["id"].as_str().unwrap().parse().unwrap()
    }

    pub async fn stranger(&self) -> Stranger {
        let org_id: Uuid = sqlx::query_scalar(
            "insert into organizations(name, slug) values ('Globex', 'globex') returning id",
        )
        .fetch_one(&self.test.app.db)
        .await
        .unwrap();
        let environment_id: Uuid = sqlx::query_scalar(
            "insert into environments(org_id, name) values ($1, 'Production') returning id",
        )
        .bind(org_id)
        .fetch_one(&self.test.app.db)
        .await
        .unwrap();
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let (_, key) = self.test.create_key(tenant, "full_access", None).await;
        Stranger {
            tenant,
            key,
            domain_id: self.test.create_domain(tenant, "globex.com").await,
        }
    }

    pub async fn run_job(&self, name: &str) -> u64 {
        flare_sending::jobs(&self.test.app)
            .into_iter()
            .find(|job| job.name == name)
            .unwrap()
            .run_once(&self.test.app)
            .await
            .unwrap()
    }

    pub async fn execute(&self, sql: &'static str) {
        sqlx::query(sql).execute(&self.test.app.db).await.unwrap();
    }
}

pub fn email(changes: Value) -> Value {
    let mut email = json!({
        "from": "Acme <team@example.com>",
        "to": ["ada@example.org"],
        "subject": "Hello",
        "html": "<p>Hi Ada</p>",
    });
    for (field, value) in changes.as_object().unwrap() {
        email[field] = value.clone();
    }
    email
}

pub fn ids(listing: &Value) -> Vec<String> {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

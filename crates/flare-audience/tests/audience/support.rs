use axum::{
    Router,
    body::Body,
    extract::DefaultBodyLimit,
    http::{Request, header},
};
use flare_core::{Job, Tenant, testing::TestApp};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use std::ops::Deref;
use tower::ServiceExt;
use uuid::Uuid;

pub struct Audience {
    pub test: TestApp,
    pub router: Router,
    pub public: Router,
}

impl Deref for Audience {
    type Target = TestApp;

    fn deref(&self) -> &TestApp {
        &self.test
    }
}

impl Audience {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(env: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(env).await;
        let limit = DefaultBodyLimit::max(test.app.config.body_limit_bytes);
        let router = test.authenticated(flare_audience::router().layer(limit));
        let public = flare_audience::public_router().with_state(test.app.clone());
        Self {
            test,
            router,
            public,
        }
    }

    #[track_caller]
    pub fn get(&self, path: &str) -> impl Future<Output = Value> {
        self.request("GET", path, None, 200)
    }

    pub async fn post(&self, path: &str, body: Value) -> Value {
        let response = self.call(&self.router, "POST", path, Some(body)).await;
        assert!(
            response.status.is_success(),
            "POST {path}: {}",
            String::from_utf8_lossy(&response.bytes)
        );
        response.json
    }

    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        status: u16,
    ) -> Value {
        let response = self.call(&self.router, method, path, body).await;
        assert_eq!(
            response.status.as_u16(),
            status,
            "{method} {path}: {}",
            String::from_utf8_lossy(&response.bytes)
        );
        response.json
    }

    pub async fn contact(&self, email: &str, extra: Value) -> Uuid {
        let mut body = json!({"email": email});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        id(&self.post("/contacts", body).await)
    }

    pub async fn segment(&self, name: &str) -> Uuid {
        id(&self.post("/segments", json!({"name": name})).await)
    }

    pub async fn run(&self, name: &str) -> u64 {
        job(&self.test, name).run_once(&self.app).await.unwrap()
    }

    pub async fn settle(&self, name: &str) {
        for _ in 0..500 {
            if self.run(name).await == 0 {
                return;
            }
        }
        panic!("{name} never settles");
    }

    pub async fn drain(&self) {
        for _ in 0..200 {
            self.run("broadcasts").await;
            sqlx::query(
                "update broadcasts set next_dispatch_at = now() where status = 'sending' and error is null",
            )
            .execute(&self.app.db)
            .await
            .unwrap();
            let due: bool = sqlx::query_scalar(
                "select exists(select 1 from broadcasts
                 where status in ('scheduled', 'sending') and next_dispatch_at <= now() and error is null)",
            )
            .fetch_one(&self.app.db)
            .await
            .unwrap();
            if !due {
                return;
            }
        }
        panic!("the broadcast never ends");
    }

    pub async fn broadcast(&self, segment: Uuid, extra: Value) -> Uuid {
        let mut body = json!({
            "segment_id": segment, "from": "Acme <news@example.com>", "subject": "Hello {{{FIRST_NAME|there}}}",
            "html": "<p>Hi {{{contact.first_name|friend}}} <a href=\"{{{RESEND_UNSUBSCRIBE_URL}}}\">Unsubscribe</a></p>",
        });
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        id(&self.post("/broadcasts", body).await)
    }

    pub async fn people(&self, segment: Uuid, count: usize) {
        for n in 0..count {
            self.contact(
                &format!("p{n}@example.org"),
                json!({"first_name": format!("P{n}"), "segments": [{"id": segment}]}),
            )
            .await;
        }
    }

    pub async fn crowd(&self, segment: Uuid, count: i32) {
        let tenant = (self.org_id, self.development);
        sqlx::query(
            "with people as (
                insert into contacts(org_id, environment_id, email)
                select $1, $2, 'p' || n || '@example.org' from generate_series(1, $3) n returning id)
             insert into contact_list_members(org_id, environment_id, list_id, contact_id)
             select $1, $2, $4, id from people",
        )
        .bind(tenant.0)
        .bind(tenant.1)
        .bind(count)
        .bind(segment)
        .execute(&self.app.db)
        .await
        .unwrap();
    }

    pub async fn live(&self) {
        sqlx::query("insert into environment_settings(org_id, environment_id, delivery_mode) values ($1, $2, 'live') on conflict (org_id, environment_id) do update set delivery_mode = 'live'")
            .bind(self.org_id)
            .bind(self.development)
            .execute(&self.app.db)
            .await
            .unwrap();
    }

    pub async fn deliver(&self) {
        let jobs = flare_delivery::jobs(&self.app);
        let dispatch = jobs.iter().find(|job| job.name == "mail-dispatch").unwrap();
        dispatch.run_once(&self.app).await.unwrap();
    }

    pub async fn happened(&self, message: Uuid, kind: &str, recipient: &str, data: Value) {
        sqlx::query(
            "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
             values ($1, $2, $3, 'test', gen_random_uuid()::text, $4, $5, $6)",
        )
        .bind(self.org_id)
        .bind(self.development)
        .bind(message)
        .bind(kind)
        .bind(recipient)
        .bind(data)
        .execute(&self.app.db)
        .await
        .unwrap();
    }

    pub async fn events(&self, kind: &str) -> Vec<Value> {
        sqlx::query_scalar("select data from event_outbox where type = $1 order by created_at, id")
            .bind(kind)
            .fetch_all(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn stranger(&self) -> String {
        let tenant = Tenant {
            org_id: self.org_id,
            environment_id: self.production,
        };
        self.create_key(tenant, "full_access", None).await.1
    }

    pub async fn viewer(&self) -> String {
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

    pub async fn status_with(
        &self,
        key: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> u16 {
        let bearer = format!("Bearer {key}");
        let headers = [("authorization", bearer.as_str())];
        let response = self
            .call_with(&self.router, method, path, body, &headers)
            .await;
        response.status.as_u16()
    }

    pub async fn define(&self, name: &str, kind: &str) {
        let body = json!({"key": name, "type": kind});
        self.post("/contact-properties", body).await;
    }

    pub async fn upload(&self, parts: &[(&str, &str)]) -> (u16, Value) {
        let mut body = Vec::new();
        for (name, value) in parts {
            let file = if *name == "file" {
                "; filename=\"contacts.csv\"\r\nContent-Type: text/csv"
            } else {
                ""
            };
            body.extend_from_slice(
                format!("--edge\r\nContent-Disposition: form-data; name=\"{name}\"{file}\r\n\r\n")
                    .as_bytes(),
            );
            body.extend_from_slice(value.as_bytes());
            body.extend_from_slice(b"\r\n");
        }
        body.extend_from_slice(b"--edge--\r\n");
        let request = Request::post("/contacts/imports")
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=edge")
            .header(header::AUTHORIZATION, format!("Bearer {}", self.key))
            .body(Body::from(body))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }
}

pub fn job(test: &TestApp, name: &str) -> Job {
    flare_audience::jobs(&test.app)
        .into_iter()
        .find(|job| job.name == name)
        .unwrap()
}

#[track_caller]
pub fn id(value: &Value) -> Uuid {
    value["id"].as_str().unwrap().parse().unwrap()
}

pub fn emails(listing: &Value) -> Vec<&str> {
    let mut emails: Vec<&str> = listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|contact| contact["email"].as_str().unwrap())
        .collect();
    emails.sort_unstable();
    emails
}

use axum::Router;
use flare_core::{Tenant, testing::TestApp};
use serde_json::{Value, json};
use std::ops::Deref;
use uuid::Uuid;

pub struct Fixture {
    pub test: TestApp,
    pub router: Router,
}

impl Deref for Fixture {
    type Target = TestApp;

    fn deref(&self) -> &TestApp {
        &self.test
    }
}

pub fn trigger(event: &str) -> Value {
    json!({"key": "start", "type": "trigger", "config": {"event_name": event}})
}

pub fn email(key: &str) -> Value {
    json!({"key": key, "type": "send_email", "config": {"from": "Acme <hi@example.com>", "template": {"id": "welcome"}}})
}

pub fn delay(key: &str, duration: &str) -> Value {
    json!({"key": key, "type": "delay", "config": {"duration": duration}})
}

pub fn wait(key: &str, event: &str) -> Value {
    json!({"key": key, "type": "wait_for_event", "config": {"event_name": event, "timeout": "1 day"}})
}

pub fn chain(keys: &[&str]) -> Value {
    keys.windows(2)
        .map(|pair| json!({"from": pair[0], "to": pair[1]}))
        .collect()
}

impl Fixture {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(env: &[(&str, &str)]) -> Self {
        let test = TestApp::with_env(env).await;
        let router = test.authenticated(flare_automation::router());
        let fixture = Self { test, router };
        fixture
            .template(
                "welcome",
                "Hello {{first_name}}",
                "<p>Hi {{{first_name|there}}}, plan {{plan}}</p><a href=\"{{{RESEND_UNSUBSCRIBE_URL}}}\">Stop</a>",
                json!({"plan": "free"}),
            )
            .await;
        fixture
    }

    pub async fn template(&self, name: &str, subject: &str, html: &str, variables: Value) -> Uuid {
        let id = sqlx::query_scalar(
            "insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, $3, $3) returning id",
        )
        .bind(self.org_id)
        .bind(self.development)
        .bind(name)
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        sqlx::query(
            "insert into template_versions(org_id, environment_id, template_id, version, subject, html, variables)
             values ($1, $2, $3, 1, $4, $5, $6)",
        )
        .bind(self.org_id)
        .bind(self.development)
        .bind(id)
        .bind(subject)
        .bind(html)
        .bind(variables)
        .execute(&self.app.db)
        .await
        .unwrap();
        id
    }

    pub async fn contact(&self, email: &str) -> Uuid {
        sqlx::query_scalar(
            "insert into contacts(org_id, environment_id, email, first_name) values ($1, $2, $3, 'Ada') returning id",
        )
        .bind(self.org_id)
        .bind(self.development)
        .bind(email)
        .fetch_one(&self.app.db)
        .await
        .unwrap()
    }

    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Value,
    ) -> flare_core::testing::TestResponse {
        let body = (!body.is_null()).then_some(body);
        self.call(&self.router, method, path, body).await
    }

    pub async fn get(&self, path: &str) -> Value {
        self.request("GET", path, Value::Null).await.expect(200)
    }

    pub async fn automation(&self, steps: Value, connections: Value, settings: Value) -> Uuid {
        let body = json!({
            "name": "Welcome", "status": "enabled", "steps": steps, "connections": connections, "settings": settings,
        });
        id(&self.request("POST", "/automations", body).await.expect(201))
    }

    pub async fn simple(&self, steps: Vec<Value>) -> Uuid {
        let keys: Vec<String> = steps
            .iter()
            .map(|step| step["key"].as_str().unwrap().to_owned())
            .collect();
        let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
        self.automation(json!(steps), chain(&keys), json!({})).await
    }

    pub async fn send(&self, event: &str, email: &str, payload: Value) {
        self.request(
            "POST",
            "/events/send",
            json!({"event": event, "email": email, "payload": payload}),
        )
        .await
        .expect(202);
    }

    pub async fn settle(&self) {
        let jobs = flare_automation::jobs(&self.app);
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

    pub async fn rewind(&self, interval: &str) {
        for statement in [
            "update automation_steps set started_at = started_at - $1::interval, wake_at = wake_at - $1::interval, finished_at = finished_at - $1::interval",
            "update automation_runs set next_step_at = next_step_at - $1::interval, created_at = created_at - $1::interval, finished_at = finished_at - $1::interval",
            "update automation_events set created_at = created_at - $1::interval",
        ] {
            sqlx::query(statement)
                .bind(interval)
                .execute(&self.app.db)
                .await
                .unwrap_or_else(|error| panic!("{error}"));
        }
    }

    pub async fn count(&self, query: &'static str) -> i64 {
        sqlx::query_scalar(query)
            .fetch_one(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn emails(&self) -> Vec<Value> {
        sqlx::query_scalar("select request from messages order by created_at, id")
            .fetch_all(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn runs(&self, automation: Uuid) -> Vec<Value> {
        let mut runs = self.get(&format!("/automations/{automation}/runs")).await;
        runs["data"]
            .as_array_mut()
            .unwrap()
            .drain(..)
            .rev()
            .collect()
    }

    pub async fn run(&self, automation: Uuid) -> Value {
        let runs = self.runs(automation).await;
        assert_eq!(runs.len(), 1, "{runs:?}");
        let run = id(&runs[0]);
        self.get(&format!("/automations/{automation}/runs/{run}"))
            .await
    }

    pub fn production_tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.production,
        }
    }
}

pub fn id(value: &Value) -> Uuid {
    value["id"].as_str().unwrap().parse().unwrap()
}

pub fn step<'a>(run: &'a Value, key: &str) -> &'a Value {
    run["steps"]
        .as_array()
        .unwrap()
        .iter()
        .find(|step| step["key"] == key)
        .unwrap()
}

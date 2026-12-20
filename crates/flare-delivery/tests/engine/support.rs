use flare_core::{App, Tenant, testing::TestApp};
use flare_delivery::{Submission, submit};
use serde_json::{Value, json};
use uuid::Uuid;

pub fn email(to: &[&str]) -> Value {
    json!({"from": "Acme <team@example.com>", "to": to, "subject": "Hello", "text": "Hi"})
}

pub async fn send(test: &TestApp, to: &[&str]) -> Uuid {
    submit(
        &test.app,
        &test.principal(),
        vec![email(to)],
        Submission::default(),
    )
    .await
    .unwrap()
    .data[0]
        .id
}

pub async fn status(app: &App, id: Uuid) -> String {
    sqlx::query_scalar("select status from messages where id = $1")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

pub async fn message(app: &App, id: Uuid) -> Value {
    sqlx::query_scalar("select to_jsonb(m) from messages m where id = $1")
        .bind(id)
        .fetch_one(&app.db)
        .await
        .unwrap()
}

pub async fn recipient(app: &App, id: Uuid, address: &str) -> Value {
    sqlx::query_scalar(
        "select to_jsonb(r) from message_recipients r where message_id = $1 and address = $2",
    )
    .bind(id)
    .bind(address)
    .fetch_one(&app.db)
    .await
    .unwrap()
}

pub async fn emitted(app: &App, id: Uuid) -> Vec<(String, Value)> {
    sqlx::query_as(
        "select type, data from event_outbox where data->>'email_id' = $1 order by created_at, id",
    )
    .bind(id.to_string())
    .fetch_all(&app.db)
    .await
    .unwrap()
}

pub async fn emitted_kinds(app: &App, id: Uuid) -> Vec<String> {
    emitted(app, id)
        .await
        .into_iter()
        .map(|(kind, _)| kind)
        .collect()
}

pub async fn suppression(app: &App, tenant: Tenant, address: &str) -> Option<String> {
    sqlx::query_scalar("select reason from suppressions where org_id = $1 and address = $2")
        .bind(tenant.org_id)
        .bind(address)
        .fetch_optional(&app.db)
        .await
        .unwrap()
}

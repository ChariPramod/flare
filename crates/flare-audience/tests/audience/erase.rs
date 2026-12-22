use crate::support::{Audience, emails, id};
use flare_delivery::{Submission, submit};
use serde_json::{Value, json};
use uuid::Uuid;

const ADA: &str = "ada@example.org";
const TABLES: [&str; 18] = [
    "contacts",
    "contact_events",
    "contact_list_members",
    "contact_topic_preferences",
    "contact_import_errors",
    "messages",
    "message_recipients",
    "delivery_events",
    "sending_quota",
    "transport_attempts",
    "smtp_exchanges",
    "soft_bounces",
    "event_outbox",
    "webhook_deliveries",
    "webhook_attempts",
    "request_logs",
    "automation_events",
    "idempotency",
];

async fn send(app: &Audience, to: &[&str], extra: Value) -> Uuid {
    let mut email = json!({"from": "Acme <team@example.com>", "to": to, "subject": "Hello Ada", "text": "Dear Ada"});
    email
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    submit(
        &app.app,
        &app.principal(),
        vec![email],
        Submission::default(),
    )
    .await
    .unwrap()
    .data[0]
        .id
}

async fn traces(app: &Audience, text: &str) -> Vec<&'static str> {
    let mut found = Vec::new();
    for table in TABLES {
        let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "select count(*) from {table} t where to_jsonb(t)::text ilike '%' || $1 || '%'"
        )))
        .bind(text)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
        if count > 0 {
            found.push(table);
        }
    }
    found
}

async fn log(app: &Audience, path: &str, body: Value) {
    sqlx::query(
        "insert into request_logs(id, org_id, environment_id, method, path, status, latency_ms, request_body, response_body)
         values (gen_random_uuid(), $1, $2, 'POST', $3, 200, 1, $4, '{}')",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(path)
    .bind(body)
    .execute(&app.app.db)
    .await
    .unwrap();
}

async fn webhook(app: &Audience) {
    sqlx::query(
        "with endpoint as (insert into webhook_endpoints(org_id, environment_id, name, url, secret_cipher)
            values ($1, $2, 'Hook', 'https://hook.example', 'x') returning id),
         delivery as (insert into webhook_deliveries(org_id, environment_id, endpoint_id, event_id, payload)
            select $1, $2, endpoint.id, e.id, json_build_object('type', e.type, 'created_at', e.created_at, 'data', e.data)::text
            from event_outbox e, endpoint returning id, payload)
         insert into webhook_attempts(org_id, environment_id, delivery_id, ordinal, url, response_excerpt)
         select $1, $2, id, 1, 'https://hook.example', payload from delivery",
    )
    .bind(app.org_id)
    .bind(app.development)
    .execute(&app.app.db)
    .await
    .unwrap();
}

async fn suppress(app: &Audience, address: &str) {
    sqlx::query("insert into suppressions(org_id, address, reason) values ($1, $2, 'hard_bounce')")
        .bind(app.org_id)
        .bind(address)
        .execute(&app.app.db)
        .await
        .unwrap();
}

#[tokio::test]
async fn an_erased_contact_leaves_only_the_counts() {
    let app = Audience::new().await;
    app.define("plan", "string").await;
    let news = app.segment("News").await;
    let ada = app
        .contact(
            ADA,
            json!({"first_name": "Augusta", "last_name": "Kingsley", "properties": {"plan": "secretive"}, "segments": [{"id": news}]}),
        )
        .await;
    app.contact("canada@example.org", json!({"segments": [{"id": news}]}))
        .await;
    let shared = send(
        &app,
        &["ada@example.org", "canada@example.org"],
        json!({"headers": {"X-Person": "ada@example.org"}}),
    )
    .await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    app.deliver().await;
    app.happened(
        shared,
        "opened",
        ADA,
        json!({"open": {"ipAddress": "192.0.2.77", "userAgent": "AdaMail"}}),
    )
    .await;
    log(
        &app,
        "/contacts/ada%40example.org",
        json!({"body": {"email": "Ada@example.org"}}),
    )
    .await;
    log(
        &app,
        "/contacts/canada@example.org",
        json!({"body": {"email": "canada@example.org"}}),
    )
    .await;
    webhook(&app).await;
    suppress(&app, ADA).await;
    let stats = format!("/broadcasts/{broadcast}");
    let before = app.get(&stats).await;
    let recipients: i64 = sqlx::query_scalar("select count(*) from message_recipients")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert!(traces(&app, ADA).await.len() > 5);

    let answer = app
        .request("POST", "/contacts/Ada@example.org/erase", None, 200)
        .await;
    assert_eq!(answer["object"], "contact_erasure");
    assert_eq!(id(&answer), ada);
    assert_eq!(answer["removed"]["emails"], 2);
    assert_eq!(answer["removed"]["request_logs"], 1);
    assert!(answer["removed"]["webhook_events"].as_i64().unwrap() >= 3);
    assert_eq!(answer["kept"]["suppression"], "hard_bounce");

    let own: Vec<String> = sqlx::query_scalar(
        "select t.line from (select to_jsonb(m)::text as line from messages m
            union all select to_jsonb(r)::text from message_recipients r
            union all select to_jsonb(e)::text from delivery_events e
            union all select to_jsonb(o)::text from event_outbox o
            union all select to_jsonb(d)::text from webhook_deliveries d
            union all select to_jsonb(a)::text from webhook_attempts a
            union all select to_jsonb(l)::text from request_logs l
            union all select to_jsonb(q)::text from sending_quota q
            union all select to_jsonb(t)::text from transport_attempts t
            union all select to_jsonb(c)::text from contacts c) t where t.line ~* '(^|[^n])ada(@|%40)example.org'",
    )
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(own, [""; 0]);
    for trace in [
        "Augusta",
        "Kingsley",
        "secretive",
        "192.0.2.77",
        "AdaMail",
        "Hello Ada",
    ] {
        assert_eq!(traces(&app, trace).await, [""; 0], "{trace}");
    }
    assert!(
        traces(&app, "canada@example.org")
            .await
            .contains(&"messages")
    );
    let kept: i64 = sqlx::query_scalar("select count(*) from suppressions where address = $1")
        .bind(ADA)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(kept, 1);
    let after: i64 = sqlx::query_scalar("select count(*) from message_recipients")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(after, recipients);
    assert_eq!(app.get(&stats).await, before);
    assert_eq!(emails(&app.get("/contacts").await), ["canada@example.org"]);
    assert_eq!(app.events("contact.deleted").await.len(), 1);
    for gone in [ada.to_string(), ADA.to_owned()] {
        app.request("POST", &format!("/contacts/{gone}/erase"), None, 404)
            .await;
    }
    let again = app.contact(ADA, json!({})).await;
    assert_ne!(again, ada);
    assert_eq!(
        app.get("/contacts/ada@example.org").await["first_name"],
        Value::Null
    );
}

#[tokio::test]
async fn waiting_emails_are_stopped_and_running_ones_block() {
    let app = Audience::new().await;
    let ada = app.contact(ADA, json!({})).await;
    let path = format!("/contacts/{ada}/erase");
    let later = send(&app, &[ADA], json!({"scheduled_at": "in 2 days"})).await;
    let busy = send(&app, &[ADA, "bob@example.org"], json!({})).await;
    let refused = app.request("POST", &path, None, 409).await;
    assert_eq!(refused["name"], "emails_in_progress");
    let states: Vec<String> =
        sqlx::query_scalar("select status from messages where id = any($1) order by status")
            .bind([later, busy])
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    assert_eq!(states, ["queued", "scheduled"]);
    assert_eq!(app.get("/contacts/ada@example.org").await["email"], ADA);
    app.deliver().await;
    app.request("POST", &path, None, 200).await;
    let status: String = sqlx::query_scalar("select status from messages where id = $1")
        .bind(later)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(status, "canceled");
}

#[tokio::test]
async fn a_deleted_contact_can_still_be_erased_by_its_owner_only() {
    let app = Audience::new().await;
    let ada = app.contact(ADA, json!({"first_name": "Ada"})).await;
    let path = format!("/contacts/{ada}/erase");
    let viewer = app.viewer().await;
    assert_eq!(app.status_with(&viewer, "POST", &path, None).await, 403);
    let stranger = app.stranger().await;
    assert_eq!(app.status_with(&stranger, "POST", &path, None).await, 404);
    app.request("POST", "/contacts/none/erase", None, 422).await;
    app.request("DELETE", &format!("/contacts/{ada}"), None, 200)
        .await;
    app.request("POST", &path, None, 200).await;
    assert_eq!(traces(&app, ADA).await, [""; 0]);
    assert_eq!(app.events("contact.deleted").await.len(), 1);
}

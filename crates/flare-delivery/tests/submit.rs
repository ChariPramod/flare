use flare_core::{Principal, testing::TestApp};
use flare_delivery::{Submission, submit, submit::change_schedule};
use mail_parser::MessageParser;
use serde_json::{Value, json};
use std::{pin::pin, time::Duration};
use uuid::Uuid;

fn email() -> Value {
    json!({"from": "Acme <team@example.com>", "to": ["a@example.org"], "bcc": "hidden@example.org",
        "subject": "Hello", "html": "<p>Hi <a href=\"https://example.com\">x</a></p>"})
}

async fn send(test: &TestApp, request: Value) -> flare_core::Result<Uuid> {
    submit(
        &test.app,
        &test.principal(),
        vec![request],
        Submission::default(),
    )
    .await
    .map(|outcome| outcome.data[0].id)
}

async fn scalar<T>(test: &TestApp, query: &'static str, id: Uuid) -> T
where
    T: Send + Unpin + for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres>,
{
    sqlx::query_scalar(query)
        .bind(id)
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn stores_a_signed_message_and_hides_bcc() {
    let test = TestApp::new().await;
    sqlx::query("update domains set click_tracking = true, open_tracking = true")
        .execute(&test.app.db)
        .await
        .unwrap();
    let mut request = email();
    request["attachments"] = json!([{"filename": "a.txt", "content": "aGk="}]);
    let id = send(&test, request).await.unwrap();
    let key: String = scalar(&test, "select mime_key from messages where id = $1", id).await;
    let raw = test.app.store.get(&key, 1_000_000).await.unwrap();
    let text = String::from_utf8_lossy(&raw);
    assert!(text.starts_with("DKIM-Signature:"));
    assert!(!text.contains("hidden@example.org"));
    let parsed = MessageParser::default().parse(&raw[..]).unwrap();
    assert_eq!(
        parsed.message_id(),
        Some(format!("{id}@example.com").as_str())
    );
    assert!(parsed.body_html(0).unwrap().contains("/t/"));
    let recipients: i64 = scalar(
        &test,
        "select count(*) from message_recipients where message_id = $1 and status = 'queued'",
        id,
    )
    .await;
    assert_eq!(recipients, 2);
    let events: i64 = scalar(
        &test,
        "select count(*) from event_outbox where type = 'email.queued' and data->>'email_id' = $1::text",
        id,
    )
    .await;
    assert_eq!(events, 1);
}

#[tokio::test]
async fn idempotency_replays_and_detects_conflicts() {
    let test = TestApp::new().await;
    let with_key = |request: Value| {
        let app = test.app.clone();
        let principal = test.principal();
        async move {
            let submission = Submission {
                idempotency_key: Some("order-1".into()),
                ..Submission::default()
            };
            submit(&app, &principal, vec![request], submission).await
        }
    };
    let (first, second) = tokio::join!(with_key(email()), with_key(email()));
    assert_eq!(first.unwrap().data, second.unwrap().data);
    let mut changed = email();
    changed["subject"] = "Other".into();
    let conflict = with_key(changed).await.unwrap_err();
    assert_eq!(conflict.name, "invalid_idempotent_request");
    let messages: i64 = sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    assert_eq!(messages, 1);
}

#[tokio::test]
async fn permissive_batches_keep_good_emails() {
    let test = TestApp::new().await;
    let mut bad = email();
    bad["to"] = "nope".into();
    let batch = |permissive| Submission {
        batch: true,
        permissive,
        ..Submission::default()
    };
    let requests = vec![email(), bad, email()];
    let outcome = submit(&test.app, &test.principal(), requests.clone(), batch(true))
        .await
        .unwrap();
    assert_eq!(outcome.data.len(), 2);
    assert_eq!(outcome.errors[0].index, 1);
    let strict = submit(&test.app, &test.principal(), requests, batch(false))
        .await
        .unwrap_err();
    assert!(strict.message.starts_with("Email 1:"));
}

#[tokio::test]
async fn suppressed_recipients_are_not_queued() {
    let test = TestApp::new().await;
    sqlx::query("insert into suppressions(org_id, address, reason) values ($1, 'a@example.org', 'manual'), ($1, 'hidden@example.org', 'manual')")
        .bind(test.org_id)
        .execute(&test.app.db)
        .await
        .unwrap();
    let id = send(&test, email()).await.unwrap();
    let status: String = scalar(&test, "select status from messages where id = $1", id).await;
    assert_eq!(status, "suppressed");
}

#[tokio::test]
async fn live_mode_needs_a_verified_domain_and_a_route() {
    let test = TestApp::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let mut request = email();
    request["from"] = "a@unknown.example".into();
    let error = send(&test, request).await.unwrap_err();
    assert_eq!(error.status, 403);
    assert!(error.hint.is_some());
    assert_eq!(
        send(&test, email()).await.unwrap_err().name,
        "route_required"
    );
    let mut magic = email();
    magic["to"] = "delivered+1@resend.dev".into();
    magic.as_object_mut().unwrap().remove("bcc");
    let id = send(&test, magic).await.unwrap();
    assert!(scalar::<bool>(&test, "select sandbox from messages where id = $1", id).await);
}

#[tokio::test]
async fn capture_mode_accepts_any_sender_but_scoped_keys_stay_scoped() {
    let test = TestApp::new().await;
    let mut request = email();
    request["from"] = "onboarding@resend.dev".into();
    send(&test, request.clone()).await.unwrap();
    let scoped = Principal {
        domain_id: Some(test.domain_id),
        sending_only: true,
        ..test.principal()
    };
    let refused = submit(&test.app, &scoped, vec![request], Submission::default())
        .await
        .unwrap_err();
    assert_eq!(refused.status, 403);
}

fn from_new_domains(count: usize) -> Vec<Value> {
    (0..count)
        .map(|index| {
            let mut request = email();
            request["from"] = format!("team@new{index}.example").into();
            request
        })
        .collect()
}

#[tokio::test]
async fn keys_of_new_domains_are_made_outside_transactions() {
    let test = TestApp::new().await;
    let principal = test.principal();
    let requests = from_new_domains(5);
    let mut submission = pin!(submit(
        &test.app,
        &principal,
        requests,
        Submission::default()
    ));
    let (mut samples, mut open) = (0, 0);
    loop {
        tokio::select! {
            outcome = &mut submission => {
                assert_eq!(outcome.unwrap().data.len(), 5);
                break;
            }
            () = tokio::time::sleep(Duration::from_millis(5)) => {}
        }
        let is_open: bool = sqlx::query_scalar(
            "select exists(select 1 from pg_stat_activity
                where datname = current_database() and state = 'idle in transaction')",
        )
        .fetch_one(&test.app.db)
        .await
        .unwrap();
        samples += 1;
        open += usize::from(is_open);
    }
    assert!(samples > 10, "{samples}");
    assert!(open * 2 < samples, "{open} of {samples}");
}

#[tokio::test]
async fn one_request_adds_a_limited_number_of_domains() {
    let test = TestApp::new().await;
    let submission = Submission {
        permissive: true,
        batch: true,
        ..Submission::default()
    };
    let principal = test.principal();
    let batch = || {
        let mut requests = from_new_domains(7);
        requests.push(email());
        submit(&test.app, &principal, requests, submission.clone())
    };
    let first = batch().await.unwrap();
    assert_eq!(first.data.len(), 6);
    let refused: Vec<usize> = first.errors.iter().map(|error| error.index).collect();
    assert_eq!(refused, [5, 6]);
    assert!(first.errors[0].message.contains("at most 5 new domains"));
    let second = batch().await.unwrap();
    assert_eq!((second.data.len(), second.errors.len()), (8, 0));
}

async fn publish_template(test: &TestApp, variables: Value) {
    let template: Uuid = sqlx::query_scalar(
        "insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, 'Welcome', 'welcome') returning id",
    )
    .bind(test.org_id)
    .bind(test.development)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into template_versions(org_id, environment_id, template_id, version, subject, html, variables, sender, reply_to)
         values ($1, $2, $3, 1, 'Hi {{name}}', '<p>{{{name}}}</p>', $4, 'Acme <team@example.com>', '{help@example.com}')",
    )
    .bind(test.org_id)
    .bind(test.development)
    .bind(template)
    .bind(variables)
    .execute(&test.app.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn a_template_brings_its_sender_and_asks_for_missing_variables() {
    let test = TestApp::new().await;
    publish_template(&test, json!({"name": null})).await;
    let request = |template: Value| json!({"to": "b@example.org", "template": template});
    let refused = send(&test, request(json!({"id": "welcome"})))
        .await
        .unwrap_err();
    assert_eq!(refused.message, "The template needs a value for `name`.");
    let id = send(
        &test,
        request(json!({"id": "welcome", "variables": {"name": "Ada"}})),
    )
    .await
    .unwrap();
    let stored: Value = scalar(&test, "select request from messages where id = $1", id).await;
    assert_eq!(stored["from"], "Acme <team@example.com>");
    assert_eq!(stored["reply_to"], json!(["help@example.com"]));
    let refused = send(
        &test,
        json!({"to": "b@example.org", "subject": "Hi", "text": "x"}),
    )
    .await
    .unwrap_err();
    assert_eq!(refused.message, "Missing `from` field.");
}

#[tokio::test]
async fn templates_render_by_alias() {
    let test = TestApp::new().await;
    publish_template(&test, json!({"name": "there"})).await;
    let id = send(
        &test,
        json!({"from": "a@example.com", "to": "b@example.org", "template": {"id": "welcome", "variables": {"name": "<Ada>"}}}),
    )
    .await
    .unwrap();
    let html: String = scalar(
        &test,
        "select request->>'html' from messages where id = $1",
        id,
    )
    .await;
    assert_eq!(html, "<p>&lt;Ada&gt;</p>");
    let subject: String = scalar(&test, "select subject from messages where id = $1", id).await;
    assert_eq!(subject, "Hi <Ada>");
}

#[tokio::test]
async fn schedules_move_and_cancel_until_delivery_starts() {
    let test = TestApp::new().await;
    let mut request = email();
    request["scheduled_at"] = "in 1 hour".into();
    let id = send(&test, request).await.unwrap();
    let principal = test.principal();
    change_schedule(&test.app, &principal, id, Some("in 2 hours"))
        .await
        .unwrap();
    change_schedule(&test.app, &principal, id, None)
        .await
        .unwrap();
    let status: String = scalar(&test, "select status from messages where id = $1", id).await;
    assert_eq!(status, "canceled");
    assert!(
        change_schedule(&test.app, &principal, id, None)
            .await
            .is_err()
    );
}

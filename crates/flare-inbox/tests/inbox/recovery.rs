use crate::support::{Fixture, letter};
use flare_inbox::jobs;
use serde_json::json;
use uuid::Uuid;

const HELLO: &[u8] = b"From: ada@example.org\r\nSubject: Hi\r\nMessage-ID: <1@a>\r\n\r\nHello\r\n";

async fn store_like_typescript(fixture: &Fixture, stored: bool) -> Uuid {
    let app = &fixture.test.app;
    let tenant = fixture.test.tenant();
    let id = Uuid::new_v4();
    let key = format!(
        "{}/{}/inbound/{id}.eml",
        tenant.org_id, tenant.environment_id
    );
    let raw = letter(
        "ada@example.org",
        "Hi",
        &format!("{id}@example.org"),
        "",
        "Hello",
    );
    let size = raw.len() as i32;
    if stored {
        app.store
            .upload(&app.db, tenant, &key, raw, "message/rfc822")
            .await
            .unwrap();
    }
    sqlx::query(
        "insert into inbound_messages(id, org_id, environment_id, domain_id, postal_id, content_hash,
            mail_from, rcpt_to, raw_key, size)
         values ($1, $2, $3, $4, $5, 'hash', 'ada@example.org', 'support@example.com', $6, $7)",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(fixture.test.domain_id)
    .bind(id.to_string())
    .bind(key)
    .bind(size)
    .execute(&app.db)
    .await
    .unwrap();
    id
}

#[tokio::test]
async fn rows_stored_by_typescript_are_parsed_once_by_competing_workers() {
    let fixture = Fixture::new().await;
    for _ in 0..12 {
        store_like_typescript(&fixture, true).await;
    }
    let workers: Vec<_> = (0..3)
        .map(|_| {
            let app = fixture.test.app.clone();
            tokio::spawn(async move {
                let job = jobs(&app).remove(0);
                while job.run_once(&app).await.unwrap() > 0 {}
            })
        })
        .collect();
    for worker in workers {
        worker.await.unwrap();
    }
    assert_eq!(
        fixture
            .count("select count(*) from inbound_messages where status = 'parsed' and attempts = 1")
            .await,
        12
    );
    assert_eq!(fixture.events("email.received").await.len(), 12);
    assert_eq!(
        fixture.count("select count(*) from inbound_attempts").await,
        12
    );
}

async fn parse(fixture: &Fixture) {
    let app = &fixture.test.app;
    jobs(app).remove(0).run_once(app).await.unwrap();
}

async fn run(fixture: &Fixture, sql: &'static str) {
    sqlx::query(sql)
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
}

async fn state(fixture: &Fixture, id: Uuid) -> (String, i32, f64) {
    sqlx::query_as(
        "select status, attempts, extract(epoch from next_attempt_at - now())::float8
         from inbound_messages where id = $1",
    )
    .bind(id)
    .fetch_one(&fixture.test.app.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn storage_failures_are_retried_for_days_before_giving_up() {
    let fixture = Fixture::new().await;
    let id = store_like_typescript(&fixture, false).await;
    let mut waited = 0.0;
    for attempt in 1..=127 {
        parse(&fixture).await;
        let (status, attempts, pause) = state(&fixture, id).await;
        assert_eq!((status.as_str(), attempts), ("pending", attempt));
        assert!((5.0..=3600.0).contains(&pause), "{pause}");
        waited += pause;
        run(
            &fixture,
            "update inbound_messages set next_attempt_at = now()",
        )
        .await;
    }
    assert!(waited > 4.9 * 86_400.0, "{waited}");
    assert!(fixture.events("email.receiving_failed").await.is_empty());
    for _ in 0..2 {
        parse(&fixture).await;
        let (status, attempts, _) = state(&fixture, id).await;
        assert_eq!((status.as_str(), attempts), ("failed", 128));
    }
    let events = fixture.events("email.receiving_failed").await;
    let [event] = &events[..] else {
        panic!("expected one event");
    };
    assert_eq!(event["email_id"], json!(id));
    assert_eq!(event["to"], json!(["support@example.com"]));
    assert_eq!(event["reason"], "Inbound parsing or storage failed");
    assert!(fixture.events("email.received").await.is_empty());
}

#[tokio::test]
async fn mail_that_keeps_stopping_the_server_is_given_up_early() {
    let fixture = Fixture::new().await;
    let id = store_like_typescript(&fixture, true).await;
    run(&fixture, "update inbound_messages set attempts = 5").await;
    parse(&fixture).await;
    assert_eq!(state(&fixture, id).await.0, "failed");
    assert_eq!(fixture.events("email.receiving_failed").await.len(), 1);

    run(
        &fixture,
        "update inbound_messages set status = 'pending', next_attempt_at = now()",
    )
    .await;
    parse(&fixture).await;
    assert_eq!(state(&fixture, id).await.0, "parsed");
}

#[tokio::test]
async fn mail_that_could_not_be_parsed_waits_before_the_next_try() {
    let fixture = Fixture::new().await;
    let due = "select count(*) from inbound_messages where status = 'pending' and next_attempt_at <= now()";
    let soon = "select count(*) from inbound_messages
        where status = 'pending' and next_attempt_at <= now() + interval '1 hour'";
    fixture
        .smtp("ada@example.org", "support@example.com", HELLO)
        .await
        .unwrap();
    assert_eq!(fixture.count(due).await, 1);
    run(&fixture, "update inbound_messages set raw_key = 'missing'").await;
    parse(&fixture).await;
    assert_eq!(fixture.count(due).await, 0);
    assert_eq!(fixture.count(soon).await, 1);
}

#[tokio::test]
async fn mail_to_a_domain_that_lost_its_records_can_be_sent_again() {
    let fixture = Fixture::new().await;
    let to = "support@example.com";
    let code = async || match fixture.smtp("ada@example.org", to, HELLO).await {
        Ok(_) => 250,
        Err(reply) => reply.code,
    };
    for (sql, expected) in [
        (
            "update domains set status = 'failed', verification_attempts = 1, verified_at = null",
            451,
        ),
        ("update domains set verification_attempts = 17", 550),
        (
            "update domains set status = 'pending', verification_attempts = 0",
            451,
        ),
        ("update domains set receiving = false", 550),
        (
            "update domains set receiving = true, deleted_at = now()",
            550,
        ),
        (
            "update domains set status = 'verified', deleted_at = null",
            250,
        ),
    ] {
        run(&fixture, sql).await;
        assert_eq!(code().await, expected, "{sql}");
    }
    let unknown = fixture
        .smtp("ada@example.org", "support@unknown.com", HELLO)
        .await;
    assert_eq!(unknown.unwrap_err().code, 550);
}

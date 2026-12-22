use crate::support::{emitted, emitted_kinds, message, recipient, send, status, suppression};
use chrono::{DateTime, Duration, Utc};
use flare_core::{Tenant, testing::TestApp};
use flare_delivery::events::{DeliveryEvent, EventKind, record};
use serde_json::{Value, json};
use uuid::Uuid;

async fn started(test: &TestApp, to: &[&str]) -> Uuid {
    let id = send(test, to).await;
    sqlx::query("update messages set delivery_started_at = now(), sandbox = false where id = $1")
        .bind(id)
        .execute(&test.app.db)
        .await
        .unwrap();
    id
}

fn event(test: &TestApp, id: Uuid, kind: EventKind, source_id: &str, data: Value) -> DeliveryEvent {
    DeliveryEvent {
        tenant: test.tenant(),
        message_id: id,
        recipient: None,
        kind,
        source: "ses:main".into(),
        source_id: source_id.into(),
        occurred_at: Utc::now(),
        data,
    }
}

fn bounce(kind: &str) -> Value {
    json!({"bounce": {"type": kind, "subType": "General", "message": "no such user", "diagnosticCode": ["smtp; 550"]}})
}

async fn hit(test: &TestApp, id: Uuid, kind: EventKind, source_id: &str, data: Value) -> bool {
    record(&test.app, event(test, id, kind, source_id, data))
        .await
        .unwrap()
}

#[tokio::test]
async fn events_fill_columns_once_and_never_move_backwards() {
    let test = TestApp::new().await;
    let id = started(&test, &["a@example.org"]).await;
    assert!(hit(&test, id, EventKind::Delivered, "1", json!({})).await);
    assert!(!hit(&test, id, EventKind::Delivered, "1", json!({})).await);
    assert_eq!(status(&test.app, id).await, "delivered");
    assert!(hit(&test, id, EventKind::Sent, "2", json!({})).await);
    assert!(hit(&test, id, EventKind::DeliveryDelayed, "3", json!({})).await);
    let click = json!({"click": {"link": "https://example.com"}});
    assert!(hit(&test, id, EventKind::Clicked, "4", click).await);
    assert!(hit(&test, id, EventKind::Opened, "5", json!({})).await);
    assert!(
        hit(
            &test,
            id,
            EventKind::Opened,
            "6",
            json!({"automated": true})
        )
        .await
    );
    let row = recipient(&test.app, id, "a@example.org").await;
    assert_eq!(row["status"], "delivered");
    assert_eq!(
        (row["open_count"].as_i64(), row["click_count"].as_i64()),
        (Some(1), Some(1))
    );
    for column in ["sent_at", "delivered_at", "opened_at", "clicked_at"] {
        assert!(row[column].is_string(), "{column}");
    }
    let message = message(&test.app, id).await;
    assert_eq!(message["status"], "delivered");
    assert_eq!(message["last_event"], "clicked");
    assert!(message["sent_at"].is_string());
    let events = emitted(&test.app, id).await;
    assert_eq!(events.len(), 7);
    assert_eq!(events[1].0, "email.delivered");
    assert_eq!(events[1].1["recipient"], "a@example.org");
    assert_eq!(events[6].1["automated"], true);
}

#[tokio::test]
async fn concurrent_copies_of_one_event_count_once() {
    let test = TestApp::new().await;
    let id = started(&test, &["a@example.org"]).await;
    let copies = (0..8).map(|_| hit(&test, id, EventKind::Opened, "same", json!({})));
    let recorded = futures::future::join_all(copies).await;
    assert_eq!(recorded.into_iter().filter(|new| *new).count(), 1);
    let row = recipient(&test.app, id, "a@example.org").await;
    assert_eq!(row["open_count"], 1);
}

#[tokio::test]
async fn hard_bounces_and_complaints_suppress_for_the_whole_organization() {
    let test = TestApp::new().await;
    sqlx::query("update sending_policies set complaint_threshold = 100")
        .execute(&test.app.db)
        .await
        .unwrap();
    let id = started(&test, &["a@example.org"]).await;
    assert!(hit(&test, id, EventKind::Bounced, "1", bounce("Permanent")).await);
    assert_eq!(status(&test.app, id).await, "bounced");
    let reason = suppression(&test.app, test.tenant(), "a@example.org").await;
    assert_eq!(reason.as_deref(), Some("hard_bounce"));
    assert!(!hit(&test, id, EventKind::Bounced, "2", bounce("Permanent")).await);
    assert!(hit(&test, id, EventKind::Complained, "3", json!({})).await);
    let reason = suppression(&test.app, test.tenant(), "a@example.org").await;
    assert_eq!(reason.as_deref(), Some("complaint"));
    let kinds: Vec<String> = sqlx::query_scalar(
        "select type from event_outbox where type like 'suppression.%' order by created_at",
    )
    .fetch_all(&test.app.db)
    .await
    .unwrap();
    assert_eq!(kinds, ["suppression.added", "suppression.updated"]);
    let blocked = send(&test, &["a@example.org"]).await;
    assert_eq!(status(&test.app, blocked).await, "suppressed");
}

#[tokio::test]
async fn three_soft_bounces_in_a_week_suppress() {
    let test = TestApp::new().await;
    for attempt in 0..3 {
        assert_eq!(
            suppression(&test.app, test.tenant(), "a@example.org").await,
            None
        );
        let id = started(&test, &["a@example.org"]).await;
        for copy in 0..2 {
            let source = format!("{attempt}/{copy}");
            hit(&test, id, EventKind::Bounced, &source, bounce("Transient")).await;
        }
    }
    let reason = suppression(&test.app, test.tenant(), "a@example.org").await;
    assert_eq!(reason.as_deref(), Some("soft_bounce"));
}

#[tokio::test]
async fn test_addresses_are_never_suppressed() {
    let test = TestApp::new().await;
    let id = started(&test, &["bounced@resend.dev"]).await;
    assert!(hit(&test, id, EventKind::Bounced, "1", bounce("Permanent")).await);
    assert_eq!(
        suppression(&test.app, test.tenant(), "bounced@resend.dev").await,
        None
    );
}

#[tokio::test]
async fn a_message_with_several_recipients_shows_its_worst_outcome() {
    let test = TestApp::new().await;
    let id = started(&test, &["a@example.org", "b@example.org"]).await;
    let to = |address: &str, kind, source: &str, data| DeliveryEvent {
        recipient: Some(address.into()),
        ..event(&test, id, kind, source, data)
    };
    record(
        &test.app,
        to("a@example.org", EventKind::Delivered, "1", json!({})),
    )
    .await
    .unwrap();
    assert_eq!(status(&test.app, id).await, "sent");
    record(
        &test.app,
        to(
            "b@example.org",
            EventKind::Bounced,
            "2",
            bounce("Permanent"),
        ),
    )
    .await
    .unwrap();
    assert_eq!(status(&test.app, id).await, "bounced");
    record(
        &test.app,
        event(&test, id, EventKind::Opened, "3", json!({})),
    )
    .await
    .unwrap();
    let row = recipient(&test.app, id, "a@example.org").await;
    assert_eq!(row["status"], "delivered");
    assert_eq!(row["open_count"], 0);
    let stranger = to("c@example.org", EventKind::Delivered, "4", json!({}));
    assert_eq!(record(&test.app, stranger).await.unwrap_err().status, 422);
}

#[tokio::test]
async fn events_cannot_cross_tenants() {
    let test = TestApp::new().await;
    let id = started(&test, &["a@example.org"]).await;
    let foreign = DeliveryEvent {
        tenant: Tenant {
            environment_id: test.production,
            ..test.tenant()
        },
        ..event(&test, id, EventKind::Delivered, "1", json!({}))
    };
    assert_eq!(record(&test.app, foreign).await.unwrap_err().status, 404);
    assert_eq!(emitted_kinds(&test.app, id).await, ["email.queued"]);
}

async fn policy_state(test: &TestApp) -> (String, Option<String>) {
    sqlx::query_as("select state, suspension_reason from sending_policies where org_id = $1")
        .bind(test.org_id)
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

async fn consume(test: &TestApp, id: Uuid, address: &str, at: DateTime<Utc>) {
    sqlx::query("insert into sending_quota(org_id, environment_id, message_id, recipient, state, consumed_at) values ($1, $2, $3, $4, 'consumed', $5)")
        .bind(test.org_id)
        .bind(test.development)
        .bind(id)
        .bind(address)
        .bind(at)
        .execute(&test.app.db)
        .await
        .unwrap();
}

#[tokio::test]
async fn complaints_suspend_sending_until_an_operator_reviews_them() {
    let test = TestApp::new().await;
    let id = started(&test, &["a@example.org"]).await;
    hit(&test, id, EventKind::Complained, "1", json!({})).await;
    assert_eq!(
        policy_state(&test).await,
        ("suspended".into(), Some("complaint_threshold".into()))
    );
    let audits: i64 = sqlx::query_scalar(
        "select count(*) from audit_logs where action = 'operator.sending_policy.auto_suspended'",
    )
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert_eq!(audits, 1);
    sqlx::query(
        "update sending_policies set state = 'approved', feedback_reviewed_at = clock_timestamp()",
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    hit(&test, id, EventKind::Complained, "2", json!({})).await;
    assert_eq!(policy_state(&test).await.0, "approved");
}

#[tokio::test]
async fn the_hard_bounce_rate_suspends_only_past_its_minimum_volume() {
    let test = TestApp::new().await;
    sqlx::query("update sending_policies set hard_bounce_min = 4, hard_bounce_rate = 0.5")
        .execute(&test.app.db)
        .await
        .unwrap();
    let now = Utc::now();
    for (index, address) in ["a@x.org", "b@x.org", "c@x.org", "d@x.org"]
        .iter()
        .enumerate()
    {
        let id = started(&test, &[address]).await;
        consume(&test, id, address, now - Duration::minutes(5)).await;
        if index % 2 == 1 {
            assert_eq!(policy_state(&test).await.0, "approved");
            hit(
                &test,
                id,
                EventKind::Bounced,
                &index.to_string(),
                bounce("Permanent"),
            )
            .await;
        }
    }
    assert_eq!(
        policy_state(&test).await,
        ("suspended".into(), Some("hard_bounce_threshold".into()))
    );
}

#[tokio::test]
async fn one_organization_that_cannot_be_checked_does_not_hide_the_others() {
    let test = TestApp::new().await;
    for number in 1..=3 {
        let slug = format!("customer-{number}");
        sqlx::query(
            "with customer as (insert into organizations(name, slug) values ('Customer', $1) returning id),
             place as (insert into environments(org_id, name) select id, 'Production' from customer returning id, org_id),
             source as (insert into domains(org_id, environment_id, name, status, dkim_selector, dkim_public, dkim_private_cipher)
                select org_id, id, $1 || '.example', 'verified', 'x', 'x', 'x' from place returning id, org_id, environment_id),
             email as (insert into messages(id, org_id, environment_id, domain_id, request, envelope_from, status)
                select gen_random_uuid(), org_id, environment_id, id, '{}', 'hi@example.com', 'complained' from source
                returning id, org_id, environment_id)
             insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient)
                select org_id, environment_id, id, 'postal', $1, 'complained', 'ada@example.org' from email",
        )
        .bind(slug)
        .execute(&test.app.db)
        .await
        .unwrap();
    }
    sqlx::raw_sql(
        "update sending_policies set state = 'approved', complaint_threshold = 1;
         create function refuse() returns trigger language plpgsql as $$ begin
            if (select slug from organizations where id = new.org_id) = 'customer-1' then raise 'broken'; end if;
            return new; end $$;
         create trigger refuse before update on sending_policies for each row execute function refuse();",
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    let jobs = flare_delivery::jobs(&test.app);
    let sweep = jobs.iter().find(|job| job.name == "mail-feedback").unwrap();
    sweep.run_once(&test.app).await.unwrap();
    let states: Vec<(String, String)> = sqlx::query_as(
        "select o.slug, p.state from sending_policies p join organizations o on o.id = p.org_id
         where o.slug like 'customer-%' order by o.slug",
    )
    .fetch_all(&test.app.db)
    .await
    .unwrap();
    let states: Vec<&str> = states.iter().map(|(_, state)| state.as_str()).collect();
    assert_eq!(states, ["approved", "suspended", "suspended"]);
}

#[tokio::test]
async fn sandbox_unknown_and_late_feedback_never_suspends() {
    let test = TestApp::new().await;
    sqlx::query("update sending_policies set hard_bounce_min = 1, hard_bounce_rate = 0.05, complaint_threshold = 1")
        .execute(&test.app.db)
        .await
        .unwrap();
    let captured = send(&test, &["a@x.org"]).await;
    hit(&test, captured, EventKind::Complained, "1", json!({})).await;
    let unclear = started(&test, &["b@x.org"]).await;
    consume(&test, unclear, "b@x.org", Utc::now()).await;
    let unknown = bounce("Undetermined");
    hit(&test, unclear, EventKind::Bounced, "2", unknown).await;
    let late = started(&test, &["c@x.org"]).await;
    consume(&test, late, "c@x.org", Utc::now() - Duration::hours(25)).await;
    hit(&test, late, EventKind::Bounced, "3", bounce("Permanent")).await;
    assert_eq!(policy_state(&test).await, ("approved".into(), None));
    let recent = started(&test, &["d@x.org"]).await;
    consume(&test, recent, "d@x.org", Utc::now()).await;
    hit(&test, recent, EventKind::Bounced, "4", bounce("Permanent")).await;
    assert_eq!(policy_state(&test).await.0, "suspended");
}

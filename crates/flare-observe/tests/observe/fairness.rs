use crate::support::{Bench, Receiver};
use flare_core::jobs;
use serde_json::{Value, json};
use std::{future::Future, sync::atomic::Ordering, time::Duration};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

async fn while_running<T>(bench: &Bench, check: impl Future<Output = T>) -> T {
    let (app, stop) = (bench.test.app.clone(), CancellationToken::new());
    let work = tokio::spawn(jobs::run(
        app.clone(),
        flare_observe::jobs(&app),
        stop.clone(),
    ));
    let result = check.await;
    stop.cancel();
    work.await.unwrap();
    result
}

async fn until(ready: impl Fn() -> bool) {
    while !ready() {
        sleep(Duration::from_millis(5)).await;
    }
}

#[tokio::test]
async fn a_bulk_import_does_not_hold_back_another_customer() {
    let bench = Bench::new(&[]).await;
    let importer = bench.customer().await;
    bench
        .endpoints(importer, "https://importer.example.com/hook", 5)
        .await;
    bench
        .endpoints(bench.test.tenant(), "https://quiet.example.com/hook", 1)
        .await;
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data, created_at, actor)
         select $1, $2, 'contact.created', jsonb_build_object('number', n), now() + n * interval '1 microsecond', 'system'
         from generate_series(1, 5000) n",
    )
    .bind(importer.org_id)
    .bind(importer.environment_id)
    .execute(&bench.test.app.db)
    .await
    .unwrap();
    let event = bench.emit("contact.created", json!({})).await;

    assert_eq!(bench.job("webhook-dispatch").await, 101);
    let queued: i64 =
        sqlx::query_scalar("select count(*) from webhook_deliveries where event_id = $1")
            .bind(event)
            .fetch_one(&bench.test.app.db)
            .await
            .unwrap();
    assert_eq!(queued, 1);
    let (rows, own): (i64, i64) = sqlx::query_as(
        "select count(*), count(*) filter (where d.payload::jsonb->'data' = o.data and d.payload::jsonb->>'id' = o.id::text)
         from webhook_deliveries d join event_outbox o on o.id = d.event_id where d.org_id = $1",
    )
    .bind(importer.org_id)
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap();
    assert_eq!((rows, own), (500, 500));
}

#[tokio::test]
async fn hanging_endpoints_do_not_hold_back_another_customer() {
    let (hanging, healthy) = (Receiver::start().await, Receiver::start().await);
    let bench = Bench::with(&[&hanging, &healthy]).await;
    hanging.delay(Duration::from_secs(4));
    let customer = bench.customer().await;
    bench.endpoints(customer, &hanging.url, 60).await;
    bench.webhook(&healthy.url, &["contact.created"]).await;
    bench.emit_as(customer, "contact.created", json!({})).await;
    while_running(&bench, async {
        until(|| hanging.inner.most_active.load(Ordering::SeqCst) >= 8).await;
        sleep(Duration::from_millis(500)).await;
        bench.emit("contact.created", json!({})).await;
        timeout(Duration::from_secs(2), until(|| healthy.hooks().len() == 1))
            .await
            .unwrap();
    })
    .await;
    assert_eq!(hanging.inner.most_active.load(Ordering::SeqCst), 8);
}

#[tokio::test]
async fn slow_endpoints_of_many_customers_leave_room_for_others() {
    let (hanging, healthy) = (Receiver::start().await, Receiver::start().await);
    let bench = Bench::with(&[&hanging, &healthy]).await;
    hanging.delay(Duration::from_secs(4));
    for _ in 0..5 {
        let customer = bench.customer().await;
        bench.endpoints(customer, &hanging.url, 20).await;
        bench.emit_as(customer, "contact.created", json!({})).await;
    }
    bench.sql("update webhook_endpoints set slow = true").await;
    bench.webhook(&healthy.url, &["contact.created"]).await;
    while_running(&bench, async {
        until(|| hanging.inner.most_active.load(Ordering::SeqCst) >= 8).await;
        sleep(Duration::from_millis(500)).await;
        bench.emit("contact.created", json!({})).await;
        timeout(Duration::from_secs(2), until(|| healthy.hooks().len() == 1))
            .await
            .unwrap();
    })
    .await;
    assert_eq!(hanging.inner.most_active.load(Ordering::SeqCst), 8);
}

#[tokio::test]
async fn an_endpoint_is_slow_while_its_answers_take_long() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    bench.webhook(&receiver.url, &["contact.created"]).await;
    let slow = "select count(*) from webhook_endpoints where slow";
    receiver.delay(Duration::from_millis(3_200));
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    assert_eq!(bench.count(slow).await, 1);
    receiver.delay(Duration::ZERO);
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    assert_eq!(bench.count(slow).await, 0);
}

#[tokio::test]
async fn one_hanging_endpoint_does_not_use_up_its_owners_share() {
    let (hanging, healthy) = (Receiver::start().await, Receiver::start().await);
    let bench = Bench::with(&[&hanging, &healthy]).await;
    hanging.delay(Duration::from_secs(4));
    bench.webhook(&hanging.url, &["contact.created"]).await;
    bench.webhook(&healthy.url, &["domain.created"]).await;
    while_running(&bench, async {
        for _ in 0..12 {
            bench.emit("contact.created", json!({})).await;
            bench.test.app.events_ready.notify_waiters();
            sleep(Duration::from_millis(60)).await;
        }
        bench.emit("domain.created", json!({})).await;
        timeout(Duration::from_secs(2), until(|| healthy.hooks().len() == 1))
            .await
            .unwrap();
    })
    .await;
}

#[tokio::test]
async fn one_failing_event_does_not_disable_a_working_endpoint() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, _) = bench.webhook(&receiver.url, &["contact.*"]).await;
    let (webhook, health) = (format!("/webhooks/{id}"), format!("/webhooks/{id}/health"));
    let failed = async |kind: &str| {
        let event = bench.emit(kind, json!({})).await;
        receiver.answer(500);
        bench.exhaust().await;
        receiver.answer(200);
        let event = bench.get(&format!("{webhook}/events/{event}")).await;
        assert_eq!(event["status"], "failed");
    };

    failed("contact.created").await;
    assert_eq!(bench.get(&webhook).await["status"], "enabled");
    assert!(bench.get(&health).await["failing_since"].is_string());

    bench
        .sql("update webhook_endpoints set failing_since = now() - interval '6 days'")
        .await;
    receiver.take();
    bench.emit("contact.updated", json!({})).await;
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 1);
    assert_eq!(bench.get(&health).await["failing_since"], Value::Null);

    failed("contact.deleted").await;
    assert_eq!(bench.get(&webhook).await["status"], "enabled");
    let alerts = "select count(*) from operation_alerts";
    assert_eq!(bench.count(alerts).await, 0);
}

#[tokio::test]
async fn broadcast_and_automation_events_reach_webhooks_that_ask_for_them() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let body = json!({"endpoint": receiver.url,
        "events": ["broadcast.winner_chosen", "broadcast.*", "automation.failed"]});
    let created = bench.ok("POST", "/webhooks", body).await;
    assert_eq!(created.get("warnings"), None, "{created}");
    let test = format!("/webhooks/{}/test", created["id"].as_str().unwrap());
    let sample = json!({"type": "broadcast.winner_chosen"});
    bench.ok("POST", &test, sample).await;
    let sample = receiver.take().remove(0).json()["data"].clone();

    let data = json!({"id": uuid::Uuid::new_v4(), "name": "July", "winner": "B", "sent": "B"});
    bench.emit("broadcast.winner_chosen", data.clone()).await;
    bench.emit("automation.completed", json!({})).await;
    bench.deliver().await;
    let hooks = receiver.take();
    assert_eq!(hooks.len(), 1);
    assert_eq!(hooks[0].json()["data"], data);
    let fields = |value: &Value| {
        value
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>()
    };
    assert_eq!(fields(&sample), fields(&data));
}

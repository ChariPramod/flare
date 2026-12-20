use crate::support::{Bench, Receiver};
use axum::Router;
use flare_delivery::events::EventKind;
use serde_json::{Value, json};

#[tokio::test]
async fn alerts_open_once_and_resolve_after_recovery() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    bench.webhook(&receiver.url, &["alert.*"]).await;
    let rule = bench
        .ok(
            "POST",
            "/alerts/rules",
            json!({"metric": "bounce_rate", "threshold": 10, "minimum_sent": 2,
            "name": "Bounces", "emails": ["ops@acme.org"]}),
        )
        .await;
    let path = format!("/alerts/rules/{}", rule["id"].as_str().unwrap());
    let email = bench
        .send(json!({"to": ["ada@gmail.com", "bob@acme.org"]}))
        .await;
    bench.sql("update messages set sandbox = false").await;
    bench
        .happened(email, EventKind::Sent, "ada@gmail.com", json!({}))
        .await;
    let bounce = json!({"bounce": {"type": "Permanent", "message": "550 5.1.1 unknown"}});
    let again = async || {
        bench
            .sql("update alert_rules set evaluated_at = null")
            .await;
        bench.job("alert-rules").await;
    };
    bench
        .happened(email, EventKind::Bounced, "ada@gmail.com", bounce)
        .await;
    again().await;
    assert_eq!(bench.get("/alerts").await["data"], json!([]));
    bench
        .happened(email, EventKind::Sent, "bob@acme.org", json!({}))
        .await;
    again().await;
    again().await;
    let alerts = bench.get("/alerts?status=open").await;
    assert_eq!(alerts["data"].as_array().unwrap().len(), 1);
    assert_eq!(
        alerts["data"][0]["message"],
        "Bounce rate is 50%, at or above the limit of 10%."
    );
    assert_eq!(bench.get(&path).await["last_value"], 50.0);

    bench.deliver().await;
    bench.job("alert-emails").await;
    bench.job("alert-emails").await;
    let mailed = "select count(*) from messages where subject = 'Alert: Bounces'";
    assert_eq!(bench.count(mailed).await, 1);

    bench.ok("PATCH", &path, json!({"threshold": 60})).await;
    again().await;
    assert_eq!(
        bench.get("/alerts?status=open").await["data"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    bench
        .sql("update alert_rules set recovering_since = now() - interval '11 minutes'")
        .await;
    again().await;
    assert_eq!(bench.get("/alerts?status=open").await["data"], json!([]));
    assert_eq!(
        bench.get("/alerts?status=resolved").await["data"][0]["kind"],
        "bounce_rate"
    );
    bench.job("alert-emails").await;
    let mailed = "select count(*) from messages where subject = 'Resolved: Bounces'";
    assert_eq!(bench.count(mailed).await, 1);
    bench.deliver().await;
    let kinds: Vec<Value> = receiver
        .take()
        .iter()
        .map(|hook| hook.json()["type"].clone())
        .collect();
    assert_eq!(kinds, ["alert.triggered", "alert.resolved"]);

    for metric in [
        "complaint_rate",
        "delivery_latency",
        "queue_depth",
        "webhook_failures",
        "quota_usage",
    ] {
        bench
            .ok(
                "POST",
                "/alerts/rules",
                json!({"metric": metric, "threshold": 0}),
            )
            .await;
    }
    again().await;
    let silent = "select count(*) from alert_rules where evaluated_at is null";
    assert_eq!(bench.count(silent).await, 0);
    let measured = "select count(*) from alert_rules where last_value is not null";
    assert!(bench.count(measured).await >= 4);

    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    for method in ["GET", "PATCH", "DELETE"] {
        bench
            .test
            .call_with(&bench.api, method, &path, Some(json!({})), &headers)
            .await
            .expect(404);
    }
    for path in ["/alerts", "/alerts/rules"] {
        let seen = bench
            .test
            .call_with(&bench.api, "GET", path, None, &headers)
            .await
            .expect(200);
        assert_eq!(seen["data"], json!([]));
    }
    bench.ok("DELETE", &path, json!({})).await;
    bench.fails("GET", &path, Value::Null, 404).await;
    for body in [
        json!({"metric": "nope"}),
        json!({"metric": "bounce_rate", "window_minutes": 1}),
        json!({"metric": "bounce_rate", "emails": ["nobody"]}),
    ] {
        bench.fails("POST", "/alerts/rules", body, 422).await;
    }
}

#[tokio::test]
async fn deliverability_says_what_to_do_next() {
    let bench = Bench::new(&[]).await;
    let pending = bench
        .test
        .create_domain(bench.test.tenant(), "new.com")
        .await;
    sqlx::query("update domains set status = 'pending' where id = $1")
        .bind(pending)
        .execute(&bench.test.app.db)
        .await
        .unwrap();
    bench.test.create_domain(bench.other(), "other.com").await;
    bench.send(json!({})).await;
    bench
        .sql(
            "update messages set sandbox = false;
             insert into message_recipients(org_id, environment_id, message_id, address, kind)
                select org_id, environment_id, id, n || '@gmail.com', 'to' from messages, generate_series(1, 1000) n;
             update message_recipients set sent_at = now(), delivered_at = now();
             update message_recipients set complained_at = now() where address in ('1@gmail.com', '2@gmail.com');",
        )
        .await;
    let health = bench.get("/health/deliverability").await;
    assert_eq!(health["status"], "act");
    let domains = health["domains"].as_array().unwrap();
    assert_eq!(domains.len(), 2);
    assert_eq!(domains[0]["domain_name"], "example.com");
    assert_eq!(domains[0]["status"], "watch");
    assert_eq!(domains[0]["complaint_rate"], 0.2);
    assert_eq!(domains[0]["providers"][0]["provider"], "gmail.com");
    assert!(
        domains[0]["next_steps"][0]
            .as_str()
            .unwrap()
            .contains("90 days")
    );
    assert_eq!(domains[1]["status"], "act");
    assert!(
        domains[1]["summary"]
            .as_str()
            .unwrap()
            .contains("not verified")
    );
}

#[tokio::test]
async fn usage_matches_the_resend_shape() {
    let bench = Bench::new(&[]).await;
    bench.send(json!({})).await;
    bench
        .sql(
            "insert into sending_quota(org_id, environment_id, message_id, recipient, state, consumed_at)
             select org_id, environment_id, message_id, address, 'consumed', now() from message_recipients",
        )
        .await;
    let usage = bench.get("/usage").await;
    assert_eq!(usage["object"], "usage");
    let daily = &usage["emails"]["daily"];
    assert_eq!((&daily["sent"], &daily["used"]), (&json!(1), &json!(1)));
    assert_eq!(daily["limit"], 1_000_000);
    assert_eq!(usage["emails"]["monthly"]["sent"], 1);
    assert_eq!(usage["domains"], json!({"used": 1, "limit": null}));
    assert_eq!(
        usage["rate_limit"],
        json!({"limit": 10000, "duration": "1000ms"})
    );
}

#[tokio::test]
async fn prometheus_needs_its_token() {
    let public = |bench: &Bench| -> Router {
        flare_observe::public_router().with_state(bench.test.app.clone())
    };
    let bench = Bench::new(&[]).await;
    bench
        .test
        .call(&public(&bench), "GET", "/metrics", None)
        .await
        .expect(404);
    let token = "metrics-token-that-is-long-enough-000";
    let bench = Bench::new(&[("METRICS_TOKEN", token)]).await;
    let api = public(&bench);
    bench
        .test
        .call(&api, "GET", "/metrics", None)
        .await
        .expect(401);
    bench.send(json!({})).await;
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    bench.emit("contact.created", json!({})).await;
    let authorization = format!("Bearer {token}");
    let page = bench
        .test
        .call_with(
            &api,
            "GET",
            "/metrics",
            None,
            &[("authorization", &authorization)],
        )
        .await;
    assert_eq!(page.status, 200);
    let text = String::from_utf8(page.bytes.to_vec()).unwrap();
    for line in [
        "flare_messages{status=\"queued\"} 1",
        "flare_pending_operations{kind=\"webhook\"} 0",
        "flare_due_operations{kind=\"outbox\"} 1",
        "flare_due_operations{kind=\"email\"} 1",
        "# TYPE flare_http_seconds histogram",
        "flare_events_total{type=\"contact.created\"}",
        "flare_database_connections{state=\"idle\"}",
    ] {
        assert!(text.contains(line), "{line}\n{text}");
    }
}

#[tokio::test]
async fn old_records_are_removed_but_unfinished_work_stays() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    bench.webhook(&receiver.url, &["contact.*"]).await;
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    receiver.answer(500);
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    bench
        .sql(
            "update event_outbox set automation_dispatched_at = now(), created_at = now() - interval '31 days';
             insert into request_logs(id, method, path, status, latency_ms, created_at)
                select gen_random_uuid(), 'GET', '/', 200, 1, now() - n * interval '20 days' from generate_series(0, 2) n;
             insert into idempotency(org_id, environment_id, operation, key, body_hash, response, expires_at)
                select org_id, id, 'mail.send', 'old', 'x', '{}', now() - interval '1 second' from environments;",
        )
        .await;
    bench.emit("contact.created", json!({})).await;
    while bench.job("observe-retention").await > 0 {}
    for (query, left) in [
        ("select count(*) from request_logs", 2),
        ("select count(*) from idempotency", 0),
        ("select count(*) from event_outbox", 2),
        (
            "select count(*) from webhook_deliveries where status = 'pending'",
            1,
        ),
        ("select count(*) from webhook_deliveries", 1),
        ("select count(*) from webhook_attempts", 1),
    ] {
        assert_eq!(bench.count(query).await, left, "{query}");
    }
}

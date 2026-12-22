use crate::support::Bench;
use flare_delivery::events::EventKind;
use serde_json::{Value, json};

async fn bounced(bench: &Bench) {
    let email = bench
        .send(json!({"to": ["ada@gmail.com", "bob@acme.org"]}))
        .await;
    bench.sql("update messages set sandbox = false").await;
    for to in ["ada@gmail.com", "bob@acme.org"] {
        bench.happened(email, EventKind::Sent, to, json!({})).await;
    }
    let bounce = json!({"bounce": {"type": "Permanent", "message": "550 5.1.1 unknown"}});
    bench
        .happened(email, EventKind::Bounced, "bob@acme.org", bounce)
        .await;
    bench
        .sql("update delivery_events set created_at = now() - interval '3 days'")
        .await;
}

#[tokio::test]
async fn a_rule_can_be_tried_on_the_last_seven_days() {
    let bench = Bench::new(&[]).await;
    bounced(&bench).await;
    let rule = json!({"metric": "bounce_rate", "threshold": 10, "minimum_sent": 2});
    let found = bench.ok("POST", "/alerts/rules/test", rule.clone()).await;
    assert_eq!(found["object"], "alert_rule_test");
    assert_eq!(found["alert_count"], 1);
    assert_eq!(found["highest_value"], 50.0);
    let alert = &found["alerts"][0];
    assert_eq!(
        alert["message"],
        "Bounce rate is 50%, at or above the limit of 10%."
    );
    let time = |name: &str| {
        let text = alert[name].as_str().unwrap();
        text.parse::<chrono::DateTime<chrono::Utc>>().unwrap()
    };
    let open = time("resolved_at") - time("triggered_at");
    assert_eq!(open.num_minutes(), 70);
    let silent =
        "select (select count(*) from alert_rules) + (select count(*) from operation_alerts)
        + (select count(*) from event_outbox where type like 'alert.%')";
    assert_eq!(bench.count(silent).await, 0);

    for (field, value) in [("minimum_sent", 3), ("threshold", 60)] {
        let mut calm = rule.clone();
        calm[field] = value.into();
        let found = bench.ok("POST", "/alerts/rules/test", calm).await;
        assert_eq!(found["alerts"], json!([]), "{field}");
    }
    let saved = bench.ok("POST", "/alerts/rules", rule).await;
    let path = format!("/alerts/rules/{}/test", saved["id"].as_str().unwrap());
    assert_eq!(bench.ok("POST", &path, json!({})).await["alert_count"], 1);

    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    bench
        .test
        .call_with(&bench.api, "POST", &path, None, &headers)
        .await
        .expect(404);
}

#[tokio::test]
async fn every_metric_can_be_tried() {
    let bench = Bench::new(&[]).await;
    bounced(&bench).await;
    bench
        .sql("update messages set created_at = now() - interval '2 days', scheduled_at = now() - interval '2 days',
            delivery_started_at = now() - interval '1 day'")
        .await;
    bench
        .sql("update message_recipients set sent_at = now() - interval '1 day'")
        .await;
    bench
        .sql("insert into sending_quota(org_id, environment_id, message_id, recipient, state, consumed_at)
            select org_id, environment_id, message_id, address, 'consumed', now() - interval '2 days'
            from message_recipients")
        .await;
    bench
        .sql("update sending_policies set daily_limit = 10")
        .await;
    for (metric, threshold, highest) in [
        ("bounce_rate", 4.0, Value::Null),
        ("complaint_rate", 4.0, Value::Null),
        ("queue_depth", 1.0, json!(1.0)),
        ("webhook_failures", 1.0, json!(0.0)),
    ] {
        let body = json!({"metric": metric, "threshold": threshold});
        let found = bench.ok("POST", "/alerts/rules/test", body).await;
        assert_eq!(found["highest_value"], highest, "{metric}");
        let count = i64::from(metric == "queue_depth");
        assert_eq!(found["alert_count"], count, "{metric}");
    }
    let latency = bench
        .ok(
            "POST",
            "/alerts/rules/test",
            json!({"metric": "delivery_latency"}),
        )
        .await;
    let seconds = latency["highest_value"].as_f64().unwrap();
    assert!((seconds / 86400.0 - 1.0).abs() < 0.03, "{seconds}");
    let quota = bench
        .ok(
            "POST",
            "/alerts/rules/test",
            json!({"metric": "quota_usage", "threshold": 20}),
        )
        .await;
    assert_eq!(
        (&quota["alert_count"], &quota["highest_value"]),
        (&json!(1), &json!(20.0))
    );
    assert!(quota["note"].as_str().unwrap().contains("daily limit"));
    for body in [
        json!({"metric": "speed"}),
        json!({"metric": "bounce_rate", "window_minutes": 1}),
    ] {
        bench.fails("POST", "/alerts/rules/test", body, 422).await;
    }
}

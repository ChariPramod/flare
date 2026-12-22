use crate::support::Bench;
use flare_delivery::events::EventKind;
use serde_json::{Value, json};
use uuid::Uuid;

async fn mail(bench: &Bench) -> (Uuid, Uuid) {
    let tenant = bench.test.tenant();
    bench.test.create_domain(tenant, "second.com").await;
    let tags = json!([{"name": "category", "value": "receipt"}]);
    let first = bench
        .send(json!({"to": ["ada@gmail.com", "bob@acme.org"], "tags": tags}))
        .await;
    let second = bench
        .send(json!({"to": "cy@hotmail.fr", "from": "hi@second.com"}))
        .await;
    for (id, to) in [
        (first, "ada@gmail.com"),
        (first, "bob@acme.org"),
        (second, "cy@hotmail.fr"),
    ] {
        bench.happened(id, EventKind::Sent, to, json!({})).await;
    }
    let delayed = json!({"delay": {"message": "busy"}});
    bench
        .happened(first, EventKind::DeliveryDelayed, "ada@gmail.com", delayed)
        .await;
    for (id, to) in [(first, "ada@gmail.com"), (second, "cy@hotmail.fr")] {
        bench
            .happened(id, EventKind::Delivered, to, json!({}))
            .await;
    }
    for data in [json!({}), json!({}), json!({"automated": true})] {
        bench
            .happened(first, EventKind::Opened, "ada@gmail.com", data)
            .await;
    }
    let click = json!({"click": {"link": "https://example.com/a"}});
    bench
        .happened(first, EventKind::Clicked, "ada@gmail.com", click)
        .await;
    let bounce = json!({"bounce": {"type": "Permanent", "subType": "NoEmail",
        "message": "550 5.1.1 no such user"}});
    bench
        .happened(first, EventKind::Bounced, "bob@acme.org", bounce)
        .await;
    bench
        .happened(second, EventKind::Complained, "cy@hotmail.fr", json!({}))
        .await;
    bench.sql("update messages set sandbox = false").await;
    bench.send(json!({})).await;
    (first, second)
}

#[tokio::test]
async fn totals_and_rates_follow_the_resend_definitions() {
    let bench = Bench::new(&[]).await;
    let (first, _) = mail(&bench).await;
    let report = bench.get("/emails/metrics").await;
    assert_eq!(report["object"], "metrics");
    assert_eq!(report["dimensions"], json!([]));
    assert_eq!(report["granularity"], "daily");
    assert!(report.get("data").is_none());
    assert_eq!(
        report["totals"],
        json!({"received": 3, "sent": 3, "delivered": 2, "delivery_delayed": 1, "failed": 0,
            "suppressed": 0, "bounced": 1, "bounced_permanent": 1, "bounced_transient": 0,
            "bounced_undetermined": 0, "opened": 2, "unique_opened": 1, "clicked": 1,
            "unique_clicked": 1, "complained": 1, "unsubscribed": 0, "delivery_rate": 66.67,
            "open_rate": 50.0, "click_rate": 50.0, "bounce_rate": 33.33, "complaint_rate": 50.0,
            "unsubscribe_rate": 0.0})
    );
    let with_sandbox = bench
        .get("/emails/metrics?include_sandbox=true&metrics=received")
        .await;
    assert_eq!(with_sandbox["totals"], json!({"received": 4}));
    let one = bench
        .get(&format!("/emails/metrics?email_id={first}&metrics=sent,open_rate&dimensions=domain&dimensions=email"))
        .await;
    assert_eq!(
        one["data"],
        json!([{"domain_id": bench.test.domain_id, "domain_name": "example.com",
            "email_id": first, "sent": 2, "open_rate": 100.0}])
    );
    for query in [
        "dimensions=email,broadcast",
        "metrics=nope",
        "timezone=Mars/Base",
        "start_date=2026-02-01&end_date=2026-01-01",
        "start_date=2020-01-01&granularity=hourly&dimensions=period",
        "domain_id=12",
    ] {
        let path = format!("/emails/metrics?{query}");
        bench.fails("GET", &path, Value::Null, 422).await;
    }
}

#[tokio::test]
async fn series_use_the_callers_timezone_and_have_no_gaps() {
    let bench = Bench::new(&[]).await;
    let (first, second) = mail(&bench).await;
    for (id, at) in [
        (first, "2026-03-10T12:00:00Z"),
        (second, "2026-03-08T23:30:00Z"),
    ] {
        sqlx::query("update messages set created_at = $2::timestamptz where id = $1")
            .bind(id)
            .bind(at.parse::<chrono::DateTime<chrono::Utc>>().unwrap())
            .execute(&bench.test.app.db)
            .await
            .unwrap();
    }
    let range = "start_date=2026-03-08&end_date=2026-03-10&metrics=sent";
    let utc = bench.get(&format!("/metrics/timeseries?{range}")).await;
    assert_eq!(
        utc["data"],
        json!([{"period": "2026-03-08", "sent": 1}, {"period": "2026-03-09", "sent": 0},
            {"period": "2026-03-10", "sent": 2}])
    );
    let paris = bench
        .get(&format!(
            "/metrics/timeseries?{range}&timezone=Europe/Paris&by=domain"
        ))
        .await;
    assert_eq!(paris["data"][0]["period"], "2026-03-09");
    assert_eq!(paris["data"][0]["domain_name"], "second.com");
    let day = "start_date=2026-03-08&end_date=2026-03-08&metrics=sent&granularity=hour&timezone=America/New_York";
    let hours = bench.get(&format!("/metrics/timeseries?{day}")).await;
    let hours = hours["data"].as_array().unwrap();
    assert_eq!(hours.len(), 23);
    assert_eq!(hours[0]["period"], "2026-03-08T05:00:00.000Z");
    let busy: Vec<&Value> = hours.iter().filter(|hour| hour["sent"] == 1).collect();
    assert_eq!(
        busy,
        [&json!({"period": "2026-03-08T23:00:00.000Z", "sent": 1})]
    );
}

#[tokio::test]
async fn breakdowns_explain_where_problems_come_from() {
    let bench = Bench::new(&[]).await;
    let (first, _) = mail(&bench).await;
    let providers = bench
        .get("/metrics/breakdown?by=provider&metrics=sent,bounce_rate")
        .await;
    assert_eq!(
        providers["data"],
        json!([{"provider": "acme.org", "sent": 1, "bounce_rate": 100.0},
            {"provider": "gmail.com", "sent": 1, "bounce_rate": 0.0},
            {"provider": "outlook.com", "sent": 1, "bounce_rate": 0.0}])
    );
    let tags = bench.get("/metrics/breakdown?by=tag&metrics=sent").await;
    assert_eq!(
        tags["data"],
        json!([{"tag_name": "category", "tag_value": "receipt", "sent": 2}])
    );
    let tagged = bench
        .get("/emails/metrics?tag=category:receipt&metrics=sent")
        .await;
    assert_eq!(tagged["totals"]["sent"], 2);
    sqlx::query("update messages set submitting_key_id = (select id from api_keys where name = 'test' limit 1) where id = $1")
        .bind(first)
        .execute(&bench.test.app.db)
        .await
        .unwrap();
    let keys = bench
        .get("/metrics/breakdown?by=api_key&metrics=received")
        .await["data"]
        .clone();
    assert_eq!(keys.as_array().unwrap().len(), 1);
    assert_eq!(keys[0]["api_key_name"], "test");
    let key = keys[0]["api_key_id"].as_str().unwrap();
    let only = bench
        .get(&format!("/metrics?api_key_id={key}&metrics=received"))
        .await;
    assert_eq!(only["totals"]["received"], keys[0]["received"]);
    for by in ["template", "broadcast", "transport", "domain,provider"] {
        bench.get(&format!("/metrics/breakdown?by={by}")).await;
    }
    sqlx::query(
        "update message_recipients set sent_at = m.created_at + interval '2 seconds'
         from messages m where m.id = message_id and m.id = $1",
    )
    .bind(first)
    .execute(&bench.test.app.db)
    .await
    .unwrap();
    let latency = bench.get("/metrics/latency?domain_id=").await;
    assert_eq!(latency["totals"]["recipients"], 3);
    let gmail = latency["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["provider"] == "gmail.com");
    assert_eq!(gmail.unwrap()["p50_ms"], 2000);
    let bounces = bench.get("/metrics/bounces").await;
    assert_eq!(bounces["totals"]["bounced"], 1);
    let reason = &bounces["data"][0];
    assert_eq!(
        (&reason["type"], &reason["code"]),
        (&json!("Permanent"), &json!("5.1.1"))
    );
    assert_eq!(reason["providers"], json!(["acme.org"]));
    let links = bench.get("/metrics/links").await;
    assert_eq!(
        links["data"],
        json!([{"link": "https://example.com/a", "clicked": 1, "unique_clicked": 1}])
    );
}

#[tokio::test]
async fn metrics_never_include_another_tenant() {
    let bench = Bench::new(&[]).await;
    mail(&bench).await;
    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    let domain = bench.test.domain_id;
    for (path, pointer, empty) in [
        (
            "/emails/metrics?metrics=received",
            "/totals/received",
            json!(0),
        ),
        ("/metrics/breakdown?by=provider", "/data", json!([])),
        ("/metrics/latency", "/totals/recipients", json!(0)),
        ("/metrics/bounces", "/data", json!([])),
        ("/metrics/links", "/data", json!([])),
        ("/metrics", "/totals/received", json!(0)),
        ("/metrics/heatmap?metric=sent", "/total", json!(0)),
        ("/metrics/destinations", "/data", json!([])),
    ] {
        let joint = if path.contains('?') { '&' } else { '?' };
        for path in [path.to_owned(), format!("{path}{joint}domain_id={domain}")] {
            let body = bench
                .test
                .call_with(&bench.api, "GET", &path, None, &headers)
                .await
                .expect(200);
            assert_eq!(body.pointer(pointer), Some(&empty), "{path}");
        }
    }
}

#[tokio::test]
async fn the_overview_compares_with_the_period_before() {
    let bench = Bench::new(&[]).await;
    let (first, second) = mail(&bench).await;
    for (id, at) in [
        (first, "2026-03-10T12:00:00Z"),
        (second, "2026-03-08T23:30:00Z"),
    ] {
        sqlx::query("update messages set created_at = $2::timestamptz where id = $1")
            .bind(id)
            .bind(at.parse::<chrono::DateTime<chrono::Utc>>().unwrap())
            .execute(&bench.test.app.db)
            .await
            .unwrap();
    }
    let path =
        "/metrics?start_date=2026-03-09&end_date=2026-03-10&metrics=sent,bounced,bounce_rate";
    let report = bench.get(path).await;
    assert_eq!(report["object"], "metrics_overview");
    assert_eq!(
        report["totals"],
        json!({"sent": 2, "bounced": 1, "bounce_rate": 50.0})
    );
    assert_eq!(
        report["previous"],
        json!({"start_date": "2026-03-07T00:00:00.000Z", "end_date": "2026-03-09T00:00:00.000Z",
            "totals": {"sent": 1, "bounced": 0, "bounce_rate": 0.0}})
    );
    assert_eq!(
        report["change"],
        json!({"sent": 100.0, "bounced": null, "bounce_rate": 50.0})
    );
}

#[tokio::test]
async fn the_heatmap_uses_the_callers_timezone() {
    let bench = Bench::new(&[]).await;
    mail(&bench).await;
    bench
        .sql("update messages set created_at = '2026-03-08T10:00:00Z'")
        .await;
    bench
        .sql("update message_recipients set opened_at = '2026-03-08T23:30:00Z' where opened_at is not null")
        .await;
    let range = "start_date=2026-03-08&end_date=2026-03-08";
    let utc = bench.get(&format!("/metrics/heatmap?{range}")).await;
    assert_eq!(utc["metric"], "opened");
    assert_eq!(utc["data"].as_array().unwrap().len(), 168);
    assert_eq!(
        utc["busiest"],
        json!({"weekday": 7, "hour": 23, "count": 1})
    );
    let paris = bench
        .get(&format!("/metrics/heatmap?{range}&timezone=Europe/Paris"))
        .await;
    assert_eq!(paris["total"], 1);
    assert_eq!(
        paris["data"][0],
        json!({"weekday": 1, "hour": 0, "count": 1})
    );
    let none = bench
        .get("/metrics/heatmap?metric=clicked&start_date=2025-01-01&end_date=2025-01-02")
        .await;
    assert_eq!(
        (&none["busiest"], &none["total"]),
        (&Value::Null, &json!(0))
    );
    bench
        .fails("GET", "/metrics/heatmap?metric=read", Value::Null, 422)
        .await;
}

#[tokio::test]
async fn destinations_show_who_slows_email_down_and_why() {
    let bench = Bench::new(&[]).await;
    let email = bench
        .send(json!({"to": ["ada@gmail.com", "cy@gmail.com", "bob@acme.org"]}))
        .await;
    bench.sql("update messages set sandbox = false").await;
    let slow = json!({"delay": {"message": "421 4.7.28 Our system has detected an unusual rate"}});
    for (kind, to, data) in [
        (EventKind::DeliveryDelayed, "ada@gmail.com", slow.clone()),
        (EventKind::DeliveryDelayed, "ada@gmail.com", slow.clone()),
        (EventKind::DeliveryDelayed, "cy@gmail.com", slow),
        (EventKind::Sent, "cy@gmail.com", json!({})),
        (EventKind::Delivered, "cy@gmail.com", json!({})),
        (EventKind::Sent, "bob@acme.org", json!({})),
    ] {
        bench.happened(email, kind, to, data).await;
    }
    let found = bench.get("/metrics/destinations").await;
    assert_eq!(found["object"], "metrics_destinations");
    let gmail = &found["data"][0];
    assert_eq!(gmail["provider"], "gmail.com");
    for (field, value) in [
        ("recipients", 2),
        ("sent", 1),
        ("delivered", 1),
        ("deferred", 2),
        ("waiting", 1),
        ("bounced", 0),
    ] {
        assert_eq!(gmail[field], value, "{field}");
    }
    assert_eq!(gmail["deferral_rate"], 100.0);
    assert_eq!(gmail["usual_reason"]["code"], "4.7.28");
    assert_eq!(gmail["usual_reason"]["count"], 3);
    assert!(
        gmail["usual_reason"]["meaning"]
            .as_str()
            .unwrap()
            .contains("slows your email down")
    );
    assert_eq!(found["data"][1]["provider"], "acme.org");
    assert_eq!(found["data"][1]["usual_reason"], Value::Null);
    bench
        .sql("update delivery_events set created_at = now() - interval '25 hours'")
        .await;
    assert_eq!(bench.get("/metrics/destinations").await["data"], json!([]));
}

#[tokio::test]
async fn latency_has_a_series_and_domains_are_shown_next_to_providers() {
    let bench = Bench::new(&[]).await;
    mail(&bench).await;
    bench
        .sql("update messages set created_at = '2026-03-09T10:00:00Z', scheduled_at = '2026-03-09T10:00:00Z'")
        .await;
    bench
        .sql("update message_recipients set sent_at = '2026-03-09T10:00:03Z'")
        .await;
    let path = "/metrics/latency?start_date=2026-03-08&end_date=2026-03-09";
    assert!(bench.get(path).await.get("series").is_none());
    let latency = bench.get(&format!("{path}&granularity=daily")).await;
    assert_eq!(latency["granularity"], "daily");
    assert_eq!(
        latency["series"],
        json!([{"period": "2026-03-08", "recipients": 0, "p50_ms": null, "p95_ms": null},
            {"period": "2026-03-09", "recipients": 3, "p50_ms": 3000, "p95_ms": 3000}])
    );
    let hours = bench.get(&format!("{path}&granularity=hour")).await;
    assert_eq!(hours["series"].as_array().unwrap().len(), 48);
    let bad = format!("{path}&granularity=minute");
    bench.fails("GET", &bad, Value::Null, 422).await;
    let rows = bench
        .get("/metrics/breakdown?by=provider,recipient_domain&metrics=sent&start_date=2026-03-09&end_date=2026-03-09")
        .await;
    assert_eq!(
        rows["data"],
        json!([{"provider": "acme.org", "recipient_domain": "acme.org", "sent": 1},
            {"provider": "gmail.com", "recipient_domain": "gmail.com", "sent": 1},
            {"provider": "outlook.com", "recipient_domain": "hotmail.fr", "sent": 1}])
    );
}

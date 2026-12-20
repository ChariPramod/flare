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

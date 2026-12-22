use crate::support::{Fixture, id, letter};
use flare_core::Tenant;
use serde_json::json;

#[tokio::test]
async fn forwarding_keeps_the_email_and_stops_loops() {
    let fixture = Fixture::new().await;
    for body in [
        json!({"recipient": "support@example.com", "forward": {"from": "fwd@example.com", "to": "ops@example.com"}}),
        json!({"recipient": "support@example.com", "forward": {"from": "fwd@example.com", "to": []}}),
        json!({"recipient": "support", "forward": {"from": "fwd@example.com", "to": "ops@partner.org"}}),
        json!({"recipient": "support@example.com"}),
    ] {
        fixture
            .call("POST", "/emails/receiving/rules", Some(body))
            .await
            .expect(422);
    }
    for body in [
        json!({"recipient": "support@example.com", "forward": {"from": "fwd@gmail.com", "to": "ops@partner.org"}}),
        json!({"recipient": "support@other.com", "forward": {"from": "fwd@example.com", "to": "ops@partner.org"}}),
    ] {
        fixture
            .call("POST", "/emails/receiving/rules", Some(body))
            .await
            .expect(403);
    }
    let rule = json!({
        "recipient": "support@example.com",
        "forward": {"from": "Desk <fwd@example.com>", "to": ["ops@partner.org"]},
    });
    let rule = fixture
        .call("POST", "/emails/receiving/rules", Some(rule))
        .await
        .expect(201);
    let receive = async |message_id: &str, extra: &str| {
        let raw = letter(
            "Ada <ada@example.org>",
            "Refund",
            message_id,
            extra,
            "Hello",
        );
        fixture
            .receive("ada@example.org", "support+9@example.com", &raw)
            .await
    };
    receive("1@a", "").await;
    receive("2@a", "Auto-Submitted: auto-replied\n").await;
    receive("3@a", "X-Flare-Forwarded: yes\n").await;
    let forwards: Vec<(String, Option<String>, Option<uuid::Uuid>)> = sqlx::query_as(
        "select f.status, f.error, f.message_id from inbound_forwards f
         join inbound_messages m on m.id = f.inbound_id order by m.created_at",
    )
    .fetch_all(&fixture.test.app.db)
    .await
    .unwrap();
    let statuses: Vec<&str> = forwards
        .iter()
        .map(|(status, _, _)| status.as_str())
        .collect();
    assert_eq!(
        statuses,
        ["submitted", "skipped", "skipped"],
        "{forwards:?}"
    );
    let sent = forwards[0].2.unwrap().to_string();
    let request = fixture.sent(&sent).await;
    assert_eq!(request["to"], json!(["ops@partner.org"]));
    assert_eq!(request["reply_to"], json!(["ada@example.org"]));
    let raw_key: String = sqlx::query_scalar("select mime_key from messages")
        .fetch_one(&fixture.test.app.db)
        .await
        .unwrap();
    let raw = fixture
        .test
        .app
        .store
        .get(&raw_key, 1_000_000)
        .await
        .unwrap();
    let raw = String::from_utf8_lossy(&raw);
    assert!(raw.contains("X-Flare-Forwarded: "), "{raw}");
    assert!(raw.contains("Auto-Submitted: auto-generated"), "{raw}");
    fixture
        .smtp("fwd@example.com", "support@example.com", raw.as_bytes())
        .await
        .unwrap();
    fixture.run_jobs().await;
    assert_eq!(fixture.count("select count(*) from messages").await, 1);

    let path = format!("/emails/receiving/rules/{}", id(&rule));
    let disabled = fixture
        .call("PATCH", &path, Some(json!({"enabled": false})))
        .await
        .expect(200);
    assert_eq!(disabled["enabled"], false);
    receive("4@a", "").await;
    assert_eq!(
        fixture.count("select count(*) from inbound_forwards").await,
        4
    );
    fixture.call("DELETE", &path, None).await.expect(200);
    fixture.call("GET", &path, None).await.expect(404);
}

async fn waits(fixture: &Fixture, why: &str) {
    let (status, attempts, error): (String, i32, String) =
        sqlx::query_as("select status, attempts, error from inbound_forwards")
            .fetch_one(&fixture.test.app.db)
            .await
            .unwrap();
    assert_eq!((status.as_str(), attempts), ("pending", 0), "{error}");
    assert!(error.starts_with(why), "{error}");
}

async fn again(fixture: &Fixture, change: &'static str) {
    for change in [
        change,
        "update inbound_forwards set next_attempt_at = now()",
    ] {
        sqlx::raw_sql(change)
            .execute(&fixture.test.app.db)
            .await
            .unwrap();
    }
    fixture.run_jobs().await;
}

#[tokio::test]
async fn a_paused_account_keeps_forwards_waiting() {
    let fixture = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let production = Tenant {
        org_id: fixture.test.org_id,
        environment_id: fixture.test.production,
    };
    fixture.test.create_domain(production, "live.com").await;
    let (_, key) = fixture
        .test
        .create_key(production, "full_access", None)
        .await;
    let rule = json!({
        "recipient": "*@live.com",
        "forward": {"from": "fwd@live.com", "to": ["ops@partner.org"]},
    });
    fixture
        .call_as(&key, "POST", "/emails/receiving/rules", Some(rule))
        .await
        .expect(201);
    sqlx::query("update sending_policies set state = 'suspended'")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    let raw = letter("ada@example.org", "Refund", "1@a", "", "Hello");
    fixture
        .receive("ada@example.org", "any@live.com", &raw)
        .await;
    waits(&fixture, "Sending is paused for this organization.").await;

    again(
        &fixture,
        "update sending_policies set state = 'approved', default_traffic_class = null",
    )
    .await;
    waits(&fixture, "An approved traffic classification is required.").await;

    again(
        &fixture,
        "update sending_policies set default_traffic_class = 'transactional';
         update domains set status = 'failed' where name = 'live.com'",
    )
    .await;
    let (status, error): (String, String) =
        sqlx::query_as("select status, error from inbound_forwards")
            .fetch_one(&fixture.test.app.db)
            .await
            .unwrap();
    assert_eq!(status, "failed", "{error}");
    let sent: i64 = sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&fixture.test.app.db)
        .await
        .unwrap();
    assert_eq!(sent, 0);
}

#[tokio::test]
async fn rules_route_to_webhooks_and_inboxes() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("billing@example.com").await;
    let tenant = fixture.test.tenant();
    let mut webhooks = Vec::new();
    for events in [json!(["email.sent"]), json!(["*"])] {
        let webhook: uuid::Uuid = sqlx::query_scalar(
            "insert into webhook_endpoints(org_id, environment_id, name, url, secret_cipher, events)
             values ($1, $2, 'test', 'https://hooks.example.org', 'x', $3) returning id",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(events)
        .fetch_one(&fixture.test.app.db)
        .await
        .unwrap();
        webhooks.push(webhook);
    }
    for target in [
        json!({"webhook_id": webhooks[0]}),
        json!({"webhook_id": webhooks[1]}),
        json!({"inbox_id": inbox}),
    ] {
        let mut rule = target;
        rule["recipient"] = "invoice-*@example.com".into();
        fixture
            .call("POST", "/emails/receiving/rules", Some(rule))
            .await
            .expect(201);
    }
    let missing = json!({"recipient": "a@example.com", "webhook_id": uuid::Uuid::new_v4()});
    fixture
        .call("POST", "/emails/receiving/rules", Some(missing))
        .await
        .expect(404);
    let raw = letter("ada@example.org", "Invoice", "1@a", "", "Hello");
    fixture
        .receive("ada@example.org", "invoice-12@example.com", &raw)
        .await;
    let raw = letter("ada@example.org", "Other", "2@a", "", "Hello");
    fixture
        .receive("ada@example.org", "other@example.com", &raw)
        .await;
    let targets: Vec<Option<uuid::Uuid>> = sqlx::query_scalar(
        "select target_endpoint_id from event_outbox where type = 'email.received' order by created_at, target_endpoint_id nulls first",
    )
    .fetch_all(&fixture.test.app.db)
    .await
    .unwrap();
    assert_eq!(targets, [None, Some(webhooks[0]), None]);
    let threads = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    assert_eq!(threads["data"].as_array().unwrap().len(), 1);
    let rules = fixture.get("/emails/receiving/rules").await;
    assert_eq!(rules["data"].as_array().unwrap().len(), 3);
}

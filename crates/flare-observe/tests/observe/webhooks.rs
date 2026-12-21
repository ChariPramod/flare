use crate::support::{Bench, Hook, Receiver};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{crypto::hmac_sha256, jobs};
use flare_delivery::events::EventKind;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::atomic::Ordering, time::Duration};
use tokio_util::sync::CancellationToken;

fn signed_by(hook: &Hook, secret: &str) -> bool {
    let key = STANDARD
        .decode(secret.strip_prefix("whsec_").unwrap())
        .unwrap();
    let signed = format!(
        "{}.{}.{}",
        hook.header("svix-id"),
        hook.header("svix-timestamp"),
        hook.body
    );
    let expected = STANDARD.encode(hmac_sha256(&key, &[signed.as_bytes()]));
    hook.header("svix-signature")
        .split(' ')
        .any(|signature| signature == format!("v1,{expected}"))
}

#[tokio::test]
async fn deliveries_carry_resends_payload_and_a_valid_signature() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, secret) = bench.webhook(&receiver.url, &["email.*"]).await;
    let email = bench
        .send(json!({"to": ["ada@gmail.com", "bob@acme.org"],
            "tags": [{"name": "category", "value": "receipt"}]}))
        .await;
    let sent = json!({});
    bench
        .happened(email, EventKind::Sent, "bob@acme.org", sent)
        .await;
    let bounce = json!({"bounce": {"type": "Permanent", "subType": "NoEmail", "message": "550 no such user",
        "diagnosticCode": ["550 no such user"]}});
    bench
        .happened(email, EventKind::Bounced, "bob@acme.org", bounce)
        .await;
    bench.deliver().await;

    let hooks = receiver.take();
    let find = |kind: &str| {
        hooks
            .iter()
            .find(|hook| hook.json()["type"] == kind)
            .unwrap()
    };
    let queued = find("email.queued").json();
    assert_eq!(
        queued["data"]["to"],
        json!(["ada@gmail.com", "bob@acme.org"])
    );
    let hook = find("email.bounced");
    assert!(signed_by(hook, &secret));
    let payload = hook.json();
    assert_eq!(payload["id"], hook.header("svix-id"));
    assert!(payload["created_at"].as_str().unwrap().ends_with('Z'));
    let data = &payload["data"];
    assert_eq!(data["email_id"], email.to_string());
    assert_eq!(data["from"], "Acme <hello@example.com>");
    assert_eq!(data["to"], json!(["bob@acme.org"]));
    assert_eq!(data["subject"], "Receipt");
    assert_eq!(data["message_id"], format!("<{email}@example.com>"));
    assert_eq!(data["tags"], json!({"category": "receipt"}));
    assert_eq!(
        data["bounce"],
        json!({"type": "Permanent", "subType": "NoEmail", "message": "550 no such user",
            "diagnosticCode": ["550 no such user"]})
    );

    let rotated = bench
        .ok(
            "POST",
            &format!("/webhooks/{id}/signing-secret/rotate"),
            json!({}),
        )
        .await;
    let fresh = rotated["signing_secret"].as_str().unwrap();
    assert_ne!(fresh, secret);
    bench.emit("email.sent", json!({"email_id": email})).await;
    bench.deliver().await;
    let hook = &receiver.take()[0];
    assert!(signed_by(hook, &secret) && signed_by(hook, fresh));
    bench
        .sql("update webhook_endpoints set previous_secret_until = now() - interval '1 second'")
        .await;
    bench.emit("email.sent", json!({"email_id": email})).await;
    bench.deliver().await;
    let hook = &receiver.take()[0];
    assert!(!signed_by(hook, &secret) && signed_by(hook, fresh));
    assert_eq!(
        bench.get(&format!("/webhooks/{id}")).await["signing_secret"],
        fresh
    );
}

#[tokio::test]
async fn two_workers_deliver_every_event_exactly_once() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    bench.webhook(&receiver.url, &["contact.*"]).await;
    for number in 0..200 {
        bench
            .emit("contact.created", json!({"number": number}))
            .await;
    }
    tokio::join!(bench.deliver(), bench.deliver(), bench.deliver());
    bench.deliver().await;
    let hooks = receiver.take();
    let ids: HashSet<&str> = hooks.iter().map(|hook| hook.header("svix-id")).collect();
    assert_eq!((hooks.len(), ids.len()), (200, 200));
    let undelivered =
        "select count(*) from webhook_deliveries where status <> 'delivered' or attempts <> 1";
    assert_eq!(bench.count(undelivered).await, 0);
}

#[tokio::test]
async fn a_crash_between_claim_and_completion_is_recovered() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, _) = bench.webhook(&receiver.url, &["contact.*"]).await;
    let event = bench.emit("contact.created", json!({})).await;
    bench.job("webhook-dispatch").await;
    bench
        .sql(
            "update webhook_deliveries set status = 'delivering', claim_id = gen_random_uuid(),
                lease_until = now() + interval '1 minute', attempts = 1, cycle_attempts = 1;
             insert into webhook_attempts(org_id, environment_id, delivery_id, ordinal, url)
                select org_id, environment_id, id, 1, 'http://127.0.0.1' from webhook_deliveries;",
        )
        .await;
    bench.deliver().await;
    assert_eq!(receiver.hooks().len(), 0);
    bench
        .sql("update webhook_deliveries set lease_until = now() - interval '1 second'")
        .await;
    bench.deliver().await;
    assert_eq!(receiver.hooks().len(), 1);
    let attempts = bench
        .get(&format!("/webhooks/{id}/events/{event}/attempts"))
        .await;
    assert_eq!(attempts["data"][0]["http_status_code"], 200);
    assert_eq!(attempts["data"][0]["response"], "seen by the receiver");
    assert_eq!(attempts["data"][1]["http_status_code"], Value::Null);
    assert!(
        attempts["data"][1]["error"]
            .as_str()
            .unwrap()
            .contains("stopped")
    );
}

#[tokio::test]
async fn failures_retry_then_give_up_and_can_be_replayed() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, _) = bench.webhook(&receiver.url, &["contact.created"]).await;
    let event = bench.emit("contact.created", json!({})).await;
    let path = format!("/webhooks/{id}/events/{event}");
    receiver.answer(500);
    bench.deliver().await;
    let detail = bench.get(&path).await;
    assert_eq!(detail["status"], "attempting");
    let wait: f64 = sqlx::query_scalar(
        "select extract(epoch from next_attempt_at - now())::float8 from webhook_deliveries",
    )
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap();
    assert!((3.0..5.6).contains(&wait), "{wait}");

    bench.ok("POST", &format!("{path}/replay"), json!({})).await;
    bench.deliver().await;
    assert_eq!(receiver.hooks().len(), 2);
    let state: (i32, String) =
        sqlx::query_as("select cycle_attempts, status from webhook_deliveries")
            .fetch_one(&bench.test.app.db)
            .await
            .unwrap();
    assert_eq!(state, (1, "pending".into()));

    let failing_for_five_days =
        "update webhook_endpoints set failing_since = now() - interval '5 days 1 minute'";
    bench.sql(failing_for_five_days).await;
    bench.exhaust().await;
    assert_eq!(receiver.take().len(), 9);
    assert_eq!(bench.get(&path).await["status"], "failed");
    assert_eq!(bench.get(&path).await["next_attempt_at"], Value::Null);
    let webhook = bench.get(&format!("/webhooks/{id}")).await;
    assert_eq!(webhook["status"], "disabled");
    let reason = webhook["disabled_reason"].as_str().unwrap();
    assert!(
        reason.contains("every delivery has failed since 20"),
        "{reason}"
    );
    let told: (String, String) = sqlx::query_as(
        "select a.message, o.data->>'reason' from operation_alerts a, event_outbox o where o.type = 'webhook.disabled'",
    )
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap();
    assert!(told.0.starts_with(reason) && told.1 == reason, "{told:?}");
    let open = "select count(*) from operation_alerts where kind = 'webhook.disabled' and resolved_at is null";
    assert_eq!(bench.count(open).await, 1);
    assert_eq!(
        bench.get(&format!("/webhooks/{id}/health")).await["status"],
        "disabled"
    );
    bench
        .fails("POST", &format!("{path}/replay"), json!({}), 422)
        .await;

    receiver.answer(204);
    bench
        .ok(
            "PATCH",
            &format!("/webhooks/{id}"),
            json!({"status": "enabled"}),
        )
        .await;
    assert_eq!(bench.count(open).await, 0);
    let replay = bench
        .ok("POST", &format!("/webhooks/{id}/replay"), json!({}))
        .await;
    assert_eq!(
        (&replay["queued"], &replay["has_more"]),
        (&json!(1), &json!(false))
    );
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 1);
    assert_eq!(bench.get(&path).await["status"], "success");
    let events = bench
        .get(&format!(
            "/webhooks/{id}/events?status=success&type=contact.*"
        ))
        .await;
    assert_eq!(events["data"][0]["id"], event.to_string());
    let health = bench.get(&format!("/webhooks/{id}/health")).await;
    assert_eq!(health["attempts"], 10);
    assert_eq!(health["success_rate"], 10.0);
    assert_eq!(health["status"], "failing");
    assert_eq!(health["last_error"]["http_status_code"], 500);
}

#[tokio::test]
async fn a_slow_endpoint_does_not_delay_the_others() {
    let (slow, fast) = (Receiver::start().await, Receiver::start().await);
    let bench = Bench::with(&[&slow, &fast]).await;
    slow.delay(Duration::from_secs(1));
    bench.webhook(&slow.url, &["contact.*"]).await;
    bench.webhook(&fast.url, &["contact.*"]).await;
    for number in 0..40 {
        bench
            .emit("contact.created", json!({"number": number}))
            .await;
    }
    let stop = CancellationToken::new();
    let app = bench.test.app.clone();
    let work = tokio::spawn(jobs::run(
        app.clone(),
        flare_observe::jobs(&app),
        stop.clone(),
    ));
    let finished = async |receiver: &Receiver| {
        while receiver.hooks().len() < 40 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(10), finished(&fast))
        .await
        .unwrap();
    assert!(slow.hooks().len() < 40);
    tokio::time::timeout(Duration::from_secs(20), finished(&slow))
        .await
        .unwrap();
    stop.cancel();
    work.await.unwrap();
    assert!(slow.inner.most_active.load(Ordering::SeqCst) <= 10);
}

#[tokio::test]
async fn webhooks_filter_by_domain_and_tag_and_can_catch_up() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let tenant = bench.test.tenant();
    let second = bench.test.create_domain(tenant, "second.com").await;
    let body = json!({"endpoint": receiver.url, "events": ["email.queued"],
        "domain_ids": [second], "tags": {"plan": "pro"}, "status": "disabled"});
    let created = bench.ok("POST", "/webhooks", body).await;
    let id = created["id"].as_str().unwrap();
    let from = "Second <hi@second.com>";
    let tags = json!([{"name": "plan", "value": "pro"}]);
    let wanted = json!({"from": from, "tags": tags});
    let expected = bench.send(wanted.clone()).await;
    bench.send(json!({"from": from})).await;
    bench.send(json!({"tags": tags})).await;
    bench.deliver().await;
    assert_eq!(receiver.hooks().len(), 0);

    bench
        .ok(
            "PATCH",
            &format!("/webhooks/{id}"),
            json!({"status": "enabled"}),
        )
        .await;
    let missed = json!({"status": "missed", "from": "2026-01-01"});
    let replay = bench
        .ok("POST", &format!("/webhooks/{id}/replay"), missed.clone())
        .await;
    assert_eq!(replay["queued"], 1);
    bench.deliver().await;
    let hooks = receiver.take();
    assert_eq!(hooks.len(), 1);
    assert_eq!(hooks[0].json()["data"]["email_id"], expected.to_string());
    let again = bench
        .ok("POST", &format!("/webhooks/{id}/replay"), missed)
        .await;
    assert_eq!(again["queued"], 0);

    bench.send(wanted).await;
    bench.send(json!({})).await;
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 1);
}

#[tokio::test]
async fn a_test_event_reports_what_the_endpoint_answered() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, secret) = bench.webhook(&receiver.url, &["email.sent"]).await;
    let path = format!("/webhooks/{id}/test");
    let result = bench
        .ok("POST", &path, json!({"type": "email.clicked"}))
        .await;
    assert_eq!(result["delivered"], true);
    assert_eq!(result["http_status_code"], 200);
    let hook = &receiver.take()[0];
    assert!(signed_by(hook, &secret));
    assert!(hook.json()["data"]["click"]["link"].is_string());
    receiver.answer(404);
    let result = bench.ok("POST", &path, json!({})).await;
    assert_eq!(result["delivered"], false);
    assert_eq!(result["error"], "The endpoint answered with HTTP 404.");
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 1);
    let unknown = bench
        .fails("POST", &path, json!({"type": "email.nope"}), 422)
        .await;
    assert!(unknown["hint"].as_str().unwrap().contains("email.bounced"));
}

#[tokio::test]
async fn webhook_input_is_checked() {
    let bench = Bench::new(&[]).await;
    for endpoint in [
        "http://127.0.0.1/hook",
        "http://localhost/hook",
        "https://example.com:8443/hook",
        "https://user:pass@example.com/hook",
        "http://169.254.169.254/latest",
        "ftp://example.com/hook",
    ] {
        let body = json!({"endpoint": endpoint, "events": ["email.sent"]});
        let error = bench.fails("POST", "/webhooks", body, 422).await;
        assert!(error["hint"].is_string(), "{endpoint}");
    }
    let endpoint = "https://example.com/hook";
    let missing = bench
        .fails("POST", "/webhooks", json!({"endpoint": endpoint}), 422)
        .await;
    assert_eq!(missing["name"], "missing_required_field");
    let foreign = bench.test.create_domain(bench.other(), "other.com").await;
    for body in [
        json!({"endpoint": endpoint, "events": []}),
        json!({"endpoint": endpoint, "events": ["nonsense"]}),
        json!({"endpoint": endpoint, "events": ["*"], "domain_ids": [foreign]}),
    ] {
        bench.fails("POST", "/webhooks", body, 422).await;
    }
    let body = json!({"endpoint": endpoint, "events": ["email.delivred"]});
    let created = bench.ok("POST", "/webhooks", body).await;
    assert_eq!(created["warnings"].as_array().unwrap().len(), 1);
    bench.endpoints(bench.test.tenant(), endpoint, 24).await;
    let body = json!({"endpoint": endpoint, "events": ["*"]});
    bench.fails("POST", "/webhooks", body, 422).await;
}

#[tokio::test]
async fn webhooks_belong_to_one_tenant() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, _) = bench.webhook(&receiver.url, &["*"]).await;
    let event = bench.emit("contact.created", json!({})).await;
    bench
        .emit_as(bench.other(), "contact.created", json!({}))
        .await;
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 1);
    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    for (method, path) in [
        ("GET", ""),
        ("PATCH", ""),
        ("DELETE", ""),
        ("POST", "/signing-secret/rotate"),
        ("POST", "/test"),
        ("POST", "/replay"),
        ("GET", "/health"),
        ("GET", "/events"),
        ("GET", "/events/{event}"),
        ("GET", "/events/{event}/attempts"),
        ("POST", "/events/{event}/replay"),
    ] {
        let path = format!(
            "/webhooks/{id}{}",
            path.replace("{event}", &event.to_string())
        );
        bench
            .test
            .call_with(&bench.api, method, &path, Some(json!({})), &headers)
            .await
            .expect(404);
    }
    let listed = bench
        .test
        .call_with(&bench.api, "GET", "/webhooks", None, &headers)
        .await
        .expect(200);
    assert_eq!(
        listed,
        json!({"object": "list", "has_more": false, "data": []})
    );
    let (_, sender) = bench
        .test
        .create_key(bench.test.tenant(), "sending_access", None)
        .await;
    let authorization = format!("Bearer {sender}");
    bench
        .test
        .call_with(
            &bench.api,
            "GET",
            "/webhooks",
            None,
            &[("authorization", &authorization)],
        )
        .await
        .expect(401);

    let deleted = bench
        .ok("DELETE", &format!("/webhooks/{id}"), json!({}))
        .await;
    assert_eq!(
        deleted,
        json!({"object": "webhook", "id": id, "deleted": true})
    );
    assert_eq!(
        bench.count("select count(*) from webhook_deliveries").await,
        0
    );
}

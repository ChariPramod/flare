use crate::{
    live::{
        attempts, directly, dispatch, dispatch_again, publish_dns, relay, through_relay,
        with_transports,
    },
    provider::Provider,
    server::MailServer,
    support::{
        email, emitted, emitted_kinds, message, recipient, run_job, send, status, suppression,
    },
};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{auth::Actor, testing::TestApp};
use flare_delivery::{Submission, feedback::parse_return_path, submit, transports::Transports};
use serde_json::json;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[tokio::test]
async fn captured_emails_are_marked_delivered() {
    let test = TestApp::new().await;
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let message = message(&test.app, id).await;
    assert_eq!(message["status"], "delivered");
    assert!(message["sent_at"].is_string() && message["delivery_finished_at"].is_string());
    assert!(message["claim_id"].is_null());
    let kinds = emitted_kinds(&test.app, id).await;
    assert_eq!(kinds, ["email.queued", "email.sent", "email.delivered"]);
    let attempts = attempts(&test, id).await;
    assert_eq!(attempts[0].0, "capture");
}

#[tokio::test]
async fn test_addresses_play_their_story() {
    let test = TestApp::new().await;
    let domain = test.app.config.test_domains[0].clone();
    for (local, expected, last) in [
        ("delivered+a", "delivered", "email.delivered"),
        ("bounced", "bounced", "email.bounced"),
        ("complained+x", "complained", "email.complained"),
        ("suppressed", "suppressed", "email.suppressed"),
        ("delayed", "delivery_delayed", "email.delivery_delayed"),
        ("failed", "failed", "email.failed"),
    ] {
        let address = format!("{local}@{domain}");
        let id = send(&test, &[&address]).await;
        dispatch(&test).await;
        assert_eq!(status(&test.app, id).await, expected);
        let events = emitted(&test.app, id).await;
        assert_eq!(events.last().unwrap().0, last);
        assert_eq!(events.last().unwrap().1["recipient"], json!(address));
        let suppressed = suppression(&test.app, test.tenant(), &address).await;
        assert_eq!(suppressed, None);
    }
}

#[tokio::test]
async fn only_failed_recipients_are_retried() {
    let (test, server) = through_relay().await;
    let to = ["ok@example.org", "unknown@example.org", "later@example.org"];
    let id = send(&test, &to).await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "delivery_delayed");
    assert_eq!(recipient(&test.app, id, to[0]).await["status"], "sent");
    let refused = recipient(&test.app, id, to[1]).await;
    assert_eq!(refused["status"], "failed");
    assert_eq!(refused["error"], "5.1.1 User unknown");
    assert_eq!(recipient(&test.app, id, to[2]).await["status"], "queued");
    dispatch(&test).await;
    assert_eq!(server.times_asked(to[2]), 1);

    dispatch_again(&test, id).await;
    assert_eq!(server.times_asked(to[0]), 1);
    assert_eq!(server.times_asked(to[1]), 1);
    assert_eq!(server.times_asked(to[2]), 2);
    let attempts = attempts(&test, id).await;
    let outcomes: Vec<_> = attempts
        .iter()
        .map(|(_, status, recipients)| (status.as_str(), recipients.clone()))
        .collect();
    let delayed = ("transient_failure", json!([to[2]]));
    assert_eq!(outcomes.len(), 4);
    assert!(outcomes.contains(&("accepted", json!([to[0]]))));
    assert!(outcomes.contains(&("permanent_failure", json!([to[1]]))));
    assert_eq!(outcomes[3], delayed);
    let kinds = emitted_kinds(&test.app, id).await;
    let delayed = kinds
        .iter()
        .filter(|kind| *kind == "email.delivery_delayed");
    assert_eq!(delayed.count(), 1);
    let steps: i64 = sqlx::query_scalar(
        "select count(*) from smtp_exchanges where message_id = $1 and jsonb_array_length(steps) > 2",
    )
    .bind(id)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert_eq!(steps, 4);
}

#[tokio::test]
async fn retries_end_after_the_last_attempt() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["later@example.org"]).await;
    for _ in 0..10 {
        assert!(message(&test.app, id).await["delivery_finished_at"].is_null());
        dispatch_again(&test, id).await;
    }
    assert_eq!(server.times_asked("later@example.org"), 10);
    let message = message(&test.app, id).await;
    assert_eq!(message["status"], "failed");
    assert!(message["delivery_finished_at"].is_string());
}

#[tokio::test]
async fn the_system_finds_the_relay_not_the_dns_for_customer_domains() {
    let server = MailServer::start().await;
    let mut named = relay("named", server.port);
    named["host"] = json!("localhost");
    let test = with_transports(&[named], &[]).await;
    assert!(test.app.dns.ips("localhost").await.unwrap().is_empty());
    let id = send(&test, &["ada@example.org"]).await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "sent");
}

#[tokio::test]
async fn failover_starts_after_four_definite_refusals() {
    let server = MailServer::start().await;
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let closed_port = closed.local_addr().unwrap().port();
    drop(closed);
    let transports = [relay("first", closed_port), relay("second", server.port)];
    let test = with_transports(&transports, &[]).await;
    let id = send(&test, &["a@example.org"]).await;
    for _ in 0..4 {
        dispatch_again(&test, id).await;
    }
    let used: Vec<String> = attempts(&test, id)
        .await
        .into_iter()
        .map(|row| row.0)
        .collect();
    assert_eq!(used, ["first", "first", "first", "first", "second"]);
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn direct_delivery_needs_evidence_and_reports_each_domain() {
    let (test, server) = directly().await;
    let to = [
        "a@example.org",
        "unknown@example.net",
        "blocked@example.org",
    ];
    let id = send(&test, &to).await;
    dispatch(&test).await;
    let held = message(&test.app, id).await;
    assert_eq!(held["status"], "held");
    assert_eq!(held["hold_reason"], "dkim_dns_unverified");
    assert!(server.received().is_empty());

    publish_dns(&test);
    dispatch_again(&test, id).await;
    assert_eq!(attempts(&test, id).await.len(), 2);
    assert_eq!(recipient(&test.app, id, to[0]).await["status"], "delivered");
    assert_eq!(recipient(&test.app, id, to[1]).await["status"], "bounced");
    assert_eq!(recipient(&test.app, id, to[2]).await["status"], "bounced");
    let suppressed = suppression(&test.app, test.tenant(), to[1]).await;
    assert_eq!(suppressed.as_deref(), Some("hard_bounce"));
    assert_eq!(suppression(&test.app, test.tenant(), to[2]).await, None);
    let received = server.received();
    assert_eq!(received.len(), 1);
    assert_eq!(received[0].to, [to[0]]);
    assert!(received[0].from.ends_with("@mx.flare.test"));
    assert_eq!(parse_return_path(&test.app, &received[0].from), Some(id));
    assert!(received[0].raw.starts_with(b"DKIM-Signature:"));
    let bounce = emitted(&test.app, id)
        .await
        .into_iter()
        .find(|(kind, data)| kind == "email.bounced" && data["recipient"] == to[1])
        .unwrap()
        .1;
    assert_eq!(bounce["bounce"]["type"], "Permanent");
    assert_eq!(
        bounce["bounce"]["diagnosticCode"],
        json!(["smtp; 550 5.1.1 User unknown"])
    );
}

#[tokio::test]
async fn required_tls_of_one_domain_does_not_pause_the_others() {
    let (test, server) = directly().await;
    publish_dns(&test);
    let jobs = flare_delivery::jobs(&test.app);
    let job = jobs.iter().find(|job| job.name == "mail-dispatch").unwrap();
    set_policy(&test, "update domains set enforce_tls = true").await;
    let strict = send(&test, &["a@example.org"]).await;
    job.run_once(&test.app).await.unwrap();
    assert_eq!(status(&test.app, strict).await, "delivery_delayed");
    set_policy(&test, "update domains set enforce_tls = false").await;
    let relaxed = send(&test, &["b@example.org"]).await;
    job.run_once(&test.app).await.unwrap();
    assert_eq!(status(&test.app, relaxed).await, "delivered");
    assert_eq!(server.received().len(), 1);
}

fn header<'a>(raw: &'a str, name: &str) -> Vec<&'a str> {
    let (headers, _) = raw.split_once("\r\n\r\n").unwrap();
    let lines = headers.split("\r\n");
    lines.filter_map(|line| line.strip_prefix(name)).collect()
}

#[tokio::test]
async fn scheduled_mail_is_dated_and_signed_when_it_leaves() {
    let (test, server) = through_relay().await;
    let mut request = email(&["b@example.net"]);
    request["scheduled_at"] = json!(Utc::now() + TimeDelta::days(20));
    let principal = test.principal();
    let sent = submit(&test.app, &principal, vec![request], Submission::default()).await;
    let id = sent.unwrap().data[0].id;
    let immediate = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let key = message(&test.app, immediate).await["mime_key"].clone();
    let stored = test.app.store.get(key.as_str().unwrap(), 1_000_000).await;
    assert!(server.received()[0].raw.starts_with(&stored.unwrap()));

    set_policy(&test, "update domains set dkim_selector = 'rotated'").await;
    let due: DateTime<Utc> = sqlx::query_scalar(
        "update messages set scheduled_at = now() - interval '1 hour', next_attempt_at = now()
         where id = $1 returning scheduled_at",
    )
    .bind(id)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    dispatch(&test).await;
    let received = server.received();
    let raw = std::str::from_utf8(&received[1].raw).unwrap();
    assert!(raw.contains(" s=rotated;"));
    assert_eq!(header(raw, "DKIM-Signature:").len(), 1);
    assert_eq!(header(raw, "Date: "), [due.to_rfc2822()]);
}

#[tokio::test]
async fn interrupted_attempts_are_never_repeated() {
    let (test, server) = through_relay().await;
    let interrupted = send(&test, &["a@example.org"]).await;
    let untouched = send(&test, &["b@example.org"]).await;
    sqlx::query(
        "update messages set claim_id = gen_random_uuid(), lease_until = now() - interval '1 second'",
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into transport_attempts(org_id, environment_id, message_id, provider, instance_id, ordinal, status, recipients)
         select org_id, environment_id, id, 'smtp', 'relay-main', 1, 'started', '[\"a@example.org\"]' from messages where id = $1",
    )
    .bind(interrupted)
    .execute(&test.app.db)
    .await
    .unwrap();
    assert_eq!(run_job(&test.app, "mail-recovery").await, 2);
    dispatch(&test).await;
    assert_eq!(status(&test.app, interrupted).await, "failed");
    assert_eq!(attempts(&test, interrupted).await[0].1, "ambiguous");
    let last = emitted(&test.app, interrupted).await.pop().unwrap();
    assert_eq!(last.0, "email.failed");
    assert_eq!(last.1["ambiguous"], true);
    assert_eq!(status(&test.app, untouched).await, "sent");
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn two_dispatchers_never_send_an_email_twice() {
    let (test, server) = through_relay().await;
    let mut ids = Vec::new();
    for index in 0..30 {
        ids.push(send(&test, &[&format!("r{index}@example.org")]).await);
    }
    tokio::join!(dispatch(&test), dispatch(&test));
    dispatch(&test).await;
    assert_eq!(server.received().len(), 30);
    for id in ids {
        assert_eq!(status(&test.app, id).await, "sent");
        assert_eq!(attempts(&test, id).await.len(), 1);
    }
}

#[tokio::test]
async fn addresses_suppressed_after_submission_are_skipped() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org", "b@example.org"]).await;
    let alone = send(&test, &["b@example.org"]).await;
    sqlx::query(
        "insert into suppressions(org_id, address, reason) values ($1, 'b@example.org', 'manual')",
    )
    .bind(test.org_id)
    .execute(&test.app.db)
    .await
    .unwrap();
    dispatch(&test).await;
    assert_eq!(server.times_asked("b@example.org"), 0);
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(status(&test.app, alone).await, "suppressed");
    let kinds = emitted_kinds(&test.app, alone).await;
    assert_eq!(kinds, ["email.queued", "email.suppressed"]);
    assert_eq!(quota(&test, alone).await, ["released"]);
}

async fn quota(test: &TestApp, id: Uuid) -> Vec<String> {
    sqlx::query_scalar("select state from sending_quota where message_id = $1 order by recipient")
        .bind(id)
        .fetch_all(&test.app.db)
        .await
        .unwrap()
}

async fn set_policy(test: &TestApp, change: &'static str) {
    sqlx::query(change).execute(&test.app.db).await.unwrap();
}

#[tokio::test]
async fn pacing_lets_part_of_a_message_through() {
    let (test, server) = through_relay().await;
    set_policy(&test, "update sending_policies set per_minute_limit = 2").await;
    let id = send(&test, &["a@example.org", "b@example.org", "c@example.org"]).await;
    dispatch(&test).await;
    dispatch_again(&test, id).await;
    assert_eq!(server.received().len(), 2);
    let first = message(&test.app, id).await;
    assert_eq!(first["status"], "held");
    assert_eq!(first["hold_reason"], "sending_rate_limited");
    let second = send(&test, &["d@example.org"]).await;
    dispatch(&test).await;
    assert_eq!(server.received().len(), 2);
    assert!(message(&test.app, second).await["claim_id"].is_null());

    set_policy(
        &test,
        "update sending_dispatches set created_at = now() - interval '61 seconds'",
    )
    .await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(status(&test.app, second).await, "sent");
    assert_eq!(quota(&test, id).await, ["consumed"; 3]);
}

#[tokio::test]
async fn a_lowered_daily_limit_holds_queued_mail() {
    let (test, server) = through_relay().await;
    let first = send(&test, &["a@example.org"]).await;
    let second = send(&test, &["b@example.org"]).await;
    set_policy(&test, "update sending_policies set daily_limit = 1").await;
    dispatch(&test).await;
    let held = message(&test.app, first).await;
    assert_eq!(held["hold_reason"], "recipient_quota_exhausted");
    set_policy(&test, "update sending_policies set daily_limit = 2").await;
    dispatch_again(&test, first).await;
    dispatch_again(&test, second).await;
    assert_eq!(server.received().len(), 2);
}

async fn rotate(test: &TestApp, from: Uuid) -> Uuid {
    let (next, _) = test.create_key(test.tenant(), "full_access", None).await;
    sqlx::query(
        "update api_keys set replaced_by = $2, expires_at = now() - interval '1 hour',
            revoked_at = now() - interval '1 hour' where id = $1",
    )
    .bind(from)
    .bind(next)
    .execute(&test.app.db)
    .await
    .unwrap();
    next
}

#[tokio::test]
async fn mail_survives_the_rotation_of_its_key_but_not_its_revocation() {
    let (test, server) = through_relay().await;
    let mut ids = Vec::new();
    for to in ["a@example.org", "b@example.org", "c@example.org"] {
        ids.push(send(&test, &[to]).await);
    }
    set_policy(&test, "update messages set next_attempt_at = 'infinity'").await;
    let second = rotate(&test, test.key_id).await;
    let third = rotate(&test, second).await;
    dispatch_again(&test, ids[0]).await;
    assert_eq!(status(&test.app, ids[0]).await, "sent");

    let revoke = async |key: Uuid| {
        sqlx::query("update api_keys set revoked_at = now() where id = $1")
            .bind(key)
            .execute(&test.app.db)
            .await
            .unwrap();
    };
    revoke(third).await;
    dispatch_again(&test, ids[1]).await;
    let reason = message(&test.app, ids[1]).await["hold_reason"].clone();
    assert_eq!(reason, "credential_unavailable");

    set_policy(&test, "update api_keys set revoked_at = null").await;
    revoke(test.key_id).await;
    dispatch_again(&test, ids[2]).await;
    let reason = message(&test.app, ids[2]).await["hold_reason"].clone();
    assert_eq!(reason, "credential_unavailable");
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn suspended_organizations_hold_their_mail() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org"]).await;
    set_policy(&test, "update sending_policies set state = 'suspended'").await;
    dispatch(&test).await;
    dispatch_again(&test, id).await;
    assert_eq!(
        message(&test.app, id).await["hold_reason"],
        "sending_suspended"
    );
    let kinds = emitted_kinds(&test.app, id).await;
    assert_eq!(kinds, ["email.queued", "email.held"]);
    set_policy(&test, "update sending_policies set state = 'approved'").await;
    dispatch_again(&test, id).await;
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn unclear_provider_answers_are_final() {
    let provider = Provider::start().await;
    let test = with_transports(&[provider.postal()], &[("POSTAL_KEY", "postal-key")]).await;
    let accepted = send(&test, &["a@example.org", "b@example.org"]).await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, accepted).await, "sent");
    let calls = provider.calls();
    assert_eq!(calls[0].0, "postal-key");
    assert_eq!(calls[0].1["mail_from"], "team@example.com");
    let ids: serde_json::Value =
        sqlx::query_scalar("select provider_ids from transport_attempts where message_id = $1")
            .bind(accepted)
            .fetch_one(&test.app.db)
            .await
            .unwrap();
    assert_eq!(ids["a@example.org"], "token-a@example.org");

    provider.answer_with(502);
    let uncertain = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    dispatch_again(&test, uncertain).await;
    assert_eq!(provider.calls().len(), 2);
    assert_eq!(status(&test.app, uncertain).await, "failed");
    assert_eq!(attempts(&test, uncertain).await[0].1, "ambiguous");

    provider.answer_with(429);
    let throttled = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let waiting: f64 = sqlx::query_scalar(
        "select extract(epoch from next_attempt_at - now())::float8 from messages where id = $1",
    )
    .bind(throttled)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert!(waiting > 290.0, "Retry-After is respected: {waiting}");
}

#[tokio::test]
async fn opted_out_contacts_are_not_mailed() {
    let (test, server) = through_relay().await;
    let contact: Uuid = sqlx::query_scalar(
        "insert into contacts(org_id, environment_id, email) values ($1, $2, 'a@example.org') returning id",
    )
    .bind(test.org_id)
    .bind(test.development)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    let id = send(&test, &["a@example.org"]).await;
    sqlx::query("update messages set contact_id = $1")
        .bind(contact)
        .execute(&test.app.db)
        .await
        .unwrap();
    set_policy(&test, "update contacts set unsubscribed = true").await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "suppressed");
    assert!(server.received().is_empty());
}

async fn attest(test: &TestApp, domain_id: Uuid) {
    let transports = Transports::from_config(&test.app.config).unwrap();
    let identity = &transports.find("relay-main").unwrap().identity;
    let now = chrono::Utc::now();
    sqlx::query(
        "update domains set checked_at = now(), records = $2, dmarc_evidence = $3 where id = $1",
    )
    .bind(domain_id)
    .bind(json!([{"purpose": "dkim", "status": "verified"}]))
    .bind(
        json!({"status": "verified", "record_domain": "example.com", "checked_at": now,
        "policy": "none", "inherited": false}),
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    let evidence = json!({"kind": "received_headers", "provenance": "operator_attested_receiver_headers",
        "transport_instance": "relay-main", "proof_reference": "ticket-1", "checked_at": now,
        "header_from_domain": "example.com", "dkim_domain": "example.com", "dkim_pass": true,
        "mail_from_domain": "example.com", "spf_pass": true, "dmarc_pass": true});
    sqlx::query(
        "insert into domain_transport_readiness(org_id, environment_id, domain_id, transport_instance,
            evidence, config_fingerprint, actor_id)
         values ($1, $2, $3, 'relay-main', $4, $5, $6)",
    )
    .bind(test.org_id)
    .bind(test.production)
    .bind(domain_id)
    .bind(evidence)
    .bind(&identity.config_fingerprint)
    .bind(test.user_id)
    .execute(&test.app.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn production_needs_fresh_sender_evidence() {
    let (test, server) = through_relay().await;
    let mut principal = test.principal();
    principal.tenant.environment_id = test.production;
    principal.actor = Actor::Session {
        user_id: test.user_id,
        session_id: test.session_id,
    };
    let domain_id = test.create_domain(principal.tenant, "example.com").await;
    let submit = || {
        let request = vec![email(&["a@example.org"])];
        submit(&test.app, &principal, request, Submission::default())
    };
    let refused = submit().await.unwrap_err();
    assert_eq!(refused.name, "sender_not_ready");

    attest(&test, domain_id).await;
    let id = submit().await.unwrap().data[0].id;
    set_policy(
        &test,
        "update domain_transport_readiness set evidence = evidence || jsonb_build_object('checked_at', now() - interval '25 hours')",
    )
    .await;
    dispatch(&test).await;
    let held = message(&test.app, id).await;
    assert_eq!(held["hold_reason"], "transport_evidence_stale");
    set_policy(
        &test,
        "update domain_transport_readiness set evidence = evidence || jsonb_build_object('checked_at', now())",
    )
    .await;
    dispatch_again(&test, id).await;
    assert_eq!(status(&test.app, id).await, "sent");
    assert_eq!(server.received().len(), 1);

    set_policy(&test, "update mail_routes set disabled_at = now()").await;
    let refused = submit().await.unwrap_err();
    assert_eq!(refused.name, "route_unverified_or_disabled");
}

#[tokio::test]
async fn changed_transport_configuration_holds_mail() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org"]).await;
    set_policy(
        &test,
        "update messages set route_snapshot = jsonb_set(route_snapshot, '{physical_ips}', '[\"9.9.9.9\"]')",
    )
    .await;
    dispatch(&test).await;
    let held = message(&test.app, id).await;
    assert_eq!(held["hold_reason"], "route_snapshot_conflict");
    assert!(server.received().is_empty());
}

#[tokio::test]
async fn relay_passwords_are_never_sent_without_verified_tls() {
    let server = MailServer::start().await;
    let mut transport = relay("relay-main", server.port);
    transport["username_env"] = "RELAY_USER".into();
    transport["password_env"] = "RELAY_PASSWORD".into();
    let secrets = [("RELAY_USER", "user"), ("RELAY_PASSWORD", "secret")];
    let test = with_transports(&[transport], &secrets).await;
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    assert_eq!(server.times_asked("a@example.org"), 0);
    assert_eq!(attempts(&test, id).await[0].1, "transient_failure");
    assert_eq!(status(&test.app, id).await, "delivery_delayed");
}

#[tokio::test]
async fn a_running_worker_is_woken_and_stops_cleanly() {
    let (test, server) = through_relay().await;
    let stop = CancellationToken::new();
    let jobs = flare_delivery::jobs(&test.app);
    let worker = tokio::spawn(flare_core::jobs::run(test.app.clone(), jobs, stop.clone()));
    let id = send(&test, &["a@example.org"]).await;
    let sent = async {
        while status(&test.app, id).await != "sent" {
            sleep(Duration::from_millis(20)).await;
        }
    };
    timeout(Duration::from_secs(5), sent).await.unwrap();
    stop.cancel();
    timeout(Duration::from_secs(5), worker)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(server.received().len(), 1);
}

#[tokio::test]
async fn every_permission_is_checked_again_before_an_attempt() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org"]).await;
    for (change, undo, reason) in [
        (
            "update sending_policies set state = 'pending_review'",
            "update sending_policies set state = 'approved'",
            "sending_not_approved",
        ),
        (
            "update messages set traffic_class = null",
            "update messages set traffic_class = 'transactional'",
            "classification_required",
        ),
        (
            "update sending_policies set marketing_enabled = false; update messages set traffic_class = 'marketing'",
            "update messages set traffic_class = 'transactional'",
            "marketing_not_approved",
        ),
        (
            "alter table messages add column kept jsonb; update messages set kept = route_snapshot, route_snapshot = null",
            "update messages set route_snapshot = kept",
            "route_required",
        ),
        (
            "update api_keys set mail_traffic_class = 'marketing'",
            "update api_keys set mail_traffic_class = null",
            "credential_class_mismatch",
        ),
        (
            "update sending_policies set trust_tier = 'pareto';
             update messages set route_snapshot = route_snapshot || '{\"trust_tier\": \"pareto\", \"critical\": true}'",
            "update sending_policies set trust_tier = 'customer'; update messages set route_snapshot = kept",
            "critical_grant_required",
        ),
    ] {
        sqlx::raw_sql(change).execute(&test.app.db).await.unwrap();
        dispatch_again(&test, id).await;
        assert_eq!(message(&test.app, id).await["hold_reason"], reason);
        sqlx::raw_sql(undo).execute(&test.app.db).await.unwrap();
    }
    assert_eq!(quota(&test, id).await, ["reserved"]);
    let spent: i64 = sqlx::query_scalar("select count(*) from sending_dispatches")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    assert_eq!((spent, server.received().len()), (0, 0));
    dispatch_again(&test, id).await;
    assert_eq!(status(&test.app, id).await, "sent");
}

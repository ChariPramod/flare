use crate::support::{Fixture, text};
use flare_core::testing::TestResponse;
use serde_json::{Value, json};

fn account() -> Value {
    json!({"accountSid": "AC100200", "token": "super-secret", "from": "+15550009"})
}

async fn sms(app: &Fixture) -> String {
    let created = app.integration("sms", "twilio", account()).await;
    format!("/integrations/{}", text(&created, "id"))
}

async fn tested(app: &Fixture, path: &str, to: &str) -> TestResponse {
    app.request("POST", &format!("{path}/test"), json!({"to": to}))
        .await
}

const USED: &str = "select coalesce(sum(recipients), 0)::bigint from sending_usage";

#[tokio::test]
async fn an_integration_changes_only_what_is_named() {
    let (app, server) = Fixture::with_server().await;
    let path = sms(&app).await;
    let change = |body: Value| app.request("PATCH", &path, body);
    let condition = json!({"==": [{"var": "payload.kind"}, "major"]});
    let answer = change(json!({"name": " Texts ", "condition": condition, "priority": 4})).await;
    assert!(!String::from_utf8_lossy(&answer.bytes).contains("super-secret"));
    let changed = answer.expect(200);
    assert_eq!(changed["object"], "integration");
    assert_eq!(changed["name"], "Texts");
    assert_eq!(changed["condition"], condition);
    assert_eq!(changed["priority"], 4);
    assert_eq!(changed["active"], true);
    assert_eq!(
        changed["credentials"],
        json!(["accountSid", "token", "from"])
    );
    let changed = change(json!({"credentials": {"token": "newer-secret"}, "primary": true}))
        .await
        .expect(200);
    assert_eq!(
        (&changed["name"], &changed["primary"]),
        (&json!("Texts"), &json!(true))
    );
    assert_eq!(changed["condition"], condition);
    let stored = app
        .values("select to_jsonb(credential_cipher) from integrations")
        .await;
    assert!(!stored[0].to_string().contains("secret"));
    tested(&app, &path, "+15550001").await.expect(200);
    let basic = server.calls()[0].header("authorization").to_owned();
    assert_eq!(
        basic,
        format!(
            "Basic {}",
            base64::Engine::encode(
                &base64::engine::general_purpose::STANDARD,
                "AC100200:newer-secret"
            )
        )
    );
    let cleared = change(json!({"condition": null})).await.expect(200);
    assert_eq!(cleared["condition"], Value::Null);
    for (body, word) in [
        (json!({"active": false}), "primary"),
        (json!({"name": ""}), "name"),
        (json!({"name": null}), "name"),
        (json!({"priority": 101}), "priority"),
        (json!({"condition": {"nope": []}}), "condition"),
        (json!({"credentials": {"token": null}}), "token"),
        (json!({"credentials": {"token": ""}}), "token"),
        (json!({"credentials": {"password": "x"}}), "password"),
        (json!({"provider": "plivo"}), "provider"),
    ] {
        let refused = change(body.clone()).await.expect(422);
        assert!(
            text(&refused, "message").contains(word),
            "{body}: {refused}"
        );
    }
    let asleep = change(json!({"active": false, "primary": false}))
        .await
        .expect(200);
    assert_eq!(asleep["active"], false);
    let audit = "select count(*) from audit_logs where action = 'integration.updated'";
    assert_eq!(app.count(audit).await, 4);
}

#[tokio::test]
async fn a_new_primary_takes_the_lead_and_chat_has_none() {
    let app = Fixture::new().await;
    let twilio = sms(&app).await;
    let plivo = app.integration("sms", "plivo", account()).await;
    let plivo = format!("/integrations/{}", text(&plivo, "id"));
    for path in [&twilio, &plivo] {
        app.request("PATCH", path, json!({"primary": true}))
            .await
            .expect(200);
    }
    let leaders = app
        .values("select to_jsonb(provider) from integrations where is_primary")
        .await;
    assert_eq!(leaders, ["plivo"]);
    let slack = app.integration("chat", "slack", json!({})).await;
    let slack = format!("/integrations/{}", text(&slack, "id"));
    let refused = app
        .request("PATCH", &slack, json!({"primary": true}))
        .await
        .expect(422);
    assert!(text(&refused, "hint").contains("priority"));
    let mail = app
        .integration("email", "smtp", json!({"from": "hi@example.com"}))
        .await;
    let mail = format!("/integrations/{}", text(&mail, "id"));
    let from = |value: &str| json!({"credentials": {"from": value}});
    let changed = app
        .request("PATCH", &mail, from("Acme <news@example.com>"))
        .await
        .expect(200);
    assert_eq!(changed["credentials"], json!(["from"]));
    assert_eq!(
        app.request("PATCH", &mail, from("nobody")).await.status,
        422
    );
    let unknown = app
        .request("PATCH", "/integrations/nope", json!({}))
        .await
        .status;
    assert_eq!(unknown, 422);
}

#[tokio::test]
async fn a_test_message_shows_what_the_provider_answered() {
    let (app, server) = Fixture::with_server().await;
    let path = sms(&app).await;
    server.answers(201, json!({"sid": "SM1", "account_sid": "AC100200"}));
    let sent = tested(&app, &path, "+15550001").await.expect(200);
    assert_eq!(sent["object"], "integration_test");
    assert_eq!(sent["status"], "accepted");
    assert_eq!(sent["message_id"], "SM1");
    assert_eq!(sent["error"], Value::Null);
    assert_eq!(sent["response"]["status"], 201);
    assert_eq!(sent["response"]["body"]["account_sid"], "[REDACTED]");
    assert!(server.calls()[0].body.contains("To=%2B15550001"));
    server.answers(401, json!({"message": "wrong token super-secret"}));
    let refused = tested(&app, &path, "+15550001").await.expect(200);
    assert_eq!(refused["status"], "failed");
    assert_eq!(refused["error"]["code"], "provider_refused");
    assert_eq!(
        refused["response"]["body"]["message"],
        "wrong token [REDACTED]"
    );
    assert_eq!(app.count(USED).await, 2);
    let slack = app.integration("chat", "slack", json!({})).await;
    let slack = format!("/integrations/{}", text(&slack, "id"));
    let hook = format!("{}/services/T1/B1/abc", server.url);
    server.answers(200, json!({"echo": hook}));
    let sent = tested(&app, &slack, &hook).await.expect(200);
    assert_eq!(sent["status"], "accepted");
    assert_eq!(sent["response"]["body"]["echo"], "[REDACTED]");
    for (path, to) in [(&slack, "not a url"), (&path, " ")] {
        assert_eq!(tested(&app, path, to).await.status, 422);
    }
    assert_eq!(server.calls().len(), 3);
    let audit = app
        .values("select to_jsonb(a) from audit_logs a where action = 'integration.tested'")
        .await;
    assert_eq!(audit.len(), 3);
    assert!(!json!(audit).to_string().contains("15550001"));
}

#[tokio::test]
async fn a_test_stays_within_the_limits_of_the_workspace() {
    let (app, server) = Fixture::with_server().await;
    let path = sms(&app).await;
    app.sql("update sending_policies set per_minute_limit = 1")
        .await;
    app.sql("insert into sending_usage(org_id, minute, recipients) select org_id, date_trunc('minute', now()) + make_interval(mins => n), 1 from sending_policies, generate_series(0, 2) n")
        .await;
    let fast = tested(&app, &path, "+15550001").await;
    assert!(fast.headers.contains_key("retry-after"));
    assert_eq!(fast.expect(429)["name"], "rate_limit_exceeded");
    app.sql("update sending_policies set per_minute_limit = 100, daily_limit = 3")
        .await;
    let spent = tested(&app, &path, "+15550001").await;
    assert_eq!(spent.expect(429)["name"], "daily_quota_exceeded");
    app.sql("update sending_policies set daily_limit = 1000, state = 'suspended'")
        .await;
    let paused = tested(&app, &path, "+15550001").await;
    assert_eq!(paused.expect(403)["name"], "sending_not_approved");
    assert_eq!(app.count(USED).await, 3);
    assert_eq!(server.calls().len(), 0);
}

#[tokio::test]
async fn an_email_test_is_a_real_email() {
    let app = Fixture::new().await;
    app.sql("insert into environment_settings(org_id, environment_id, delivery_mode) select org_id, id, 'live' from environments").await;
    let mail = app
        .integration("email", "smtp", json!({"from": "Acme <hi@example.com>"}))
        .await;
    let mail = format!("/integrations/{}", text(&mail, "id"));
    let refused = tested(&app, &mail, "ada@example.org").await;
    assert_eq!(refused.expect(403)["name"], "route_required");
    app.sql("update sending_policies set state = 'suspended'")
        .await;
    let paused = tested(&app, &mail, "ada@example.org").await;
    assert_eq!(paused.expect(403)["name"], "sending_not_approved");
    assert_eq!(app.count("select count(*) from messages").await, 0);
    app.sql("update environment_settings set delivery_mode = 'capture'")
        .await;
    let sent = tested(&app, &mail, "ada@example.org").await.expect(200);
    assert_eq!(sent["status"], "queued");
    assert_eq!(sent["message_id"], Value::Null);
    let emails = app.values("select to_jsonb(id) from messages").await;
    assert_eq!(emails, [sent["email_id"].clone()]);
    assert_eq!(app.emails().await[0]["to"], json!(["ada@example.org"]));
    assert_eq!(tested(&app, &mail, "nobody").await.status, 422);
    let inbox =
        json!({"identifier": "inbox", "name": "Inbox", "provider": "flare", "channel": "in_app"});
    let inbox = app.post("/v1/integrations", inbox).await;
    let inbox = format!("/integrations/{}", text(&inbox, "id"));
    assert_eq!(tested(&app, &inbox, "ada").await.status, 422);
}

#[tokio::test]
async fn an_address_that_cannot_be_right_never_reaches_the_provider() {
    let (app, server) = Fixture::with_server().await;
    let texts = sms(&app).await;
    let apple = json!({"privateKey": "x", "keyId": "K", "teamId": "T", "bundleId": "com.acme.app"});
    let mut paths = vec![(texts.clone(), "twilio")];
    for (channel, provider, credentials) in [
        ("sms", "plivo", account()),
        ("push", "apns", apple),
        ("chat", "slack", json!({})),
        ("chat", "discord", json!({})),
        ("email", "smtp", json!({"from": "hi@example.com"})),
    ] {
        let created = app.integration(channel, provider, credentials).await;
        paths.push((format!("/integrations/{}", text(&created, "id")), provider));
    }
    for (path, provider) in &paths {
        let refused = tested(&app, path, "hello").await.expect(422);
        assert_eq!(refused["name"], "validation_error", "{provider}");
        assert!(text(&refused, "message").contains("`to`"), "{provider}");
        assert!(text(&refused, "hint").contains("Use"), "{provider}");
    }
    assert_eq!(server.calls().len(), 0);
    assert_eq!(app.count(USED).await, 0);
    let audit = "select count(*) from audit_logs where action = 'integration.tested'";
    assert_eq!(app.count(audit).await, 0);

    let body = json!({"to": "+15550001"});
    let path = format!("{texts}/test");
    let reader = app.read_only_key().await;
    let refused = app.as_key(&reader, "POST", &path, body.clone()).await;
    assert_eq!(refused.status, 403);
    let foreign = app.foreign_key().await;
    let missing = app.as_key(&foreign, "POST", &path, body).await;
    assert_eq!(missing.status, 404);
    assert_eq!(server.calls().len(), 0);
}

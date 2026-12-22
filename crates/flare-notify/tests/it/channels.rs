use crate::support::{Fixture, find, step, text};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

fn account(from: &str) -> Value {
    json!({"accountSid": "AC1", "token": "secret", "from": from})
}

#[tokio::test]
async fn twilio_and_plivo_send_sms() {
    let (app, server) = Fixture::with_server().await;
    app.integration("sms", "twilio", account("+15550009")).await;
    server.answers(201, json!({"sid": "SM1"}));
    let sms = || step("sms", "sms", json!({"body": "Code {{payload.code}}"}));
    let run = app.once(vec![sms()], json!({"code": 42})).await;
    assert_eq!(run["status"], "completed", "{run}");
    let output = &find(&run, "sms")["output"];
    assert_eq!(output["provider"], "twilio");
    assert_eq!(output["messages"][0]["message_id"], "SM1");
    let call = &server.calls()[0];
    assert_eq!(call.path, "/2010-04-01/Accounts/AC1/Messages.json");
    assert_eq!(call.body, "To=%2B15550001&From=%2B15550009&Body=Code+42");
    let expected = format!("Basic {}", STANDARD.encode("AC1:secret"));
    assert_eq!(call.header("authorization"), expected);
    app.sql("delete from integrations").await;
    app.integration("sms", "plivo", account("Acme")).await;
    server.answers(202, json!({"message_uuid": ["PL1"]}));
    app.trigger("once", json!("ada"), json!({"code": 43})).await;
    app.settle().await;
    let run = app.detail(&app.runs("once").await[1]).await;
    assert_eq!(
        find(&run, "sms")["output"]["messages"][0]["message_id"],
        "PL1"
    );
    let call = &server.calls()[1];
    assert_eq!(call.path, "/v1/Account/AC1/Message/");
    assert_eq!(
        call.json(),
        json!({"src": "Acme", "dst": "+15550001", "text": "Code 43"})
    );
}

#[tokio::test]
async fn apple_push_reaches_each_device_with_a_signed_token() {
    let (app, server) = Fixture::with_server().await;
    let pair = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let credentials = json!({"privateKey": pair.serialize_pem(), "keyId": "KEY1", "teamId": "TEAM1", "bundleId": "com.acme.app"});
    app.integration("push", "apns", credentials).await;
    let profile =
        json!({"subscriberId": "ada", "data": {"apns": {"deviceTokens": ["aa11", "bb22"]}}});
    app.post("/v1/subscribers", profile).await;
    let push = step(
        "push",
        "push",
        json!({"subject": "Hi", "body": "Open me", "data": {"order": 7}}),
    );
    app.workflow("push", vec![push]).await;
    server.answers(200, json!({}));
    server.answers(410, json!({"reason": "Unregistered"}));
    app.trigger("push", json!("ada"), json!({})).await;
    app.settle().await;
    let run = app.run("push").await;
    assert_eq!(run["status"], "completed", "{run}");
    let output = &find(&run, "push")["output"];
    assert_eq!(output["messages"][0]["message_id"], "apple-message");
    assert_eq!(output["refused"], 1);
    assert_eq!(output["partial"], true);
    let calls = server.calls();
    assert_eq!(calls[0].path, "/3/device/aa11");
    assert_eq!(calls[1].path, "/3/device/bb22");
    assert_eq!(calls[0].header("apns-topic"), "com.acme.app");
    assert_ne!(calls[0].header("apns-id"), calls[1].header("apns-id"));
    assert_eq!(
        calls[0].json(),
        json!({"aps": {"alert": {"title": "Hi", "body": "Open me"}, "sound": "default"}, "order": 7})
    );
    let token = calls[0]
        .header("authorization")
        .trim_start_matches("bearer ");
    let key = jsonwebtoken::DecodingKey::from_ec_der(pair.public_key_raw());
    let mut validation = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::ES256);
    validation.required_spec_claims.clear();
    let claims = jsonwebtoken::decode::<Value>(token, &key, &validation).unwrap();
    assert_eq!(claims.claims["iss"], "TEAM1");
    assert_eq!(claims.header.kid.as_deref(), Some("KEY1"));
}

#[tokio::test]
async fn slack_and_discord_post_to_a_webhook() {
    let (app, server) = Fixture::with_server().await;
    let slack = json!({"webhookUrl": format!("{}/slack", server.url)});
    app.integration("chat", "slack", slack).await;
    let chat = step("chat", "chat", json!({"body": "Hello @everyone"}));
    let run = app.once(vec![chat], json!({})).await;
    assert_eq!(run["status"], "completed", "{run}");
    assert_eq!(server.calls()[0].path, "/slack");
    assert_eq!(server.calls()[0].json(), json!({"text": "Hello @everyone"}));
    app.sql("delete from integrations").await;
    app.integration("chat", "discord", json!({})).await;
    let own = json!({"subscriberId": "ada", "data": {"discord": {"webhookUrl": format!("{}/discord", server.url)}}});
    app.trigger("once", own, json!({})).await;
    app.settle().await;
    let call = &server.calls()[1];
    assert_eq!(call.path, "/discord?wait=true");
    assert_eq!(
        call.json(),
        json!({"content": "Hello @everyone", "allowed_mentions": {"parse": []}})
    );
}

#[tokio::test]
async fn a_refused_or_impossible_message_is_explained() {
    let (app, server) = Fixture::with_server().await;
    let sms = || step("sms", "sms", json!({"body": "Hi"}));
    let run = app.once(vec![sms()], json!({})).await;
    assert_eq!(run["status_reason"], "integration_missing");
    app.integration("sms", "twilio", account("+15550009")).await;
    server.answers(400, json!({"message": "Invalid number"}));
    app.workflow("refused", vec![sms()]).await;
    app.trigger("refused", json!("ada"), json!({})).await;
    app.settle().await;
    let run = app.run("refused").await;
    assert_eq!(run["status_reason"], "provider_refused");
    let answer = &find(&run, "sms")["output"]["response"];
    assert_eq!(answer["body"]["message"], "Invalid number");
    app.workflow("nobody", vec![sms()]).await;
    app.trigger("nobody", json!("grace"), json!({})).await;
    app.settle().await;
    let run = app.run("nobody").await;
    assert_eq!(find(&run, "sms")["output"]["reason"], "no_phone_number");
    assert_eq!(server.calls().len(), 1);
}

#[tokio::test]
async fn a_busy_provider_is_asked_again() {
    let (app, server) = Fixture::with_server().await;
    app.integration("sms", "twilio", account("MG123")).await;
    server.answers(429, json!({}));
    server.answers(201, json!({"sid": "SM2"}));
    let run = app
        .once(vec![step("sms", "sms", json!({"body": "Hi"}))], json!({}))
        .await;
    assert_eq!(run["status"], "running");
    app.wake().await;
    let run = app.run("once").await;
    assert_eq!(run["status"], "completed");
    assert_eq!(server.calls().len(), 2);
    assert!(server.calls()[0].body.contains("MessagingServiceSid=MG123"));
}

#[tokio::test]
async fn the_first_fitting_integration_is_used() {
    let (app, server) = Fixture::with_server().await;
    for (identifier, priority, conditions) in [
        (
            "europe",
            0,
            json!({"==": [{"var": "payload.region"}, "eu"]}),
        ),
        ("world", 5, Value::Null),
    ] {
        let mut credentials = account("+1");
        credentials["accountSid"] = json!(identifier);
        let body = json!({"identifier": identifier, "name": identifier, "provider": "twilio", "channel": "sms",
            "credentials": credentials, "priority": priority, "conditions": conditions});
        app.post("/v1/integrations", body).await;
    }
    app.subscriber("ada").await;
    app.workflow("code", vec![step("sms", "sms", json!({"body": "Hi"}))])
        .await;
    for region in ["eu", "us"] {
        app.trigger("code", json!("ada"), json!({"region": region}))
            .await;
        app.settle().await;
    }
    let used: Vec<String> = server.calls().into_iter().map(|call| call.path).collect();
    assert!(
        used[0].contains("europe") && used[1].contains("world"),
        "{used:?}"
    );
    let run = app.detail(&app.runs("code").await[0]).await;
    assert_eq!(text(&find(&run, "sms")["output"], "integration"), "europe");
}

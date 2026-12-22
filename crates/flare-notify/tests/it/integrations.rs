use crate::support::{Fixture, text};
use serde_json::{Value, json};

fn twilio(identifier: &str) -> Value {
    json!({"identifier": identifier, "name": "SMS", "provider": "twilio", "channel": "sms",
        "credentials": {"accountSid": "AC1", "token": "secret", "from": "+1"}})
}

#[tokio::test]
async fn an_integration_keeps_its_credentials_secret() {
    let app = Fixture::new().await;
    let created = app.post("/v1/integrations", twilio("sms-main")).await;
    assert_eq!(created["active"], true);
    assert_eq!(created["is_primary"], false);
    let listed = app.request("GET", "/v1/integrations", Value::Null).await;
    assert!(!String::from_utf8_lossy(&listed.bytes).contains("secret"));
    let row = &listed.expect(200)["data"][0];
    assert_eq!(row["identifier"], "sms-main");
    assert_eq!(row["conditions"], Value::Null);
    let stored = app
        .values("select to_jsonb(credential_cipher) from integrations")
        .await;
    assert!(!stored[0].to_string().contains("secret"));
    let path = format!("/v1/integrations/{}", text(&created, "id"));
    let changed = app
        .request(
            "PUT",
            &path,
            json!({"active": true, "primary": true, "priority": 3}),
        )
        .await
        .expect(200);
    assert_eq!(changed["primary"], true);
    let gone = app.request("DELETE", &path, Value::Null).await.expect(200);
    assert_eq!(gone["deleted"], true);
    assert_eq!(app.request("DELETE", &path, Value::Null).await.status, 404);
    assert_eq!(
        app.request("PUT", &path, json!({"active": true}))
            .await
            .status,
        404
    );
    let audit = app
        .values("select to_jsonb(action) from audit_logs where action like 'integration.%' order by created_at")
        .await;
    assert_eq!(
        audit,
        [
            "integration.created",
            "integration.updated",
            "integration.deleted"
        ]
    );
}

#[tokio::test]
async fn one_integration_leads_each_channel() {
    let app = Fixture::new().await;
    let mut first = twilio("first");
    first["primary"] = json!(true);
    let mut second = twilio("second");
    second["primary"] = json!(true);
    app.post("/v1/integrations", first).await;
    app.post("/v1/integrations", second).await;
    let leaders = app
        .values("select to_jsonb(identifier) from integrations where is_primary")
        .await;
    assert_eq!(leaders, ["second"]);
}

#[tokio::test]
async fn the_email_relay_has_a_key_that_ends_with_it() {
    let app = Fixture::new().await;
    let created = app
        .integration("email", "smtp", json!({"from": "Acme <hi@example.com>"}))
        .await;
    let live = "select count(*) from api_keys where name = 'SMTP smtp' and permission = 'sending_access' and revoked_at is null";
    assert_eq!(app.count(live).await, 1);
    let path = format!("/v1/integrations/{}", text(&created, "id"));
    app.request("DELETE", &path, Value::Null).await.expect(200);
    assert_eq!(app.count(live).await, 0);
}

#[tokio::test]
async fn wrong_integrations_are_refused() {
    let app = Fixture::new().await;
    app.post("/v1/integrations", twilio("sms-main")).await;
    let inbox =
        json!({"identifier": "inbox", "name": "Inbox", "provider": "flare", "channel": "in_app"});
    app.post("/v1/integrations", inbox.clone()).await;
    let mut other_inbox = inbox;
    other_inbox["identifier"] = json!("inbox-two");
    let with = |field: &str, value: Value| {
        let mut body = twilio("other");
        body[field] = value;
        body
    };
    let mut asleep = with("active", json!(false));
    asleep["primary"] = json!(true);
    for (body, status) in [
        (json!({}), 400),
        (twilio("sms-main"), 409),
        (other_inbox, 409),
        (asleep, 400),
        (with("provider", json!("pigeon")), 400),
        (with("channel", json!("fax")), 400),
        (with("channel", json!("email")), 400),
        (with("credentials", json!({"accountSid": "AC1"})), 400),
        (with("conditions", json!({"nope": []})), 400),
        (with("priority", json!(101)), 400),
        (with("identifier", json!("X")), 400),
    ] {
        let answer = app.request("POST", "/v1/integrations", body.clone()).await;
        assert_eq!(answer.status, status, "{body}: {}", answer.json);
    }
    assert_eq!(app.count("select count(*) from integrations").await, 2);
}

#[tokio::test]
async fn the_catalogue_names_only_what_flare_can_send_through() {
    let app = Fixture::new().await;
    let catalogue = app.get("/v1/integrations/catalog").await;
    let ids = |channel: &str| -> Vec<String> {
        catalogue["channels"][channel]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| text(entry, "id").to_owned())
            .collect()
    };
    assert_eq!(ids("sms"), ["twilio", "plivo"]);
    assert_eq!(ids("push"), ["apns"]);
    assert_eq!(ids("chat"), ["slack", "discord"]);
    assert_eq!(ids("email"), ["smtp"]);
    let apple = &catalogue["channels"]["push"][0];
    assert_eq!(
        apple["credentials"],
        json!(["privateKey", "keyId", "teamId", "bundleId"])
    );
    assert_eq!(apple["optional"], json!(["sandbox"]));
    assert_eq!(
        catalogue["channels"]["chat"][0]["optional"],
        json!(["webhookUrl"])
    );
    assert_eq!(catalogue["channels"]["sms"][0]["optional"], json!([]));
}

#[tokio::test]
async fn the_list_names_the_credentials_that_are_set_and_nothing_more() {
    let app = Fixture::new().await;
    let hook = "https://hooks.slack.com/services/T1/B1/private-part";
    app.integration("chat", "slack", json!({"webhookUrl": hook}))
        .await;
    app.integration("chat", "discord", json!({"webhookUrl": ""}))
        .await;
    app.integration("email", "smtp", json!({"from": "hi@example.com"}))
        .await;
    app.post("/v1/integrations", twilio("sms-main")).await;
    let reader = app.read_only_key().await;
    let listed = app
        .as_key(&reader, "GET", "/v1/integrations", Value::Null)
        .await;
    let shown = String::from_utf8_lossy(&listed.bytes).into_owned();
    for hidden in [
        "private-part",
        "secret",
        "AC1",
        "flare-smtp-relay",
        "cipher",
    ] {
        assert!(!shown.contains(hidden), "{hidden} in {shown}");
    }
    let listed = listed.expect(200);
    let names = |provider: &str| {
        let rows = listed["data"].as_array().unwrap();
        let row = rows.iter().find(|row| row["provider"] == provider);
        row.unwrap()["credentials"].clone()
    };
    assert_eq!(names("slack"), json!(["webhookUrl"]));
    assert_eq!(names("discord"), json!([]));
    assert_eq!(names("smtp"), json!(["from"]));
    assert_eq!(names("twilio"), json!(["accountSid", "token", "from"]));
    app.sql("update integrations set credential_cipher = 'broken' where provider = 'slack'")
        .await;
    let listed = app.get("/v1/integrations").await;
    let rows = listed["data"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    let slack = rows.iter().find(|row| row["provider"] == "slack").unwrap();
    assert_eq!(slack["credentials"], Value::Null);
    let foreign = app.foreign_key().await;
    let other = app
        .as_key(&foreign, "GET", "/v1/integrations", Value::Null)
        .await;
    assert_eq!(other.expect(200)["data"], json!([]));
}

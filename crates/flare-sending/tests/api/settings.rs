use crate::shared::{Api, email};
use serde_json::{Value, json};

const SETTINGS: &str = "/settings";

async fn change(api: &Api, body: Value, status: u16) -> Value {
    api.call("PATCH", SETTINGS, Some(body)).await.expect(status)
}

fn without(fields: &[&str]) -> Value {
    let mut request = email(json!({}));
    for field in fields {
        request.as_object_mut().unwrap().remove(*field);
    }
    request
}

async fn sent(api: &Api, path: &str, body: Value, status: u16) -> Value {
    let answer = api.post(path, body, status).await;
    let id = answer["id"].as_str().or(answer["data"][0]["id"].as_str());
    api.get(&format!("/emails/{}", id.unwrap())).await
}

#[tokio::test]
async fn a_default_sender_is_used_when_an_email_names_none() {
    let api = Api::new().await;
    let nobody = api.post("/emails", without(&["from"]), 422).await;
    assert_eq!(nobody["message"], "Missing `from` field.");
    let changed = change(
        &api,
        json!({"default_from": "Acme <hello@example.com>", "default_reply_to": "help@elsewhere.org"}),
        200,
    )
    .await;
    assert_eq!(changed["default_from"], "Acme <hello@example.com>");

    let one = sent(&api, "/emails", without(&["from"]), 200).await;
    assert_eq!(one["from"], "Acme <hello@example.com>");
    assert_eq!(one["reply_to"], json!(["help@elsewhere.org"]));
    let batch = json!([without(&["from"])]);
    let one = sent(&api, "/emails/batch", batch, 200).await;
    assert_eq!(one["from"], "Acme <hello@example.com>");
    let one = sent(&api, "/v1/emails", without(&["from"]), 201).await;
    assert_eq!(one["from"], "Acme <hello@example.com>");
    let checked = api.post("/emails/check", without(&["from"]), 200).await;
    assert_eq!(checked["object"], "email_check");

    let written = email(json!({"reply_to": "ada@example.net"}));
    let one = sent(&api, "/emails", written, 200).await;
    assert_eq!(one["from"], "Acme <team@example.com>");
    assert_eq!(one["reply_to"], json!(["ada@example.net"]));

    let other = api.stranger().await;
    api.call_as(&other.key, "POST", "/emails", Some(without(&["from"])))
        .await
        .expect(422);
    change(&api, json!({"default_from": null}), 200).await;
    api.post("/emails", without(&["from"]), 422).await;
}

#[tokio::test]
async fn a_template_without_a_sender_uses_the_default() {
    let api = Api::new().await;
    api.execute(
        "with made as (insert into email_templates(org_id, environment_id, name, identifier)
            select org_id, environment_id, 'Plain', 'plain' from domains returning id, org_id, environment_id)
         insert into template_versions(org_id, environment_id, template_id, version, subject, html, design, variables)
            select org_id, environment_id, id, 1, 'Hello', '<p>Hi</p>', '{}', '{}' from made",
    )
    .await;
    let request = json!({"to": "ada@example.org", "template": {"id": "plain"}});
    let refused = api.post("/emails", request.clone(), 422).await;
    assert_eq!(refused["message"], "Missing `from` field.");
    change(&api, json!({"default_from": "hello@example.com"}), 200).await;
    let one = sent(&api, "/emails", request, 200).await;
    assert_eq!(one["from"], "hello@example.com");
}

#[tokio::test]
async fn a_default_sender_follows_the_rules_of_a_written_one() {
    let api = Api::new().await;
    change(&api, json!({"delivery_mode": "live"}), 200).await;
    let refused = change(&api, json!({"default_from": "hello@unknown.example"}), 422).await;
    assert_eq!(
        refused["message"],
        "The `unknown.example` domain is not verified."
    );
    for body in [
        json!({"default_from": "nobody"}),
        json!({"default_reply_to": "nobody"}),
        json!({"default_from": format!("{} <hello@example.com>", "x".repeat(320))}),
        json!({"log_retention_days": 0}),
        json!({"log_retention_days": 31}),
        json!({"log_bodies": "no"}),
    ] {
        change(&api, body, 422).await;
    }
    let kept = api.get(SETTINGS).await;
    assert_eq!(kept["default_from"], Value::Null);
    let changed = change(
        &api,
        json!({"log_bodies": false, "log_retention_days": 7}),
        200,
    )
    .await;
    assert_eq!(changed["delivery_mode"], "live");
    assert_eq!(changed["log_bodies"], false);
    assert_eq!(changed["log_retention_days"], 7);
    let viewer = api.viewer().await;
    api.call_as(&viewer, "GET", SETTINGS, None)
        .await
        .expect(200);
    api.call_as(
        &viewer,
        "PATCH",
        SETTINGS,
        Some(json!({"log_bodies": true})),
    )
    .await
    .expect(403);
}

#[tokio::test]
async fn settings_hold_the_facts_a_developer_copies() {
    let api = Api::with_env(&[
        ("SUBMISSION_SMTP_PORT", "2587"),
        ("MAIL_HELO_NAME", "smtp.example.com"),
        ("FLARE_REGION", "eu-london"),
    ])
    .await;
    let settings = api.get(SETTINGS).await;
    let config = &api.test.app.config;
    assert_eq!(settings["api"]["url"], config.public_api_url.as_str());
    assert_eq!(settings["api"]["region"], "eu-london");
    assert_eq!(settings["api"]["requests_per_second"], config.rate_limit);
    assert_eq!(settings["smtp"]["host"], "smtp.example.com");
    assert_eq!(settings["smtp"]["port"], 2587);
    assert_eq!(settings["smtp"]["tls"], "none");
    assert_eq!(settings["environment"]["name"], "Development");
    assert_eq!(settings["environment"]["production"], false);
    assert_eq!(settings["organization"]["id"], api.test.org_id.to_string());
    assert_eq!(settings["webhooks"]["secret_prefix"], "whsec_");
    let text = settings.to_string();
    for secret in [&config.jwt_secret, &config.encryption_key] {
        assert!(!text.contains(secret.as_str()));
    }
    let plain = Api::new().await;
    assert_eq!(plain.get(SETTINGS).await["smtp"], Value::Null);
}

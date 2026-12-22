use crate::shared::Api;
use serde_json::{Value, json};

const ROUTE: &str = "/v1/environments";

fn names(listed: &Value) -> Vec<(&str, &str)> {
    listed
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["id"].as_str().unwrap(), row["name"].as_str().unwrap()))
        .collect()
}

#[tokio::test]
async fn both_environments_are_listed_by_name() {
    let api = Api::new().await;
    let (development, production) = (
        api.test.development.to_string(),
        api.test.production.to_string(),
    );
    let expected = [
        (development.as_str(), "Development"),
        (production.as_str(), "Production"),
    ];
    let listed = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(names(&listed), expected);
    let by_key = api.call("GET", ROUTE, None).await.expect(200);
    assert_eq!(names(&by_key), expected);
    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "GET", ROUTE, None, &[])
        .await
        .expect(200);
    let (_, sending) = api
        .test
        .create_key(api.test.tenant(), "sending_access", None)
        .await;
    api.call_as(&sending, "GET", ROUTE, None).await.expect(403);
}

#[tokio::test]
async fn each_environment_says_how_it_is_used() {
    let api = Api::new().await;
    let before = api.call_as_session("GET", ROUTE, None).await.expect(200);
    api.execute(&format!(
        "insert into environment_settings (org_id, environment_id, delivery_mode, redirect_to)
         values ('{}', '{}', 'redirect', 'team@example.com')",
        api.test.org_id, api.test.production,
    ))
    .await;
    api.execute(&format!(
        "insert into domains (org_id, environment_id, name, status,
           dkim_selector, dkim_public, dkim_private_cipher)
         values ('{org}', '{production}', 'mail.example.com', 'verified', 'flare', '', ''),
           ('{org}', '{production}', 'new.example.com', 'pending', 'flare', '', '')",
        org = api.test.org_id,
        production = api.test.production,
    ))
    .await;
    let (key, _) = api
        .test
        .create_key(api.test.tenant(), "full_access", None)
        .await;
    let after = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(after[1]["delivery_mode"], "redirect");
    assert_eq!(after[1]["redirect_to"], "team@example.com");
    assert_eq!(after[1]["verified_domains"], 1);
    assert_eq!(after[1]["counts"]["domains"], 2);
    assert_eq!(after[1]["counts"]["contacts"], 0);
    assert_eq!(after[1]["log_bodies"], true);
    assert_eq!(after[0]["verified_domains"], before[0]["verified_domains"]);
    let keys = |listed: &Value| listed[0]["active_api_keys"].as_i64().unwrap();
    assert_eq!(keys(&after), keys(&before) + 1);
    api.execute(&format!(
        "update api_keys set expires_at = now() - interval '1 minute' where id = '{key}'"
    ))
    .await;
    let expired = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(keys(&expired), keys(&before));
}

#[tokio::test]
async fn a_key_learns_nothing_about_the_other_environment() {
    let api = Api::new().await;
    let listed = api.call("GET", ROUTE, None).await.expect(200);
    assert!(listed[0]["delivery_mode"].is_string());
    assert_eq!(
        listed[1],
        json!({"id": api.test.production, "name": "Production", "production": true})
    );
}

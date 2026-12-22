use crate::shared::Api;
use serde_json::{Value, json};

const ROUTE: &str = "/v1/environments";

fn secret() -> String {
    format!("whsec_{}", "a".repeat(44))
}

#[tokio::test]
async fn settings_are_stored_encrypted_and_only_shown_as_configured() {
    let api = Api::new().await;
    let id = api.test.production;
    let target = format!("{ROUTE}/{id}");
    let body = json!({
        "novu_api_key": "novu-key", "novu_webhook_secret": secret(),
        "novu_application_id": "app", "bridge_url": "https://bridge.example.com/x",
    });
    let updated = api
        .call_as_session("PATCH", &target, Some(body))
        .await
        .expect(200);
    assert_eq!(updated, json!({"id": id, "updated": true}));
    let listed = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(
        listed,
        json!([
            {"id": api.test.development, "name": "Development", "novu_configured": false,
                "novu_application_id": null, "bridge_url": null, "novu_webhook_configured": false},
            {"id": id, "name": "Production", "novu_configured": true,
                "novu_application_id": "app", "bridge_url": "https://bridge.example.com/x", "novu_webhook_configured": true},
        ])
    );
    let (key, webhook): (String, String) = sqlx::query_as(
        "select novu_key_cipher, novu_webhook_secret_cipher from environments where id = $1",
    )
    .bind(id)
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    let scope = format!("{}/{id}", api.test.org_id);
    let cipher = &api.test.app.cipher;
    assert_eq!(cipher.decrypt(&key, &scope).unwrap(), "novu-key");
    assert_eq!(
        cipher
            .decrypt(&webhook, &format!("{scope}/novu-webhook"))
            .unwrap(),
        secret()
    );
    api.call_as_session("PATCH", &target, Some(json!({"bridge_url": null})))
        .await
        .expect(200);
    let listed = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(
        (&listed[1]["bridge_url"], &listed[1]["novu_configured"]),
        (&Value::Null, &json!(true))
    );
    assert_eq!(
        api.actions().await,
        ["environment.updated", "environment.updated"]
    );
}

#[tokio::test]
async fn refused_changes() {
    let api = Api::new().await;
    let target = format!("{ROUTE}/{}", api.test.development);
    for invalid in [
        json!({"novu_api_key": ""}),
        json!({"novu_webhook_secret": "whsec_short"}),
        json!({"novu_webhook_secret": format!("whsec_{}", "-".repeat(44))}),
        json!({"bridge_url": "ftp://example.com"}),
        json!({"bridge_url": "nope"}),
        json!({"name": "Staging"}),
    ] {
        api.call_as_session("PATCH", &target, Some(invalid))
            .await
            .expect(400);
    }
    let body = Some(json!({"novu_application_id": "app"}));
    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "PATCH", &target, body.clone(), &[])
        .await
        .expect(403);
    api.call_in(&viewer, "GET", ROUTE, None, &[])
        .await
        .expect(200);
    api.call("PATCH", &target, body.clone()).await.expect(403);
    api.call("GET", ROUTE, None).await.expect(200);
    let (_, sending) = api
        .test
        .create_key(api.test.tenant(), "sending_access", None)
        .await;
    api.call_as(&sending, "GET", ROUTE, None).await.expect(403);
    let stranger = api.stranger().await;
    let foreign = format!("{ROUTE}/{}", stranger.tenant.environment_id);
    api.call_as_session("PATCH", &foreign, body)
        .await
        .expect(404);
}

use crate::shared::{Api, email, ids};
use serde_json::{Value, json};

const CREATE: &str = "/api-keys";

async fn created(api: &Api, body: Value) -> Value {
    api.call_as_session("POST", CREATE, Some(body))
        .await
        .expect(201)
}

fn token(key: &Value) -> &str {
    key["token"].as_str().unwrap()
}

fn path(key: &Value) -> String {
    format!("/api-keys/{}", key["id"].as_str().unwrap())
}

#[tokio::test]
async fn a_token_is_shown_once_and_works_until_it_is_revoked() {
    let api = Api::new().await;
    let key = created(
        &api,
        json!({"name": "CI", "permission": "sending_access", "domain_id": api.test.domain_id}),
    )
    .await;
    assert!(token(&key).starts_with(key["prefix"].as_str().unwrap()));
    api.call_as(token(&key), "POST", "/emails", Some(email(json!({}))))
        .await
        .expect(200);
    let listed = api.call_as_session("GET", CREATE, None).await.expect(200);
    let row = listed["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == key["id"])
        .unwrap();
    assert_eq!(row["name"], "CI");
    assert!(row.get("token").is_none() && row.get("token_hash").is_none());
    let updated = api
        .call_as_session(
            "PATCH",
            &path(&key),
            Some(json!({"name": "Builds", "rate_limit": 5})),
        )
        .await
        .expect(200);
    assert_eq!(updated["id"], key["id"]);
    let shown = api
        .call_as_session("GET", &path(&key), None)
        .await
        .expect(200);
    assert_eq!(
        (&shown["name"], &shown["rate_limit"]),
        (&json!("Builds"), &json!(5))
    );
    api.call_as_session("DELETE", &path(&key), None)
        .await
        .expect(200);
    api.call_as(token(&key), "POST", "/emails", Some(email(json!({}))))
        .await
        .expect(401);
    api.call_as_session("DELETE", &path(&key), None)
        .await
        .expect(404);
}

#[tokio::test]
async fn only_trusted_keys_manage_keys() {
    let api = Api::new().await;
    for (method, path) in [("GET", CREATE), ("POST", CREATE)] {
        let refused = api
            .call(method, path, Some(json!({"name": "x"})))
            .await
            .expect(403);
        assert!(refused["hint"].is_string(), "{refused}");
    }
    let manager = created(&api, json!({"name": "Terraform", "can_manage_keys": true})).await;
    let child = api
        .call_as(
            token(&manager),
            "POST",
            CREATE,
            Some(json!({"name": "App"})),
        )
        .await
        .expect(201);
    let refused = api
        .call_as(
            token(&manager),
            "POST",
            CREATE,
            Some(json!({"name": "Root", "can_manage_keys": true})),
        )
        .await
        .expect(403);
    assert_eq!(refused["name"], "invalid_permission");
    api.call_as(
        token(&manager),
        "POST",
        &format!("{}/rotate", path(&manager)),
        Some(json!({})),
    )
    .await
    .expect(403);
    let stranger = api.stranger().await;
    sqlx::query("update api_keys set can_manage_keys = true where org_id = $1")
        .bind(stranger.tenant.org_id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let foreign = api
        .call_as(&stranger.key, "GET", CREATE, None)
        .await
        .expect(200);
    assert_eq!(ids(&foreign).len(), 1);
    for (method, path) in [
        ("GET", path(&child)),
        ("DELETE", path(&child)),
        ("POST", format!("{}/rotate", path(&child))),
    ] {
        api.call_as(&stranger.key, method, &path, Some(json!({})))
            .await
            .expect(404);
    }
    for invalid in [
        json!({"name": ""}),
        json!({"name": "x", "permission": "admin"}),
        json!({"name": "x", "rate_limit": 0}),
        json!({"name": "x", "rate_limit": 101}),
        json!({"name": "x", "rate_burst": 10_000}),
        json!({"name": "x", "expires_at": "2020-01-01T00:00:00Z"}),
        json!({"name": "x", "domain_id": api.test.domain_id}),
        json!({"name": "x", "permission": "sending_access", "can_manage_keys": true}),
    ] {
        let refused = api
            .call_as_session("POST", CREATE, Some(invalid.clone()))
            .await;
        assert_eq!(refused.status.as_u16(), 422, "{invalid}");
    }
    api.call_as_session(
        "POST",
        CREATE,
        Some(json!({"name": "x", "permission": "sending_access", "domain_id": stranger.domain_id})),
    )
    .await
    .expect(404);
}

#[tokio::test]
async fn rotation_overlaps_and_then_the_old_key_expires() {
    let api = Api::new().await;
    let key = created(&api, json!({"name": "App"})).await;
    let rotate = format!("{}/rotate", path(&key));
    let rotated = api
        .call_as_session("POST", &rotate, Some(json!({"overlap": "1h"})))
        .await
        .expect(201);
    assert_eq!(rotated["name"], "App");
    assert_eq!(rotated["previous"]["id"], key["id"]);
    for token in [token(&key), token(&rotated)] {
        api.call_as(token, "GET", "/emails", None).await.expect(200);
    }
    let again = api
        .call_as_session("POST", &rotate, Some(json!({})))
        .await
        .expect(409);
    assert_eq!(again["name"], "api_key_already_rotated");
    api.execute("update api_keys set expires_at = now() - interval '1 second' where replaced_by is not null").await;
    api.call_as(token(&key), "GET", "/emails", None)
        .await
        .expect(401);
    api.call_as(token(&rotated), "GET", "/emails", None)
        .await
        .expect(200);
    api.run_job("revoke-expired-keys").await;
    api.call_as_session("GET", &path(&key), None)
        .await
        .expect(404);
    api.call_as_session(
        "POST",
        &format!("{}/rotate", path(&rotated)),
        Some(json!({"overlap": "31 days"})),
    )
    .await
    .expect(422);
}

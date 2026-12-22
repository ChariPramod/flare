use crate::shared::{Api, PASSWORD};
use flare_identity::password;
use serde_json::{Value, json};
use uuid::Uuid;

#[tokio::test]
async fn it_describes_a_key() {
    let api = Api::with_env(&[("API_RATE_LIMIT", "7"), ("API_RATE_BURST", "9")]).await;
    let me = api.call("GET", "/me", None).await.expect(200);
    assert_eq!(
        (&me["object"], &me["type"], &me["permission"]),
        (&json!("identity"), &json!("api_key"), &json!("full_access"))
    );
    assert_eq!(me["api_key"]["id"], json!(api.test.key_id));
    assert_eq!(me["person"], Value::Null);
    assert_eq!(me["api_url"], json!(api.test.app.config.public_api_url));
    assert_eq!(me["organization"]["name"], "Acme");
    assert_eq!(me["environment"]["name"], "Development");
    assert_eq!(me["limits"]["requests"]["per_second"], 7);
    assert_eq!(me["limits"]["requests"]["remaining"], 8);
    assert_eq!(me["limits"]["emails"]["remaining"], 1_000_000);
    assert!(!me.to_string().contains(&api.test.key));
    for permission in ["sending_access", "read_only"] {
        let key = api
            .call_as_session(
                "POST",
                "/api-keys",
                Some(json!({"name": permission, "permission": permission})),
            )
            .await
            .expect(201);
        let me = api
            .call_as(key["token"].as_str().unwrap(), "GET", "/me", None)
            .await
            .expect(200);
        assert_eq!(me["permission"], permission);
    }
}

#[tokio::test]
async fn it_describes_a_person() {
    let api = Api::new().await;
    let viewer = api.as_role("viewer").await;
    let me = api
        .call_in(&viewer, "GET", "/me", None, &[])
        .await
        .expect(200);
    assert_eq!(
        (&me["type"], &me["permission"], &me["api_key"]),
        (&json!("person"), &json!("viewer"), &Value::Null)
    );
    assert!(me["person"]["email"].as_str().unwrap().contains('@'));
    assert!(me["person"].get("password_hash").is_none());
}

#[tokio::test]
async fn a_person_learns_whether_they_are_staff() {
    let staff = Uuid::new_v4();
    let api = Api::with_env(&[("FLARE_OPERATOR_USER_IDS", &staff.to_string())]).await;
    let hash = password::hash(PASSWORD).await.unwrap();
    api.execute(&format!(
        "insert into users(id, email, name, password_hash) values ('{staff}', 'staff@example.com', 'Sam', '{hash}')"
    ))
    .await;
    api.join(staff, api.test.org_id, "viewer").await;
    let login = json!({"email": "staff@example.com", "password": PASSWORD});
    let issued = api
        .public("POST", "/v1/auth/login", login)
        .await
        .expect(201);
    let session = api.session(&issued);
    let me = api
        .call_in(&session, "GET", "/v1/auth/me", None, &[])
        .await
        .expect(200);
    assert_eq!(
        (&me["user"]["id"], &me["user"]["staff"]),
        (&json!(staff), &json!(true))
    );
    let owner = api
        .call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
    assert_eq!(owner["user"]["staff"], false);
    let members = api
        .call_as_session("GET", "/v1/team", None)
        .await
        .expect(200);
    assert!(members.to_string().contains(&staff.to_string()));
    assert!(!members.to_string().contains("\"staff\""), "{members}");
    api.call("GET", "/v1/auth/me", None).await.expect(403);
}

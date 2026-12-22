use crate::shared::{Api, PASSWORD};
use serde_json::{Value, json};

async fn login(api: &Api) -> Value {
    api.with_headers(
        "POST",
        "/v1/auth/login",
        Some(json!({"email": "owner@example.com", "password": PASSWORD})),
        &[("authorization", ""), ("user-agent", "Firefox")],
    )
    .await
    .expect(201)
}

#[tokio::test]
async fn sessions_are_listed_and_signed_out_one_by_one() {
    let api = Api::with_password().await;
    let session = api.session(&login(&api).await);
    login(&api).await;
    let listed = api
        .call_in(&session, "GET", "/sessions?limit=2", None, &[])
        .await
        .expect(200);
    assert_eq!(listed["has_more"], true);
    let rows = listed["data"].as_array().unwrap();
    assert_eq!(
        (&rows[0]["current"], &rows[1]["current"]),
        (&json!(false), &json!(true))
    );
    assert_eq!(rows[1]["user_agent"], "Firefox");
    assert!(rows[1]["last_used_at"].is_string());
    let first = format!("/sessions/{}", rows[0]["id"].as_str().unwrap());
    api.call_in(&session, "DELETE", &first, None, &[])
        .await
        .expect(200);
    api.call_in(&session, "DELETE", &first, None, &[])
        .await
        .expect(404);
    let others = api
        .call_in(&session, "POST", "/sessions/revoke-others", None, &[])
        .await
        .expect(200);
    assert_eq!(others["revoked"], 1);
    let left = api
        .call_in(&session, "GET", "/sessions", None, &[])
        .await
        .expect(200);
    assert_eq!(left["data"].as_array().unwrap().len(), 1);
    api.call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(403);
    assert_eq!(api.actions().await, ["session.revoked", "session.revoked"]);
}

#[tokio::test]
async fn nobody_reaches_the_sessions_of_someone_else() {
    let api = Api::new().await;
    let viewer = api.as_role("viewer").await;
    let owner = format!("/sessions/{}", api.test.session_id);
    api.call_in(&viewer, "DELETE", &owner, None, &[])
        .await
        .expect(404);
    let own = api
        .call_in(&viewer, "GET", "/sessions", None, &[])
        .await
        .expect(200);
    assert_eq!(own["data"].as_array().unwrap().len(), 1);
    api.call_in(&viewer, "POST", "/sessions/revoke-others", None, &[])
        .await
        .expect(200);
    api.call_as_session("GET", "/sessions", None)
        .await
        .expect(200);
    for (method, path) in [
        ("GET", "/sessions"),
        ("DELETE", owner.as_str()),
        ("POST", "/sessions/revoke-others"),
    ] {
        api.call(method, path, None).await.expect(403);
    }
}

use axum::{Json, Router, routing::get};
use flare_core::{App, Principal, Sender, db, testing::TestApp};
use serde_json::json;

fn router(test: &TestApp) -> Router {
    test.authenticated(
        Router::<App>::new()
            .route(
                "/full",
                get(|principal: Principal| async move { Json(json!(principal.tenant)) })
                    .post(|_: Principal| async { "ok" }),
            )
            .route("/send", axum::routing::post(|_: Sender| async { "ok" })),
    )
}

#[tokio::test]
async fn keys_sessions_and_roles_are_enforced() {
    let test = TestApp::new().await;
    let router = router(&test);
    let tenant = test.call(&router, "GET", "/full", None).await.expect(200);
    assert_eq!(tenant["environment_id"], json!(test.development));

    let missing = test
        .call_with(&router, "GET", "/full", None, &[("authorization", "")])
        .await;
    assert_eq!(missing.status, 401);

    let (_, sending) = test
        .create_key(test.tenant(), "sending_access", Some(test.domain_id))
        .await;
    let sending = format!("Bearer {sending}");
    let sending = [("authorization", sending.as_str())];
    let refused = test
        .call_with(&router, "GET", "/full", None, &sending)
        .await;
    assert_eq!(refused.expect(401)["name"], "restricted_api_key");
    test.call_with(&router, "POST", "/send", None, &sending)
        .await
        .expect(200);

    let token = format!("Bearer {}", test.session_token());
    let org = test.org_id.to_string();
    let environment = test.production.to_string();
    let session = [
        ("authorization", token.as_str()),
        ("x-org-id", org.as_str()),
        ("x-environment-id", environment.as_str()),
    ];
    let tenant = test
        .call_with(&router, "GET", "/full", None, &session)
        .await
        .expect(200);
    assert_eq!(tenant["environment_id"], json!(test.production));
    sqlx::query("update memberships set role = 'viewer'")
        .execute(&test.app.db)
        .await
        .unwrap();
    test.call_with(&router, "GET", "/full", None, &session)
        .await
        .expect(200);
    test.call_with(&router, "POST", "/full", None, &session)
        .await
        .expect(403);
    sqlx::query("update sessions set revoked_at = now()")
        .execute(&test.app.db)
        .await
        .unwrap();
    test.call_with(&router, "GET", "/full", None, &session)
        .await
        .expect(401);
}

#[tokio::test]
async fn rate_limits_answer_with_headers() {
    let test = TestApp::with_env(&[("API_RATE_LIMIT", "1"), ("API_RATE_BURST", "2")]).await;
    let router = router(&test);
    for _ in 0..2 {
        test.call(&router, "GET", "/full", None).await.expect(200);
    }
    let limited = test.call(&router, "GET", "/full", None).await;
    assert!(limited.headers.contains_key("retry-after"));
    assert_eq!(limited.headers["ratelimit-remaining"], "0");
    assert_eq!(limited.expect(429)["name"], "rate_limit_exceeded");
}

#[tokio::test]
async fn tenants_cannot_see_each_other() {
    let test = TestApp::new().await;
    let other = flare_core::Tenant {
        environment_id: test.production,
        ..test.tenant()
    };
    let mut tx = test.app.tenant(other).await.unwrap();
    let visible: i64 = sqlx::query_scalar("select count(*) from domains")
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    assert_eq!(visible, 0);
}

#[tokio::test]
async fn migrating_twice_changes_nothing() {
    let test = TestApp::new().await;
    assert!(db::migrate(&test.app.db).await.unwrap().is_empty());
}

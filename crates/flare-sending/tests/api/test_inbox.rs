use crate::shared::{Api, ids};
use flare_core::Tenant;
use serde_json::json;
use std::time::{Duration, Instant};

#[tokio::test]
async fn captured_emails_are_parsed_for_tests() {
    let api = Api::new().await;
    let id = api
        .send(json!({"subject": "Sign in", "html": "<p>Your code is <b>493021</b></p><a href=\"https://example.com/verify?t=1\">Verify</a>"}))
        .await;
    api.send(json!({"to": "bob@example.org"})).await;
    let found = api.get("/test-inbox?to=ada@example.org&subject=sign").await;
    assert_eq!(ids(&found), [id.to_string()]);
    let email = api.get(&format!("/test-inbox/{id}")).await;
    assert_eq!(email["codes"], json!(["493021"]));
    assert_eq!(
        email["links"],
        json!([{"url": "https://example.com/verify?t=1", "text": "Verify"}])
    );
    let cleared = api.call("DELETE", "/test-inbox", None).await.expect(200);
    assert_eq!(cleared["count"], 2);
    assert!(ids(&api.get("/test-inbox").await).is_empty());
    api.send(json!({})).await;
    assert_eq!(ids(&api.get("/test-inbox").await).len(), 1);
}

#[tokio::test]
async fn waiting_returns_as_soon_as_the_email_arrives() {
    let api = Api::new().await;
    api.send(json!({"subject": "Other"})).await;
    let started = Instant::now();
    let arrive = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        api.send(json!({"subject": "Welcome aboard"})).await
    };
    let (found, id) = tokio::join!(
        api.get("/test-inbox/wait?to=ada@example.org&subject=welcome&timeout=20"),
        arrive
    );
    assert_eq!(found["id"], json!(id));
    assert!(started.elapsed() < Duration::from_secs(5));
    let missed = api
        .call("GET", "/test-inbox/wait?subject=never&timeout=1", None)
        .await
        .expect(408);
    assert!(
        missed["hint"].as_str().unwrap().contains("Welcome aboard"),
        "{missed}"
    );
    api.call("GET", "/test-inbox/wait?timeout=61", None)
        .await
        .expect(422);
}

#[tokio::test]
async fn settings_and_inboxes_belong_to_one_environment() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let production = Tenant {
        org_id: api.test.org_id,
        environment_id: api.test.production,
    };
    let (_, production_key) = api.test.create_key(production, "full_access", None).await;
    let id = api.send(json!({})).await;
    let before = api.get("/settings").await;
    assert_eq!(before["delivery_mode"], "capture");
    let missing = api
        .call(
            "PATCH",
            "/settings",
            Some(json!({"delivery_mode": "redirect"})),
        )
        .await
        .expect(422);
    assert!(missing["hint"].is_string());
    let changed = api
        .call("PATCH", "/settings", Some(json!({"delivery_mode": "redirect", "redirect_to": "Dev@Example.com", "store_content": false, "content_retention_days": 7})))
        .await
        .expect(200);
    assert_eq!(changed["delivery_mode"], "redirect");
    assert_eq!(changed["redirect_to"], "dev@example.com");
    assert_eq!(changed["store_content"], false);
    assert_eq!(changed["content_retention_days"], 7);
    assert_eq!(api.get("/settings").await, changed);
    for body in [
        json!({"delivery_mode": "off"}),
        json!({"content_retention_days": 0}),
        json!({"redirect_to": "x"}),
        json!({"mode": "live"}),
    ] {
        api.call("PATCH", "/settings", Some(body)).await.expect(422);
    }
    for key in [&production_key, &stranger.key] {
        let theirs = api.call_as(key, "GET", "/settings", None).await.expect(200);
        for field in [
            "delivery_mode",
            "redirect_to",
            "store_content",
            "content_retention_days",
        ] {
            assert_eq!(theirs[field], before[field]);
        }
        assert!(
            ids(&api
                .call_as(key, "GET", "/test-inbox", None)
                .await
                .expect(200))
            .is_empty()
        );
        api.call_as(key, "DELETE", "/test-inbox", None)
            .await
            .expect(200);
        api.call_as(key, "GET", &format!("/test-inbox/{id}"), None)
            .await
            .expect(404);
    }
    assert_eq!(ids(&api.get("/test-inbox").await), [id.to_string()]);
}

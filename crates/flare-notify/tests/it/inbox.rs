use crate::support::{Fixture, in_app, step, text, workflow};
use axum::http::Method;
use serde_json::{Value, json};
use uuid::Uuid;

async fn feed(app: &Fixture, token: &str, query: &str) -> Vec<Value> {
    let path = format!("/inbox/notifications{query}");
    let list = app
        .inbox(token, "GET", &path, Value::Null)
        .await
        .expect(200);
    list["data"].as_array().unwrap().clone()
}

async fn unread(app: &Fixture, token: &str) -> Value {
    let count = app.inbox(token, "GET", "/inbox/unread-count", Value::Null);
    count.await.expect(200)["unread"].clone()
}

async fn three(app: &Fixture) -> String {
    app.subscriber("ada").await;
    let button = json!({"body": "{{payload.n}}", "primaryAction": {"label": "Open", "redirect": {"url": "/n"}}});
    app.workflow("news", vec![step("bell", "in_app", button)])
        .await;
    for n in 1..=3 {
        app.trigger("news", json!(["ada", "grace"]), json!({"n": n}))
            .await;
        app.settle().await;
    }
    app.inbox_token("ada").await
}

#[tokio::test]
async fn the_feed_can_be_read_page_by_page() {
    let app = Fixture::new().await;
    let token = three(&app).await;
    let all = feed(&app, &token, "").await;
    let bodies: Vec<&str> = all.iter().map(|item| text(item, "body")).collect();
    assert_eq!(bodies, ["3", "2", "1"]);
    assert_eq!(all[0]["object"], "inbox_notification");
    assert_eq!(all[0]["workflow_id"], "news");
    assert_eq!(
        all[0]["primary_action"],
        json!({"label": "Open", "redirect": {"url": "/n"}, "completed_at": null})
    );
    let next = format!("?limit=2&after={}", text(&all[1], "id"));
    assert_eq!(feed(&app, &token, &next).await.len(), 1);
    assert_eq!(unread(&app, &token).await, 3);
}

#[tokio::test]
async fn notifications_are_marked_read_and_archived() {
    let app = Fixture::new().await;
    let token = three(&app).await;
    let all = feed(&app, &token, "").await;
    let path = |index: usize| format!("/inbox/notifications/{}", text(&all[index], "id"));
    let mark = |index: usize, body: Value| {
        let path = path(index);
        let (app, token) = (&app, &token);
        async move { app.inbox(token, "PATCH", &path, body).await }
    };
    let read = mark(0, json!({"read": true})).await.expect(200);
    assert_eq!(read["read"], true);
    let again = mark(0, json!({"read": true})).await.expect(200);
    assert_eq!(again["read_at"], read["read_at"]);
    mark(1, json!({"archived": true})).await.expect(200);
    assert_eq!(unread(&app, &token).await, 1);
    for (status, count) in [
        ("active", 2),
        ("unread", 1),
        ("read", 1),
        ("archived", 1),
        ("all", 3),
    ] {
        let found = feed(&app, &token, &format!("?status={status}")).await;
        assert_eq!(found.len(), count, "{status}");
    }
    mark(0, json!({"read": false})).await.expect(200);
    let done = app
        .inbox(&token, "POST", "/inbox/notifications/read", Value::Null)
        .await
        .expect(200);
    assert_eq!(
        done,
        json!({"object": "inbox_unread_count", "unread": 0, "updated": 2})
    );
    let acted = app
        .inbox(
            &token,
            "POST",
            &format!("{}/actions/primary", path(1)),
            Value::Null,
        )
        .await
        .expect(200);
    assert!(acted["primary_action"]["completed_at"].is_string());
    assert_eq!(acted["read"], true);
    for (method, path, body, status) in [
        ("PATCH", path(0), json!({}), 422),
        ("PATCH", path(0), json!({"read": "yes"}), 422),
        (
            "PATCH",
            format!("/inbox/notifications/{}", Uuid::new_v4()),
            json!({"read": true}),
            404,
        ),
        (
            "PATCH",
            "/inbox/notifications/nope".into(),
            json!({"read": true}),
            422,
        ),
        (
            "POST",
            format!("{}/actions/secondary", path(0)),
            Value::Null,
            422,
        ),
        (
            "POST",
            format!("{}/actions/other", path(0)),
            Value::Null,
            422,
        ),
        (
            "GET",
            "/inbox/notifications?status=lost".into(),
            Value::Null,
            422,
        ),
        (
            "GET",
            "/inbox/notifications?limit=0".into(),
            Value::Null,
            422,
        ),
    ] {
        let answer = app.inbox(&token, method, &path, body).await;
        assert_eq!(answer.status, status, "{method} {path}: {}", answer.json);
    }
}

#[tokio::test]
async fn a_token_opens_only_the_feed_of_its_subscriber() {
    let app = Fixture::new().await;
    let ada = three(&app).await;
    let grace = app.inbox_token("grace").await;
    let mine = feed(&app, &ada, "").await;
    let path = format!("/inbox/notifications/{}", text(&mine[0], "id"));
    let other = app.inbox(&grace, "PATCH", &path, json!({"read": true}));
    assert_eq!(other.await.status, 404);
    let act = format!("{path}/actions/primary");
    assert_eq!(
        app.inbox(&grace, "POST", &act, Value::Null).await.status,
        404
    );
    let changed = format!("{}x", ada);
    let broken = ada.replacen('.', "x.", 1);
    for token in [
        "",
        "nope",
        &changed,
        &broken,
        &app.key,
        &app.session_token(),
    ] {
        let answer = app
            .inbox(token, "GET", "/inbox/unread-count", Value::Null)
            .await;
        assert_eq!(answer.expect(401)["name"], "invalid_inbox_token");
    }
    let in_query = format!("/inbox/unread-count?token={ada}");
    assert_eq!(
        app.inbox("", "GET", &in_query, Value::Null).await.status,
        401
    );
    app.sql("delete from subscribers where subscriber_id = 'ada'")
        .await;
    let gone = app.inbox(&ada, "GET", "/inbox/unread-count", Value::Null);
    assert_eq!(gone.await.status, 401);
    let router = app.request("GET", "/inbox/unread-count", Value::Null);
    assert_eq!(router.await.status, 404);
}

#[tokio::test]
async fn a_subscriber_changes_their_own_preferences() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let mail = step("mail", "email", json!({"subject": "Hi", "body": "Hi"}));
    app.workflow("news", vec![mail, in_app("bell", "Hi")]).await;
    let mut critical = workflow("critical", vec![in_app("bell", "Hi")]);
    critical["critical"] = json!(true);
    app.post("/v1/workflows", critical).await;
    let token = app.inbox_token("ada").await;
    let path = "/inbox/preferences";
    let before = app
        .inbox(&token, "GET", path, Value::Null)
        .await
        .expect(200);
    assert_eq!(
        before["workflows"],
        json!([{"workflow_id": "news", "name": "news", "channels": {"email": true, "in_app": true}}])
    );
    let set = |body: Value| app.inbox(&token, "PATCH", path, body);
    set(json!({"workflow_id": "news", "channels": {"in_app": false}}))
        .await
        .expect(200);
    let after = set(json!({"workflow_id": "news", "channels": {"email": false}}))
        .await
        .expect(200);
    assert_eq!(
        after["workflows"][0]["channels"],
        json!({"email": false, "in_app": false})
    );
    let global = set(json!({"channels": {"sms": false}})).await.expect(200);
    assert_eq!(global["global"], json!({"sms": false}));
    assert_eq!(
        set(json!({"workflow_id": "critical", "channels": {}}))
            .await
            .status,
        400
    );
    assert_eq!(
        set(json!({"workflow_id": "none", "channels": {}}))
            .await
            .status,
        404
    );
    assert_eq!(set(json!({"channels": {"fax": true}})).await.status, 422);
}

#[tokio::test]
async fn a_browser_on_another_site_may_call_the_inbox() {
    let app = Fixture::new().await;
    let headers = [
        ("origin", "https://shop.example"),
        ("access-control-request-method", Method::PATCH.as_str()),
    ];
    let path = "/inbox/notifications";
    let asked = app
        .call_with(&app.public, "OPTIONS", path, None, &headers)
        .await;
    assert_eq!(asked.status, 204);
    assert_eq!(asked.headers["access-control-allow-origin"], "*");
    let methods = asked.headers["access-control-allow-methods"]
        .to_str()
        .unwrap();
    assert!(methods.contains("PATCH"));
    let refused = app.inbox("nope", "GET", path, Value::Null).await;
    assert_eq!(refused.headers["access-control-allow-origin"], "*");
    assert!(
        refused
            .headers
            .get("access-control-allow-credentials")
            .is_none()
    );
}

#[tokio::test]
async fn too_many_requests_are_slowed_down() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let token = app.inbox_token("ada").await;
    let mut last = 200;
    for _ in 0..200 {
        let answer = app.inbox(&token, "GET", "/inbox/unread-count", Value::Null);
        last = answer.await.status.as_u16();
        if last != 200 {
            break;
        }
    }
    assert_eq!(last, 429);
}

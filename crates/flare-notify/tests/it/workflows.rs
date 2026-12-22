use crate::support::{Fixture, in_app, step, text, workflow};
use serde_json::{Value, json};

#[tokio::test]
async fn a_workflow_follows_its_life_cycle() {
    let app = Fixture::new().await;
    let created = app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    assert_eq!(created["identifier"], "welcome");
    assert_eq!(created["revision"], 1);
    assert_eq!(created["publication_blocked"], false);
    assert_eq!(created["definition"]["severity"], "none");
    assert_eq!(created["source_definition"], created["definition"]);
    assert_eq!(
        created["content_dependencies"],
        json!({"layouts": [], "templates": [], "translations": []})
    );
    let mut body = workflow("welcome", vec![in_app("hello", "Hi again")]);
    body["name"] = json!("Greeting");
    let changed = app
        .request("PUT", "/v1/workflows/welcome", body)
        .await
        .expect(200);
    assert_eq!(changed["revision"], 2);
    assert_eq!(app.get("/v1/workflows/welcome").await, changed);
    app.workflow("goodbye", vec![]).await;
    let found = app.get("/v1/workflows?q=greet&limit=5").await;
    assert_eq!(found["data"].as_array().unwrap().len(), 1);
    assert_eq!(found["page"], 1);
    let page = app.get("/v1/workflows?limit=1&page=2").await;
    assert_eq!(text(&page["data"][0], "identifier"), "welcome");
    let gone = app
        .request("DELETE", "/v1/workflows/welcome", Value::Null)
        .await
        .expect(200);
    assert_eq!(gone, json!({"id": "welcome", "deleted": true}));
    for method in ["GET", "DELETE"] {
        let answer = app.request(method, "/v1/workflows/welcome", Value::Null);
        assert_eq!(answer.await.status, 404);
    }
    let audit = app
        .values("select to_jsonb(action) from audit_logs where action like 'workflow.%' order by created_at")
        .await;
    assert_eq!(
        audit,
        [
            "workflow.created",
            "workflow.updated",
            "workflow.created",
            "workflow.deleted"
        ]
    );
}

#[tokio::test]
async fn a_wrong_workflow_is_refused() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    let mut schema = workflow("schema", vec![]);
    schema["payloadSchema"] = json!({"type": "nothing"});
    let reserved = step(
        "hello",
        "in_app",
        json!({"body": "{{payload.__flare_i18n.x}}"}),
    );
    for (body, status) in [
        (json!({}), 400),
        (workflow("Welcome", vec![]), 400),
        (workflow("fax", vec![step("a", "fax", json!({}))]), 400),
        (
            workflow("twice", vec![in_app("a", "x"), in_app("a", "y")]),
            400,
        ),
        (schema, 400),
        (workflow("reserved", vec![reserved]), 422),
        (workflow("welcome", vec![]), 409),
    ] {
        let answer = app.request("POST", "/v1/workflows", body.clone()).await;
        assert_eq!(answer.status, status, "{body}: {}", answer.json);
    }
    let renamed = app.request("PUT", "/v1/workflows/welcome", workflow("other", vec![]));
    assert_eq!(
        renamed.await.expect(400)["message"],
        "Workflow identifier is immutable"
    );
    let missing = app.request("PUT", "/v1/workflows/missing", workflow("missing", vec![]));
    assert_eq!(missing.await.status, 404);
}

#[tokio::test]
async fn production_workflows_are_read_only() {
    let app = Fixture::new().await;
    let key = app.production_key().await;
    for (method, path) in [
        ("POST", "/v1/workflows"),
        ("PUT", "/v1/workflows/welcome"),
        ("DELETE", "/v1/workflows/welcome"),
    ] {
        let body = match method {
            "DELETE" => Value::Null,
            _ => workflow("welcome", vec![]),
        };
        let refused = app.as_key(&key, method, path, body).await.expect(403);
        assert_eq!(refused["name"], "production_read_only");
    }
}

#[tokio::test]
async fn a_change_does_not_touch_runs_that_already_started() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![in_app("hello", "Old text")])
        .await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    let body = workflow("welcome", vec![in_app("hello", "New text")]);
    app.request("PUT", "/v1/workflows/welcome", body)
        .await
        .expect(200);
    app.settle().await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    app.settle().await;
    let bodies = app
        .values("select to_jsonb(body) from inbox_items order by created_at")
        .await;
    assert_eq!(bodies, ["Old text", "New text"]);
}

#[tokio::test]
async fn with_novu_the_crate_stays_out_of_the_way() {
    let app = Fixture::with_env(&[("FLARE_NOTIFY_ENGINE", "novu")]).await;
    assert!(flare_notify::jobs(&app.app).is_empty());
    for path in [
        "/v1/workflows",
        "/v1/activity",
        "/v1/integrations",
        "/v1/publications",
    ] {
        assert_eq!(app.request("GET", path, Value::Null).await.status, 404);
    }
    let inbox = app.inbox("token", "GET", "/inbox/unread-count", Value::Null);
    assert_eq!(inbox.await.status, 404);
}

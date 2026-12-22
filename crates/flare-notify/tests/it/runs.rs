use crate::support::{Fixture, delay, find, in_app, statuses, step, text};
use serde_json::{Value, json};
use uuid::Uuid;

#[tokio::test]
async fn runs_are_listed_and_filtered() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![delay("wait", 5)]).await;
    app.workflow("other", vec![]).await;
    let first = app
        .trigger("welcome", json!(["ada", "grace"]), json!({}))
        .await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    app.settle().await;
    let count = async |query: &str| {
        let list = app.get(&format!("/workflows/welcome/runs{query}")).await;
        assert_eq!(list["object"], "list");
        list["data"].as_array().unwrap().len()
    };
    assert_eq!(count("").await, 3);
    assert_eq!(count("?subscriber_id=ada").await, 2);
    assert_eq!(count("?status=running,failed").await, 3);
    assert_eq!(count("?status=completed").await, 0);
    let by_trigger = format!("?transaction_id={}", text(&first, "transactionId"));
    assert_eq!(count(&by_trigger).await, 2);
    let page = app.get("/workflows/welcome/runs?limit=2").await;
    assert_eq!(page["has_more"], true);
    let last = text(&page["data"][1], "id");
    assert_eq!(count(&format!("?limit=2&after={last}")).await, 1);
    assert!(app.runs("other").await.is_empty());
    for (path, status) in [
        ("/workflows/missing/runs", 404),
        ("/workflows/welcome/runs?status=lost", 422),
        ("/workflows/welcome/runs?limit=0", 422),
        ("/workflows/welcome/runs/nope", 422),
    ] {
        assert_eq!(
            app.request("GET", path, Value::Null).await.status,
            status,
            "{path}"
        );
    }
    let run = format!("/workflows/welcome/runs/{}", Uuid::new_v4());
    assert_eq!(app.request("GET", &run, Value::Null).await.status, 404);
    let wrong_workflow = format!("/workflows/other/runs/{last}");
    assert_eq!(
        app.request("GET", &wrong_workflow, Value::Null)
            .await
            .status,
        404
    );
}

#[tokio::test]
async fn a_run_shows_what_it_received() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    let body = json!({"name": "welcome", "to": "ada", "payload": {"n": 1}, "context": {"site": "west"},
        "overrides": {"in_app": {"subject": "S"}}});
    app.post("/v1/events/trigger", body).await;
    app.settle().await;
    let run = app.run("welcome").await;
    assert_eq!(run["object"], "workflow_run");
    assert_eq!(run["payload"], json!({"n": 1}));
    assert_eq!(run["context"], json!({"site": "west"}));
    assert_eq!(run["overrides"], json!({"in_app": {"subject": "S"}}));
    assert!(run["completed_at"].is_string() && run["next_step_at"].is_null());
}

#[tokio::test]
async fn a_run_can_be_canceled_once() {
    let app = Fixture::new().await;
    let run = app
        .once(vec![delay("wait", 5), in_app("hello", "Hi")], json!({}))
        .await;
    let path = format!("/workflows/once/runs/{}/cancel", text(&run, "id"));
    let answer = app.request("POST", &path, Value::Null).await.expect(200);
    assert_eq!(answer["status"], "cancelled");
    let again = app.request("POST", &path, Value::Null).await;
    assert_eq!(again.expect(200)["status"], "cancelled");
    app.wake().await;
    let run = app.run("once").await;
    assert_eq!(run["status"], "cancelled");
    assert_eq!(statuses(&run), ["cancelled", "cancelled"]);
    let events = app.count("select count(*) from event_outbox where type = 'workflow.canceled'");
    assert_eq!(events.await, 1);
    let audit = app.count("select count(*) from audit_logs where action = 'workflow_run.canceled'");
    assert_eq!(audit.await, 1);
}

#[tokio::test]
async fn a_failed_run_continues_from_its_failed_step() {
    let (app, server) = Fixture::with_server().await;
    server.answers(400, json!({}));
    let hook = step(
        "hook",
        "http_request",
        json!({"url": format!("{}/hook", server.url)}),
    );
    let steps = vec![in_app("first", "1"), hook, in_app("last", "2")];
    let run = app.once(steps, json!({})).await;
    assert_eq!(statuses(&run), ["completed", "failed", "skipped"]);
    let path = format!("/workflows/once/runs/{}", text(&run, "id"));
    let retried = app
        .request("POST", &format!("{path}/retry"), Value::Null)
        .await
        .expect(200);
    assert_eq!(retried["status"], "running");
    app.settle().await;
    let run = app.run("once").await;
    assert_eq!(run["status"], "completed");
    assert_eq!(statuses(&run), ["completed", "completed", "completed"]);
    assert!(find(&run, "hook")["error"].is_null());
    assert_eq!(app.count("select count(*) from inbox_items").await, 2);
    for action in ["retry", "cancel"] {
        let path = format!("{path}/{action}");
        let refused = app.request("POST", &path, Value::Null);
        assert_eq!(refused.await.status, 422, "{action}");
    }
}

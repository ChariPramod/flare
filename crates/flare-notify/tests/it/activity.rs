use crate::support::{Fixture, delay, in_app, text};
use serde_json::{Value, json};
use uuid::Uuid;

async fn stored(app: &Fixture, status: &str, created_at: &str) -> Uuid {
    sqlx::query_scalar(
        "insert into workflow_runs(org_id, environment_id, workflow_id, transaction_id, parent_transaction_id, payload, status, created_at)
         values ($1, $2, 'example', gen_random_uuid()::text, 'parent', '{\"secret\": \"private\"}', $3, $4::text::timestamptz) returning id",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(status)
    .bind(created_at)
    .fetch_one(&app.app.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn activity_lists_and_describes_a_trigger() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![delay("wait", 5), in_app("hello", "Hi")])
        .await;
    let started = app
        .trigger("welcome", json!(["ada", "grace"]), json!({"n": 1}))
        .await;
    app.settle().await;
    let id = started["ids"][0].as_str().unwrap().to_owned();
    let list = app
        .get("/v1/activity?workflow=welcome&status=accepted")
        .await;
    let row = &list["data"][0];
    assert_eq!(row["id"], json!(id));
    assert!(row.get("payload").is_none());
    let by_trigger = format!(
        "/v1/activity?transactionId={}",
        text(&started, "transactionId")
    );
    assert_eq!(
        app.get(&by_trigger).await["data"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        app.get("/v1/activity?workflow=none").await["data"],
        json!([])
    );
    let path = format!("/v1/activity/{id}");
    let detail = app.get(&path).await;
    assert_eq!(detail["status"], "accepted");
    assert_eq!(detail["payload"]["payload"], json!({"n": 1}));
    assert_eq!(detail["engine"].as_array().unwrap().len(), 2);
    let seen = &detail["engine_observation"];
    assert_eq!(seen["status"], "available");
    assert_eq!(seen["partial"], false);
    let jobs = &seen["notifications"][0]["jobs"];
    assert_eq!(
        (&jobs[0]["type"], &jobs[0]["status"]),
        (&json!("delay"), &json!("delayed"))
    );
    assert_eq!(
        (&jobs[1]["type"], &jobs[1]["status"]),
        (&json!("in_app"), &json!("pending"))
    );
    assert_eq!(
        detail["cancellation"],
        json!({"eligible": true, "transaction_id": started["transactionId"], "scope": "trigger", "reason": "pending_action"})
    );
    app.wake().await;
    let inspected = app.get(&format!("{path}/inspection")).await;
    assert_eq!(inspected["cancellation"]["reason"], "no_pending_action");
    assert_eq!(
        inspected["engine_observation"]["notifications"][0]["status"],
        "completed"
    );
    assert_eq!(inspected["replay_allowed"], false);
    assert!(inspected.get("payload").is_none());
}

#[tokio::test]
async fn activity_shows_ten_recipients_and_says_so() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![delay("wait", 5)]).await;
    let to: Vec<String> = (0..12).map(|n| format!("user-{n}")).collect();
    let started = app.trigger("welcome", json!(to), json!({})).await;
    app.settle().await;
    let detail = app
        .get(&format!(
            "/v1/activity/{}",
            started["ids"][0].as_str().unwrap()
        ))
        .await;
    let seen = &detail["engine_observation"];
    assert_eq!(seen["notifications"].as_array().unwrap().len(), 10);
    assert_eq!(seen["partial"], true);
    assert_eq!(detail["cancellation"]["eligible"], true);
}

#[tokio::test]
async fn a_run_that_was_not_accepted_has_no_observation() {
    let app = Fixture::new().await;
    for status in ["queued", "dispatching", "failed", "ambiguous", "canceled"] {
        let id = stored(&app, status, "2026-01-01T00:00:00Z").await;
        let detail = app.get(&format!("/v1/activity/{id}")).await;
        assert!(detail["engine"].is_null());
        assert_eq!(detail["engine_observation"]["status"], "not_requested");
        assert_eq!(detail["cancellation"]["eligible"], status == "queued");
    }
    let old = stored(&app, "accepted", "2026-01-01T00:00:00Z").await;
    let detail = app.get(&format!("/v1/activity/{old}")).await;
    assert_eq!(detail["engine_observation"]["status"], "not_found");
    app.settle().await;
    assert_eq!(
        app.get(&format!("/v1/activity/{old}")).await["status"],
        "accepted"
    );
    for (path, status) in [
        (format!("/v1/activity/{}", Uuid::new_v4()), 404),
        ("/v1/activity/nope".into(), 400),
        ("/v1/activity?status=lost".into(), 400),
        ("/v1/activity?limit=101".into(), 400),
    ] {
        assert_eq!(
            app.request("GET", &path, Value::Null).await.status,
            status,
            "{path}"
        );
    }
}

#[tokio::test]
async fn reconciliation_pages_through_accepted_work_without_loss() {
    let app = Fixture::new().await;
    let mut expected = vec![
        stored(&app, "accepted", "2026-01-01T00:00:00.123456Z").await,
        stored(&app, "accepted", "2026-01-01T00:00:00.123456Z").await,
    ];
    expected.sort();
    expected.push(stored(&app, "accepted", "2026-01-01T00:00:00.123457Z").await);
    stored(&app, "queued", "2026-01-01T00:00:00Z").await;
    stored(&app, "accepted", "2027-06-01T00:00:00Z").await;
    let base = "/v1/activity/reconciliation?before=2026-02-01T00:00:00Z&limit=1";
    let mut seen = Vec::new();
    let mut path = base.to_owned();
    let mut first_cursor = None;
    loop {
        let page = app.request("GET", &path, Value::Null).await;
        assert!(!String::from_utf8_lossy(&page.bytes).contains("private"));
        let page = page.expect(200);
        assert_eq!(page["before"], "2026-02-01T00:00:00.000Z");
        seen.push(page["data"][0]["id"].clone());
        let Some(cursor) = page["next_cursor"].as_str() else {
            break;
        };
        first_cursor.get_or_insert(cursor.to_owned());
        path = format!("{base}&cursor={cursor}");
    }
    assert_eq!(json!(seen), json!(expected));
    let cursor = first_cursor.unwrap();
    for query in [
        "limit=1".to_owned(),
        "before=yesterday".into(),
        "before=2026-02-01T00:00:00Z&limit=21".into(),
        "before=2026-02-01T00:00:00Z&extra=1".into(),
        "before=2026-02-01T00:00:00Z&cursor=broken".into(),
        format!("before=2026-03-01T00:00:00Z&cursor={cursor}"),
    ] {
        let path = format!("/v1/activity/reconciliation?{query}");
        let answer = app.request("GET", &path, Value::Null);
        assert_eq!(answer.await.status, 400, "{query}");
    }
    let production = app.production_key().await;
    let path = format!("{base}&cursor={cursor}");
    assert_eq!(
        app.as_key(&production, "GET", &path, Value::Null)
            .await
            .status,
        400
    );
}

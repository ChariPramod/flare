use crate::support::{Fixture, text};
use serde_json::{Value, json};

const BATCH: &str = "/topics/news/subscribers/batch";

async fn fixture() -> Fixture {
    let app = Fixture::new().await;
    for id in ["ada", "grace", "linus"] {
        app.subscriber(id).await;
    }
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    app
}

fn statuses(answer: &Value) -> Vec<&str> {
    answer["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| text(row, "status"))
        .collect()
}

#[tokio::test]
async fn a_batch_adds_and_removes_people_row_by_row() {
    let app = fixture().await;
    let batch = |rows: Value| app.request("POST", BATCH, json!({"subscribers": rows}));
    let condition = json!({"==": [{"var": "payload.kind"}, "major"]});
    let added = batch(json!([
        {"subscriber_id": "ada"},
        {"subscriber_id": "ada", "context": {"site": "west"}, "condition": condition},
        {"subscriber_id": "grace"},
        {"subscriber_id": "grace"},
        {"subscriber_id": "nobody"},
        {"subscriber_id": "linus", "action": "remove"},
        {"subscriber_id": "linus", "condition": {"nope": []}},
        {"subscriber_id": "linus", "action": "remove", "condition": condition},
        {"subscriber_id": "linus", "more": 1},
        "text",
    ]))
    .await
    .expect(200);
    assert_eq!(
        statuses(&added),
        [
            "added", "added", "added", "failed", "failed", "failed", "failed", "failed", "failed",
            "failed"
        ]
    );
    assert_eq!(added["data"][4]["subscriber_id"], "nobody");
    assert!(text(&added["data"][4]["error"], "hint").contains("POST /subscribers/batch"));
    assert_eq!(added["data"][5]["error"]["name"], "not_found");
    let members = app.get("/topics/news/subscribers").await;
    assert_eq!(members["total"], 2);
    assert_eq!(members["data"][0]["subscriber_id"], "grace");
    assert_eq!(
        members["data"][1]["subscriptions"],
        json!([{"context": {}, "condition": null}, {"context": {"site": "west"}, "condition": condition}])
    );
    let again = batch(json!([
        {"subscriber_id": "ada", "condition": condition},
        {"subscriber_id": "ada", "action": "remove", "context": {"site": "west"}},
        {"subscriber_id": "grace", "action": "remove"},
    ]))
    .await
    .expect(200);
    assert_eq!(statuses(&again), ["updated", "removed", "removed"]);
    let members = app.get("/topics/news/subscribers").await;
    assert_eq!(members["total"], 1);
    assert_eq!(
        members["data"][0]["subscriptions"],
        json!([{"context": {}, "condition": condition}])
    );
    let audit =
        "select count(*) from audit_logs where action = 'workflow_topic.subscribers_changed'";
    assert_eq!(app.count(audit).await, 2);
}

#[tokio::test]
async fn a_batch_takes_500_rows_and_is_not_repeated() {
    let app = fixture().await;
    let people: Vec<Value> = (0..500)
        .map(|n| json!({"subscriber_id": format!("u{n}")}))
        .collect();
    let body = json!({"subscribers": people});
    app.request("POST", "/subscribers/batch", body.clone())
        .await
        .expect(200);
    let headers = [("idempotency-key", "members-1")];
    let send = |path: &'static str, body: Value| {
        app.call_with(&app.router, "POST", path, Some(body), &headers)
    };
    let done = send(BATCH, body.clone()).await.expect(200);
    assert!(statuses(&done).iter().all(|status| *status == "added"));
    assert_eq!(send(BATCH, body.clone()).await.expect(200), done);
    app.post("/v1/topics", json!({"key": "other", "name": "Other"}))
        .await;
    let elsewhere = send("/topics/other/subscribers/batch", body).await;
    assert_eq!(elsewhere.status, 409);
    for body in [
        json!({}),
        json!({"subscribers": []}),
        json!({"subscribers": vec![json!({"subscriber_id": "ada"}); 501]}),
        json!({"subscribers": [{"subscriber_id": "ada"}], "more": 1}),
    ] {
        assert_eq!(app.request("POST", BATCH, body).await.status, 422);
    }
}

#[tokio::test]
async fn members_are_searched_and_paged() {
    let app = fixture().await;
    let rows = json!({"subscribers": [{"subscriber_id": "ada"}, {"subscriber_id": "grace"}]});
    app.request("POST", BATCH, rows).await.expect(200);
    let found = app.get("/topics/news/subscribers?search=ada@").await;
    assert_eq!(found["total"], 1);
    assert_eq!(found["data"][0]["email"], "ada@example.org");
    let outside = app.get("/topics/news/subscribers?search=linus").await;
    assert_eq!(outside["data"], json!([]));
    let first = app.get("/topics/news/subscribers?limit=1").await;
    assert_eq!(first["has_more"], true);
    let after = text(&first["data"][0], "id");
    let second = app
        .get(&format!("/topics/news/subscribers?limit=1&after={after}"))
        .await;
    assert_eq!(second["data"][0]["subscriber_id"], "ada");
    assert_eq!(second["has_more"], false);
    for (path, status) in [
        ("/topics/none/subscribers", 404),
        ("/topics/news/subscribers?limit=0", 422),
        ("/topics/news/subscribers?after=x", 422),
    ] {
        assert_eq!(app.request("GET", path, Value::Null).await.status, status);
    }
}

#[tokio::test]
async fn a_topic_is_renamed_and_deleted_with_its_members() {
    let app = fixture().await;
    let rows = json!({"subscribers": [{"subscriber_id": "ada"}]});
    app.request("POST", BATCH, rows.clone()).await.expect(200);
    let path = "/workflow-topics/news";
    let renamed = app
        .request("PATCH", path, json!({"name": " Weekly news "}))
        .await
        .expect(200);
    assert_eq!(renamed["object"], "workflow_topic");
    assert_eq!(
        (&renamed["key"], &renamed["name"]),
        (&json!("news"), &json!("Weekly news"))
    );
    for body in [
        json!({}),
        json!({"name": " "}),
        json!({"name": "x".repeat(121)}),
        json!({"name": "x", "key": "y"}),
    ] {
        assert_eq!(app.request("PATCH", path, body).await.status, 422);
    }
    let deleted = app.request("DELETE", path, Value::Null).await.expect(200);
    assert_eq!(deleted["deleted"], true);
    assert_eq!(
        app.count("select count(*) from topic_subscriptions").await,
        0
    );
    assert_eq!(app.count("select count(*) from subscribers").await, 3);
    for (method, path, body) in [
        ("DELETE", path, Value::Null),
        ("PATCH", path, json!({"name": "x"})),
        ("POST", BATCH, rows),
    ] {
        let gone = app.request(method, path, body).await.expect(404);
        assert!(text(&gone, "hint").contains("key"), "{gone}");
    }
    let audit = app
        .values("select to_jsonb(action) from audit_logs where action like 'workflow_topic.%' order by created_at")
        .await;
    assert_eq!(
        audit,
        [
            "workflow_topic.subscribers_changed",
            "workflow_topic.updated",
            "workflow_topic.deleted"
        ]
    );
}

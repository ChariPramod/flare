use crate::support::{Fixture, delay, in_app, text, workflow};
use serde_json::{Value, json};

#[tokio::test]
async fn a_trigger_starts_one_run_for_each_subscriber() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![in_app("hello", "Hi {{payload.name}}")])
        .await;
    let to =
        json!(["ada", "ada", "grace", {"subscriberId": "linus", "email": "linus@example.org"}]);
    let started = app.trigger("welcome", to, json!({"name": "you"})).await;
    assert_eq!(started["recipients"], 3);
    assert_eq!(started["status"], "queued");
    assert_eq!(started["ids"].as_array().unwrap().len(), 1);
    app.settle().await;
    let runs = app.runs("welcome").await;
    assert_eq!(runs.len(), 3);
    assert!(runs.iter().all(|run| run["status"] == "completed"));
    assert_eq!(runs[0]["transaction_id"], started["transactionId"]);
    let grace = app.get("/v1/subscribers/grace").await;
    assert_eq!(grace["profile"], json!({"subscriberId": "grace"}));
    let events = app
        .values("select to_jsonb(type) from event_outbox where type like 'workflow.%' order by created_at, type")
        .await;
    assert_eq!(events, ["workflow.accepted", "workflow.queued"]);
}

#[tokio::test]
async fn an_id_does_not_erase_the_profile_and_a_profile_replaces_it() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![]).await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    let found = app.get("/v1/subscribers/ada").await;
    assert_eq!(found["profile"]["firstName"], "Ada");
    let profile = json!({"subscriberId": "ada", "firstName": "Augusta"});
    app.trigger("welcome", profile, json!({})).await;
    let found = app.get("/v1/subscribers/ada").await;
    assert_eq!(found["profile"]["firstName"], "Augusta");
    assert_eq!(found["profile"]["locale"], "en_US");
}

#[tokio::test]
async fn a_wrong_trigger_starts_nothing() {
    let app = Fixture::new().await;
    let mut body = workflow("order", vec![in_app("hello", "Hi")]);
    body["payloadSchema"] = json!({"type": "object", "required": ["total"], "properties": {"total": {"type": "number"}}});
    app.post("/v1/workflows", body).await;
    let mut off = workflow("off", vec![]);
    off["active"] = json!(false);
    app.post("/v1/workflows", off).await;
    let good = json!({"total": 1});
    for (body, status) in [
        (json!({"name": "order"}), 400),
        (
            json!({"name": "order", "to": "ada", "broadcast": true, "payload": good}),
            400,
        ),
        (json!({"name": "order", "to": [], "payload": good}), 400),
        (
            json!({"name": "order", "to": vec!["ada"; 101], "payload": good}),
            400,
        ),
        (
            json!({"name": "order", "to": {"subscriberId": "ada", "email": "no"}, "payload": good}),
            400,
        ),
        (
            json!({"name": "order", "to": "ada", "payload": {"total": "x"}}),
            400,
        ),
        (
            json!({"name": "order", "to": "ada", "payload": {"total": 1, "__flare_i18n": {}}}),
            400,
        ),
        (
            json!({"name": "order", "to": "ada", "payload": good, "extra": 1}),
            400,
        ),
        (
            json!({"name": "order", "to": "ada", "payload": good, "context": {"a": "", "b": "", "c": "", "d": "", "e": "", "f": ""}}),
            400,
        ),
        (json!({"name": "off", "to": "ada"}), 400),
        (json!({"name": "missing", "to": "ada"}), 404),
    ] {
        let answer = app
            .request("POST", "/v1/events/trigger", body.clone())
            .await;
        assert_eq!(answer.status, status, "{body}: {}", answer.json);
    }
    let refused = app
        .request(
            "POST",
            "/v1/events/trigger",
            json!({"name": "order", "to": "ada", "payload": {}}),
        )
        .await
        .expect(400);
    assert_eq!(refused["message"], "Payload does not match workflow schema");
    assert!(text(&refused, "hint").contains("total"), "{refused}");
    assert_eq!(app.count("select count(*) from workflow_runs").await, 0);
    assert_eq!(app.count("select count(*) from subscribers").await, 0);
}

#[tokio::test]
async fn a_repeated_trigger_does_not_start_twice() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![]).await;
    app.workflow("other", vec![]).await;
    let body = json!({"name": "welcome", "to": "ada", "transactionId": "order-1"});
    let first = app.post("/v1/events/trigger", body.clone()).await;
    assert_eq!(first["transactionId"], "order-1");
    let (one, two) = tokio::join!(
        app.request("POST", "/v1/events/trigger", body.clone()),
        app.request("POST", "/v1/events/trigger", body),
    );
    assert_eq!(one.expect(201), first);
    assert_eq!(two.expect(201), first);
    let other = json!({"name": "other", "to": "ada", "transactionId": "order-1"});
    let clash = app.request("POST", "/v1/events/trigger", other).await;
    assert_eq!(clash.expect(409)["name"], "transaction_id_used");
    let body = json!({"name": "welcome", "to": "ada"});
    let headers = [("idempotency-key", "key-1")];
    let send = |body: Value| {
        app.call_with(
            &app.router,
            "POST",
            "/v1/events/trigger",
            Some(body),
            &headers,
        )
    };
    let first = send(body.clone()).await.expect(201);
    let replay = send(body).await;
    assert_eq!(replay.headers["idempotent-replayed"], "true");
    assert_eq!(replay.expect(201), first);
    assert_eq!(
        send(json!({"name": "other", "to": "ada"})).await.status,
        409
    );
    assert_eq!(app.count("select count(*) from workflow_runs").await, 2);
}

#[tokio::test]
async fn a_bulk_trigger_answers_in_order_and_checks_all_first() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    let event = |id: &str| json!({"name": "welcome", "to": "ada", "transactionId": id});
    let path = "/v1/events/trigger/bulk";
    for body in [
        json!([]),
        json!(vec![event("x"); 101]),
        json!([event("a"), {"name": "welcome"}]),
    ] {
        assert_eq!(app.request("POST", path, body).await.status, 400);
    }
    assert_eq!(app.count("select count(*) from workflow_runs").await, 0);
    let done = app.post(path, json!([event("a"), event("b")])).await;
    let ids: Vec<&str> = done["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|answer| text(answer, "transactionId"))
        .collect();
    assert_eq!(ids, ["a", "b"]);
    let long = "k".repeat(241);
    let headers = [("idempotency-key", long.as_str())];
    let body = Some(json!([event("c")]));
    let refused = app.call_with(&app.router, "POST", path, body, &headers);
    assert_eq!(refused.await.status, 400);
}

#[tokio::test]
async fn a_large_audience_is_split_in_chunks_and_canceled_as_one() {
    let app = Fixture::new().await;
    sqlx::query(
        "insert into subscribers(org_id, environment_id, subscriber_id, profile)
         select $1, $2, 'user-' || n, jsonb_build_object('subscriberId', 'user-' || n) from generate_series(1, 250) n",
    )
    .bind(app.org_id)
    .bind(app.development)
    .execute(&app.app.db)
    .await
    .unwrap();
    app.workflow("news", vec![delay("wait", 10), in_app("hello", "Hi")])
        .await;
    let body =
        json!({"name": "news", "broadcast": true, "actor": "user-7", "transactionId": "news-1"});
    let started = app.post("/v1/events/trigger", body).await;
    assert_eq!(started["recipients"], 249);
    assert_eq!(started["ids"].as_array().unwrap().len(), 3);
    let chunks = app
        .values("select to_jsonb(transaction_id) from workflow_runs order by transaction_id")
        .await;
    assert_eq!(chunks, ["news-1", "news-1-1", "news-1-2"]);
    app.settle().await;
    let path = "/v1/events/trigger/news-1";
    let canceled = app.request("DELETE", path, Value::Null).await.expect(200);
    assert_eq!(canceled, json!({"transactionId": "news-1", "canceled": 3}));
    let again = app.request("DELETE", path, Value::Null).await.expect(200);
    assert_eq!(again["canceled"], 0);
    app.wake().await;
    assert_eq!(app.count("select count(*) from inbox_items").await, 0);
    assert_eq!(
        app.count("select count(*) from workflow_executions where status = 'canceled'")
            .await,
        249
    );
}

#[tokio::test]
async fn a_blocked_workflow_asks_to_come_back_later() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    app.sql("update workflows set publication_blocked = true")
        .await;
    let answer = app
        .request(
            "POST",
            "/v1/events/trigger",
            json!({"name": "welcome", "to": "ada"}),
        )
        .await;
    assert_eq!(answer.headers["retry-after"], "5");
    assert_eq!(answer.status, 503);
}

use crate::support::{Fixture, delay, find, in_app, statuses, step, workflow};
use serde_json::{Value, json};

#[tokio::test]
async fn a_simulation_shows_every_step_and_sends_nothing() {
    let (app, server) = Fixture::with_server().await;
    app.sender().await;
    app.subscriber("ada").await;
    let off = json!({"channels": {"push": false}});
    app.request("PUT", "/v1/subscribers/ada/preferences", off)
        .await
        .expect(200);
    let steps = vec![
        step(
            "lookup",
            "http_request",
            json!({"url": format!("{}/x", server.url), "body": {"id": "{{payload.id}}"}}),
        ),
        step(
            "mail",
            "email",
            json!({"subject": "Order {{payload.id}} {{steps.lookup.body.plan}}", "body": "<b>Hi</b>"}),
        ),
        delay("wait", 60),
        step("push", "push", json!({"body": "Hi"})),
        step("sms", "sms", json!({"body": "Hi"})),
        step("bell", "in_app", json!({"body": "Hi", "skip": true})),
        step("typo", "in_app", json!({"body": "{{payload.idd}}"})),
        step("gather", "digest", json!({"amount": 1, "unit": "hours"})),
        in_app(
            "end",
            "{{digest.event_count}} {{digest.events[0].payload.id}}",
        ),
        step(
            "limit",
            "throttle",
            json!({"amount": 1, "unit": "days", "threshold": 3}),
        ),
    ];
    app.workflow("order", steps).await;
    let body = json!({"subscriber_id": "ada", "payload": {"id": 7}, "at": "2026-01-01T00:00:00Z",
        "steps": {"lookup": {"status": 200, "body": {"plan": "gold"}}}});
    let done = app
        .request("POST", "/workflows/order/simulate", body)
        .await
        .expect(200);
    assert_eq!(done["object"], "workflow_simulation");
    assert_eq!(
        statuses(&done),
        [
            "would_send",
            "would_send",
            "would_wait",
            "skipped",
            "would_fail",
            "skipped",
            "would_fail",
            "would_wait",
            "would_send",
            "would_run"
        ]
    );
    assert_eq!(find(&done, "mail")["content"]["subject"], "Order 7 gold");
    assert_eq!(find(&done, "mail")["content"]["html"], "<b>Hi</b>");
    assert_eq!(
        find(&done, "wait")["content"]["resumes_at"],
        "2026-01-01T01:00:00Z"
    );
    assert_eq!(
        find(&done, "gather")["content"]["resumes_at"],
        "2026-01-01T02:00:00Z"
    );
    assert_eq!(find(&done, "push")["reason"]["code"], "preference");
    assert_eq!(find(&done, "bell")["reason"]["code"], "condition");
    assert_eq!(find(&done, "sms")["error"]["code"], "integration_missing");
    let typo = &find(&done, "typo")["error"];
    assert_eq!(typo["field"], "body");
    assert_eq!(typo["variable"], "payload.idd");
    assert_eq!(find(&done, "end")["content"]["body"], "1 7");
    assert!(server.calls().is_empty());
    assert!(app.emails().await.is_empty());
    for table in ["workflow_runs", "workflow_throttles", "inbox_items"] {
        let query: &'static str = format!("select count(*) from {table}").leak();
        assert_eq!(app.count(query).await, 0, "{table}");
    }
}

#[tokio::test]
async fn a_simulation_can_use_a_sample_subscriber() {
    let app = Fixture::new().await;
    app.sender().await;
    let mail = step(
        "mail",
        "email",
        json!({"subject": "Hi {{subscriber.firstName}}", "body": "x"}),
    );
    let mut body = workflow("welcome", vec![mail]);
    body["payloadSchema"] = json!({"type": "object", "required": ["id"]});
    app.post("/v1/workflows", body).await;
    let simulate = |body: Value| app.request("POST", "/workflows/welcome/simulate", body);
    let sample = json!({"subscriber_id": "sam", "first_name": "Sam", "email": "sam@example.org"});
    let done = simulate(json!({"subscriber": sample, "payload": {"id": 1}}))
        .await
        .expect(200);
    assert_eq!(find(&done, "mail")["content"]["subject"], "Hi Sam");
    assert_eq!(app.count("select count(*) from subscribers").await, 0);
    for (body, status) in [
        (json!({}), 422),
        (json!({"subscriber_id": "sam", "subscriber": sample}), 422),
        (
            json!({"subscriber": {"subscriber_id": "sam", "email": "no"}}),
            422,
        ),
        (json!({"subscriber": sample, "payload": {}}), 422),
        (
            json!({"subscriber": sample, "payload": {"id": 1}, "extra": 1}),
            422,
        ),
        (
            json!({"subscriber_id": "nobody", "payload": {"id": 1}}),
            404,
        ),
    ] {
        let answer = simulate(body.clone()).await;
        assert_eq!(answer.status, status, "{body}: {}", answer.json);
    }
    let missing = app.request(
        "POST",
        "/workflows/none/simulate",
        json!({"subscriber": sample}),
    );
    assert_eq!(missing.await.status, 404);
}

#[tokio::test]
async fn a_simulation_says_when_the_email_would_be_refused() {
    let app = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    app.sender().await;
    let mail = |name: &str, controls: Value| {
        let mut all = json!({"subject": "Hi", "body": "Hi"});
        all.as_object_mut()
            .unwrap()
            .extend(controls.as_object().unwrap().clone());
        step(name, "email", all)
    };
    let steps = vec![
        mail("good", json!({})),
        mail("foreign", json!({"from": "hi@unknown.test"})),
        mail("broken", json!({"to": "not an address"})),
    ];
    app.workflow("welcome", steps).await;
    let sample = json!({"subscriber_id": "sam", "email": "sam@example.org"});
    let body = json!({"subscriber": sample});
    let done = app
        .request("POST", "/workflows/welcome/simulate", body)
        .await
        .expect(200);
    assert_eq!(statuses(&done), ["would_send", "would_fail", "would_fail"]);
    let foreign = &find(&done, "foreign")["error"];
    assert_eq!(foreign["code"], "domain_not_verified");
    assert!(
        foreign["message"]
            .as_str()
            .unwrap()
            .contains("unknown.test")
    );
}

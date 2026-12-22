use crate::support::{Fixture, delay, find, in_app, statuses, step, text, workflow};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::crypto::hmac_sha256;
use serde_json::json;

#[tokio::test]
async fn an_email_step_sends_through_flare() {
    let app = Fixture::new().await;
    app.sender().await;
    let controls = json!({"subject": "Hi {{subscriber.firstName}}", "body": "<p>{{payload.note}}</p>",
        "text": "{{payload.note}}", "replyTo": "help@example.com", "cc": ["boss@example.org"]});
    let run = app
        .once(vec![step("mail", "email", controls)], json!({"note": "<3"}))
        .await;
    assert_eq!(run["status"], "completed");
    let emails = app.emails().await;
    assert_eq!(emails.len(), 1);
    assert_eq!(emails[0]["from"], "Acme <hi@example.com>");
    assert_eq!(emails[0]["to"], json!(["ada@example.org"]));
    assert_eq!(emails[0]["subject"], "Hi Ada");
    assert_eq!(emails[0]["html"], "<p>&lt;3</p>");
    assert_eq!(emails[0]["text"], "<3");
    assert_eq!(emails[0]["cc"], json!(["boss@example.org"]));
    let mail = find(&run, "mail");
    let id = app.values("select to_jsonb(id) from messages").await;
    assert_eq!(mail["email_id"], id[0]);
    assert_eq!(mail["output"]["provider"], "flare");
}

#[tokio::test]
async fn an_email_step_without_a_sender_or_an_address_explains_itself() {
    let app = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let mail = || step("mail", "email", json!({"subject": "Hi", "body": "Hi"}));
    let run = app
        .once(vec![mail(), in_app("bell", "Still here")], json!({}))
        .await;
    assert_eq!(run["status"], "failed");
    assert_eq!(run["status_reason"], "sender_missing");
    assert_eq!(statuses(&run), ["failed", "completed"]);
    let events = app.count("select count(*) from event_outbox where type = 'workflow.failed'");
    assert_eq!(events.await, 1);
    app.sender().await;
    app.workflow("silent", vec![mail()]).await;
    app.trigger("silent", json!("nobody"), json!({})).await;
    app.settle().await;
    let run = app.run("silent").await;
    assert_eq!(run["status"], "completed");
    assert_eq!(find(&run, "mail")["output"]["reason"], "no_email_address");
    let foreign = json!({"subject": "Hi", "body": "Hi", "from": "hi@unknown.test"});
    app.workflow("foreign", vec![step("mail", "email", foreign)])
        .await;
    app.trigger("foreign", json!("ada"), json!({})).await;
    app.settle().await;
    assert_eq!(
        app.run("foreign").await["status_reason"],
        "domain_not_verified"
    );
    assert!(app.emails().await.is_empty());
}

#[tokio::test]
async fn a_rendering_error_names_the_step_the_field_and_the_variable() {
    let app = Fixture::new().await;
    let run = app
        .once(
            vec![in_app("hello", "Hi {{payload.nmae}}")],
            json!({"name": "Ada"}),
        )
        .await;
    assert_eq!(run["status"], "failed");
    let hello = find(&run, "hello");
    assert_eq!(hello["error"]["code"], "render_failed");
    let message = text(&hello["error"], "message");
    for part in ["hello", "body", "payload.nmae"] {
        assert!(message.contains(part), "{message}");
    }
    assert_eq!(
        hello["output"]["render_error"],
        json!({"step": "hello", "field": "body", "variable": "payload.nmae", "message": message})
    );
}

#[tokio::test]
async fn an_in_app_step_fills_the_inbox() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let controls = json!({"subject": "Order {{payload.id}}", "body": "It left.", "avatar": "https://example.com/a.png",
        "redirect": {"url": "/orders/{{payload.id}}", "target": "_self"},
        "primaryAction": {"label": "See", "redirect": {"url": "https://example.com"}},
        "secondaryAction": {"label": ""}, "data": {"id": "{{payload.id}}"}});
    let mut body = workflow("order", vec![step("bell", "in_app", controls)]);
    body["tags"] = json!(["orders"]);
    body["severity"] = json!("high");
    app.post("/v1/workflows", body).await;
    app.trigger("order", json!("ada"), json!({"id": 7})).await;
    app.settle().await;
    let item = &app.values("select to_jsonb(i) from inbox_items i").await[0];
    assert_eq!(item["subject"], "Order 7");
    assert_eq!(
        item["redirect"],
        json!({"url": "/orders/7", "target": "_self"})
    );
    assert_eq!(item["primary_action"]["label"], "See");
    assert!(item["secondary_action"].is_null());
    assert_eq!(item["data"], json!({"id": "7"}));
    assert_eq!(item["tags"], json!(["orders"]));
    assert_eq!(item["severity"], "high");
    let run = app.run("order").await;
    assert_eq!(find(&run, "bell")["output"]["notification_id"], item["id"]);
    let link = json!({"body": "x", "redirect": {"url": "javascript:alert(1)"}});
    app.workflow("script", vec![step("bell", "in_app", link)])
        .await;
    app.trigger("script", json!("ada"), json!({})).await;
    app.settle().await;
    assert_eq!(app.run("script").await["status_reason"], "invalid_step");
}

#[tokio::test]
async fn a_delay_holds_the_run_until_its_time() {
    let app = Fixture::new().await;
    let run = app
        .once(vec![delay("wait", 10), in_app("hello", "Hi")], json!({}))
        .await;
    assert_eq!(run["status"], "running");
    assert_eq!(statuses(&run), ["waiting", "pending"]);
    assert_eq!(find(&run, "wait")["resumes_at"], run["next_step_at"]);
    let due = app.count(
        "select count(*) from workflow_executions where next_step_at - now() between interval '9 minutes' and interval '10 minutes'",
    );
    assert_eq!(due.await, 1);
    app.settle().await;
    assert_eq!(app.run("once").await["status"], "running");
    app.wake().await;
    let run = app.run("once").await;
    assert_eq!(run["status"], "completed");
    assert_eq!(statuses(&run), ["completed", "completed"]);
}

#[tokio::test]
async fn a_delay_can_take_its_time_from_the_payload() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let wait = step(
        "wait",
        "delay",
        json!({"type": "dynamic", "dynamicKey": "payload.at"}),
    );
    app.workflow("later", vec![wait]).await;
    let in_a_day = chrono::Utc::now() + chrono::Duration::days(1);
    for (at, status) in [
        (json!("2020-01-01T00:00:00Z"), "completed"),
        (json!({"amount": 1, "unit": "days"}), "running"),
        (json!(in_a_day), "running"),
        (json!("tomorrow"), "failed"),
    ] {
        app.sql("delete from workflow_runs").await;
        app.trigger("later", json!("ada"), json!({"at": at})).await;
        app.settle().await;
        assert_eq!(app.run("later").await["status"], status, "{at}");
    }
}

#[tokio::test]
async fn a_digest_gathers_the_events_of_one_subscriber_and_key() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.subscriber("grace").await;
    let digest = step(
        "gather",
        "digest",
        json!({"amount": 5, "unit": "minutes", "digestKey": "payload.team"}),
    );
    let body =
        "{{digest.eventCount}}:{% for event in digest.events %}{{event.payload.n}}{% endfor %}";
    app.workflow("comments", vec![digest, in_app("hello", body)])
        .await;
    for (to, team, n) in [
        ("ada", "a", 1),
        ("ada", "a", 2),
        ("ada", "b", 3),
        ("grace", "a", 4),
        ("ada", "a", 5),
    ] {
        app.trigger("comments", json!(to), json!({"team": team, "n": n}))
            .await;
        app.settle().await;
    }
    let merged =
        app.count("select count(*) from workflow_executions where status_reason = 'merged'");
    assert_eq!(merged.await, 2);
    app.wake().await;
    let bodies = app
        .values("select to_jsonb(subscriber_id || ' ' || body) from inbox_items order by body")
        .await;
    assert_eq!(bodies, ["ada 1:3", "grace 1:4", "ada 3:125"]);
    app.trigger("comments", json!("ada"), json!({"team": "a", "n": 6}))
        .await;
    app.settle().await;
    let open = app.count("select count(*) from workflow_executions where status = 'waiting'");
    assert_eq!(open.await, 1);
}

#[tokio::test]
async fn canceling_the_first_event_of_a_digest_keeps_the_others() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let digest = step("gather", "digest", json!({"amount": 5, "unit": "minutes"}));
    app.workflow(
        "comments",
        vec![digest, in_app("hello", "{{digest.eventCount}} events")],
    )
    .await;
    let mut started = Vec::new();
    for _ in 0..3 {
        started.push(app.trigger("comments", json!("ada"), json!({})).await);
        app.settle().await;
    }
    let path = format!("/v1/events/trigger/{}", text(&started[0], "transactionId"));
    app.request("DELETE", &path, serde_json::Value::Null)
        .await
        .expect(200);
    app.wake().await;
    let bodies = app.values("select to_jsonb(body) from inbox_items").await;
    assert_eq!(bodies, ["2 events"]);
}

#[tokio::test]
async fn a_throttle_stops_the_runs_above_its_limit() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.subscriber("grace").await;
    let throttle = step(
        "limit",
        "throttle",
        json!({"amount": 1, "unit": "hours", "threshold": 2}),
    );
    app.workflow("alert", vec![throttle, in_app("hello", "Hot")])
        .await;
    for to in ["ada", "ada", "ada", "grace"] {
        app.trigger("alert", json!(to), json!({})).await;
        app.settle().await;
    }
    let reasons: Vec<_> = app
        .runs("alert")
        .await
        .iter()
        .map(|run| run["status_reason"].clone())
        .collect();
    assert_eq!(json!(reasons), json!([null, null, "throttled", null]));
    app.sql("update workflow_throttles set ends_at = now() - interval '1 second'")
        .await;
    app.trigger("alert", json!("ada"), json!({})).await;
    app.settle().await;
    assert_eq!(app.count("select count(*) from inbox_items").await, 4);
}

#[tokio::test]
async fn an_http_step_signs_its_request_and_shares_the_answer() {
    let (app, server) = Fixture::with_server().await;
    server.answers(200, json!({"plan": "gold"}));
    let controls = json!({"method": "post", "url": format!("{}/lookup", server.url),
        "headers": [{"key": "X-Team", "value": "{{payload.team}}"}], "body": [{"key": "id", "value": "{{subscriber.subscriberId}}"}]});
    let steps = vec![
        step("lookup", "http_request", controls),
        in_app(
            "hello",
            "{{steps.lookup.body.plan}} {{steps.lookup.status}}",
        ),
    ];
    let run = app.once(steps, json!({"team": "ops"})).await;
    assert_eq!(run["status"], "completed", "{run}");
    let bodies = app.values("select to_jsonb(body) from inbox_items").await;
    assert_eq!(bodies, ["gold 200"]);
    let call = &server.calls()[0];
    assert_eq!(call.method, "POST");
    assert_eq!(call.json(), json!({"id": "ada"}));
    assert_eq!(call.header("x-team"), "ops");
    let secret = app.get("/workflows/signing-secret").await;
    let id = call.header("svix-id");
    let head = format!("{id}.{}.", call.header("svix-timestamp"));
    let key = STANDARD
        .decode(text(&secret, "secret").trim_start_matches("whsec_"))
        .unwrap();
    let expected = hmac_sha256(&key, &[head.as_bytes(), call.body.as_bytes()]);
    let given = call.header("svix-signature").trim_start_matches("v1,");
    assert_eq!(STANDARD.decode(given).unwrap(), expected);
}

#[tokio::test]
async fn an_http_step_tries_again_then_ends_the_run() {
    let (app, server) = Fixture::with_server().await;
    let call = |extra: bool| {
        let controls = json!({"url": format!("{}/hook", server.url), "continueOnFailure": extra});
        vec![
            step("hook", "http_request", controls),
            in_app("hello", "After"),
        ]
    };
    server.answers(503, json!({}));
    server.answers(200, json!({}));
    let run = app.once(call(false), json!({})).await;
    assert_eq!(run["status"], "running");
    assert_eq!(find(&run, "hook")["error"]["code"], "request_failed");
    app.wake().await;
    assert_eq!(app.run("once").await["status"], "completed");
    let calls = server.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(
        calls[0].header("idempotency-key"),
        calls[1].header("idempotency-key")
    );
    for (name, go_on) in [("strict", false), ("relaxed", true)] {
        server.answers(404, json!({"error": "gone"}));
        app.workflow(name, call(go_on)).await;
        app.trigger(name, json!("ada"), json!({})).await;
        app.settle().await;
        let run = app.run(name).await;
        assert_eq!(run["status"], "failed");
        assert_eq!(run["status_reason"], "request_refused");
        let after = if go_on { "completed" } else { "skipped" };
        assert_eq!(statuses(&run), ["failed", after]);
        assert_eq!(find(&run, "hook")["output"]["body"]["error"], "gone");
    }
}

#[tokio::test]
async fn an_http_step_cannot_reach_a_private_address() {
    let app = Fixture::new().await;
    let hook = step(
        "hook",
        "http_request",
        json!({"url": "http://127.0.0.1/admin"}),
    );
    app.once(vec![hook], json!({})).await;
    app.wake().await;
    app.wake().await;
    let run = app.run("once").await;
    assert_eq!(run["status"], "failed");
    assert!(text(&run, "error").contains("non-public"), "{run}");
}

#[tokio::test]
async fn a_condition_can_skip_a_step() {
    let app = Fixture::new().await;
    let when = |plan: &str| json!({"body": plan, "skip": {"!=": [{"var": "payload.plan"}, plan]}});
    let steps = vec![
        step("free", "in_app", when("free")),
        step("gold", "in_app", when("gold")),
        step(
            "unread",
            "in_app",
            json!({"body": "Again", "skip": {"var": "steps.gold.read"}}),
        ),
    ];
    let run = app.once(steps, json!({"plan": "gold"})).await;
    assert_eq!(statuses(&run), ["skipped", "completed", "completed"]);
    assert_eq!(find(&run, "free")["output"]["reason"], "condition");
}

#[tokio::test]
async fn overrides_change_one_step_or_one_channel() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![in_app("one", "One"), in_app("two", "Two")])
        .await;
    let overrides = json!({"in_app": {"subject": "Title"}, "steps": {"two": {"body": "Changed {{payload.n}}"}}});
    let body = json!({"name": "welcome", "to": "ada", "payload": {"n": 1}, "overrides": overrides});
    app.post("/v1/events/trigger", body).await;
    app.settle().await;
    let seen = app
        .values("select to_jsonb(subject || '/' || body) from inbox_items order by created_at")
        .await;
    assert_eq!(seen, ["Title/One", "Title/Changed 1"]);
}

#[tokio::test]
async fn preferences_decide_which_channels_run() {
    let app = Fixture::new().await;
    app.sender().await;
    app.subscriber("ada").await;
    let mail = || step("mail", "email", json!({"subject": "Hi", "body": "Hi"}));
    let mut critical = workflow("critical", vec![mail()]);
    critical["critical"] = json!(true);
    app.post("/v1/workflows", critical).await;
    app.workflow("news", vec![mail(), in_app("bell", "Hi")])
        .await;
    let off = json!({"channels": {"email": false}});
    app.request("PUT", "/v1/subscribers/ada/preferences", off)
        .await
        .expect(200);
    for name in ["critical", "news"] {
        app.trigger(name, json!("ada"), json!({})).await;
    }
    app.settle().await;
    let news = app.run("news").await;
    assert_eq!(statuses(&news), ["skipped", "completed"]);
    let choice = &find(&news, "mail")["output"];
    assert_eq!(choice["reason"], "preference");
    assert_eq!(choice["preference"]["source"], "subscriber global");
    assert_eq!(statuses(&app.run("critical").await), ["completed"]);
    assert_eq!(app.emails().await.len(), 1);
}

use crate::support::{Fixture, chain, delay, email, id, trigger};
use serde_json::{Value, json};

#[tokio::test]
async fn event_definitions_follow_their_life_cycle() {
    let app = Fixture::new().await;
    let created = app
        .request(
            "POST",
            "/events",
            json!({"name": "user.created", "schema": {"plan": "string"}}),
        )
        .await
        .expect(201);
    assert_eq!(created["object"], "event");
    let found = app.get("/events/user.created").await;
    assert_eq!(found["id"], created["id"]);
    assert_eq!(found["schema"], json!({"plan": "string"}));
    let path = format!("/events/{}", id(&created));
    app.request("PATCH", &path, json!({"schema": null}))
        .await
        .expect(200);
    assert_eq!(app.get(&path).await["schema"], Value::Null);
    assert_eq!(app.request("PATCH", &path, json!({})).await.status, 422);
    for (body, status) in [
        (json!({"name": "user.created"}), 409),
        (json!({"name": "resend:sent"}), 422),
        (json!({"name": "x", "schema": {"a": "list"}}), 422),
        (json!({}), 422),
    ] {
        assert_eq!(app.request("POST", "/events", body).await.status, status);
    }
    assert_eq!(
        app.get("/events").await["data"].as_array().unwrap().len(),
        1
    );
    let gone = app
        .request("DELETE", "/events/user.created", Value::Null)
        .await
        .expect(200);
    assert_eq!(gone["deleted"], true);
    assert_eq!(app.request("GET", &path, Value::Null).await.status, 404);
}

#[tokio::test]
async fn sending_an_event_checks_its_schema_and_its_recipient() {
    let app = Fixture::new().await;
    app.request(
        "POST",
        "/events",
        json!({"name": "order", "schema": {"total": "number"}}),
    )
    .await
    .expect(201);
    let send = |body: Value| app.request("POST", "/events/send", body);
    let sent =
        send(json!({"event": "order", "email": "New@Example.org", "payload": {"total": "12"}}))
            .await;
    assert_eq!(sent.status, 202);
    assert!(sent.headers.get("idempotent-replayed").is_none());
    assert_eq!(sent.json["event"], "order");
    let (name, data, address): (String, Value, String) = sqlx::query_as(
        "select e.name, e.data, c.email from automation_events e join contacts c on c.id = e.contact_id",
    )
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    assert_eq!(
        (name.as_str(), address.as_str()),
        ("order", "new@example.org")
    );
    assert_eq!(data, json!({"total": 12}));
    let wrong =
        send(json!({"event": "order", "email": "a@example.org", "payload": {"total": "many"}}))
            .await
            .expect(422);
    assert!(
        wrong["message"]
            .as_str()
            .unwrap()
            .contains("`payload.total` must be a number")
    );
    let contact = app.contact("known@example.org").await;
    send(json!({"event": "order", "contact_id": contact}))
        .await
        .expect(202);
    for (body, status) in [
        (json!({"event": "order"}), 422),
        (
            json!({"event": "order", "email": "a@example.org", "contact_id": contact}),
            422,
        ),
        (json!({"event": "order", "email": "nonsense"}), 422),
        (
            json!({"event": "order", "contact_id": uuid::Uuid::new_v4()}),
            404,
        ),
        (
            json!({"event": "order", "email": "a@example.org", "payload": {"text": "a\u{0}b"}}),
            422,
        ),
        (
            json!({"event": "order", "email": "a@example.org", "payload": {"text": "x".repeat(70_000)}}),
            422,
        ),
    ] {
        assert_eq!(send(body.clone()).await.status, status, "{body}");
    }
    let (_, scoped) = app.create_key(app.tenant(), "sending_access", None).await;
    let bearer = format!("Bearer {scoped}");
    let refused = app
        .call_with(
            &app.router,
            "POST",
            "/events/send",
            Some(json!({"event": "order", "email": "a@example.org"})),
            &[("authorization", &bearer)],
        )
        .await;
    assert_eq!(refused.status, 401);
}

#[tokio::test]
async fn an_idempotent_event_is_recorded_once() {
    let app = Fixture::new().await;
    let send = async |event: &str, email: &str, total: u32| {
        app.call_with(
            &app.router,
            "POST",
            "/events/send",
            Some(json!({"event": event, "email": email, "payload": {"total": total}})),
            &[("idempotency-key", "order/1")],
        )
        .await
    };
    let first = send("order", "ada@example.org", 1).await;
    assert_eq!(first.headers["idempotent-replayed"], "false");
    let second = send("order", "Ada@example.org", 2).await;
    assert_eq!(second.headers["idempotent-replayed"], "true");
    assert_eq!(first.json, second.json);
    send("refund", "ada@example.org", 1).await;
    send("order", "bob@example.org", 1).await;
    assert_eq!(app.count("select count(*) from automation_events").await, 3);
    let results =
        futures::future::join_all((0..5).map(|_| send("race", "ada@example.org", 1))).await;
    assert!(
        results
            .iter()
            .all(|response| [202, 409].contains(&response.status.as_u16()))
    );
    assert_eq!(
        app.count("select count(*) from automation_events where name = 'race'")
            .await,
        1
    );
}

#[tokio::test]
async fn automations_follow_their_life_cycle() {
    let app = Fixture::new().await;
    let steps = json!([trigger("user.created"), email("hello")]);
    let connections = json!([{"from": "start", "to": "hello", "type": "default"}]);
    let body = json!({"name": "Welcome series", "steps": steps, "connections": connections});
    let created = id(&app.request("POST", "/automations", body).await.expect(201));
    let path = format!("/automations/{created}");
    let found = app.get(&path).await;
    assert_eq!(found["object"], "automation");
    assert_eq!(found["status"], "disabled");
    assert_eq!(found["steps"], steps);
    assert_eq!(found["connections"], connections);
    assert!(found.get("signing_secret").is_none());

    app.request(
        "PATCH",
        &path,
        json!({"status": "enabled", "name": "Hello"}),
    )
    .await
    .expect(200);
    let listed = app.get("/automations?status=enabled").await;
    assert_eq!(listed["data"][0]["name"], "Hello");
    assert_eq!(
        app.get("/automations?status=disabled").await["data"],
        json!([])
    );
    let graph = json!({"steps": [trigger("user.created"), delay("pause", "1 day")], "connections": chain(&["start", "pause"])});
    let refused = app.request("PATCH", &path, graph.clone()).await.expect(422);
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("enabled automation")
    );
    for bad in [
        json!({}),
        json!({"steps": steps}),
        json!({"name": ""}),
        json!({"status": "paused"}),
    ] {
        assert_eq!(app.request("PATCH", &path, bad).await.status, 422);
    }

    let copy = id(&app
        .request("POST", &format!("{path}/duplicate"), Value::Null)
        .await
        .expect(201));
    let copied = app.get(&format!("/automations/{copy}")).await;
    assert_eq!(
        (copied["name"].as_str(), copied["status"].as_str()),
        (Some("Hello (Copy)"), Some("disabled"))
    );
    assert_eq!(copied["steps"], steps);
    app.request("PATCH", &format!("/automations/{copy}"), graph)
        .await
        .expect(200);
    let copied = app.get(&format!("/automations/{copy}")).await;
    assert_eq!(
        (
            copied["revision"].as_i64(),
            copied["steps"][1]["key"].as_str()
        ),
        (Some(2), Some("pause"))
    );

    let stopped = app
        .request("POST", &format!("{path}/stop"), Value::Null)
        .await
        .expect(200);
    assert_eq!(stopped["status"], "disabled");
    let wrong = app
        .request("POST", &format!("{path}/stop"), json!({"drain": "yes"}))
        .await
        .expect(422);
    assert_eq!(wrong["message"], "The `drain` field must be a `boolean`.");
    assert_eq!(
        app.request("DELETE", &path, Value::Null).await.expect(200)["deleted"],
        true
    );
    assert_eq!(app.request("GET", &path, Value::Null).await.status, 404);
}

#[tokio::test]
async fn an_automation_is_checked_before_it_is_saved_and_enabled() {
    let app = Fixture::new().await;
    app.template("strict", "Hi", "{{code}}", json!({"code": null}))
        .await;
    let step = |kind: &str, config: Value| json!({"key": "x", "type": kind, "config": config});
    let unknown = uuid::Uuid::new_v4();
    for (status, step, expected) in [
        (
            "disabled",
            step("send_email", json!({"template": {"id": "nope"}})),
            "Step \"x\": the template \"nope\" does not exist or is not published.",
        ),
        (
            "disabled",
            step(
                "send_email",
                json!({"template": {"id": "welcome"}, "topic_id": unknown}),
            ),
            "Step \"x\": the topic",
        ),
        (
            "disabled",
            step("add_to_segment", json!({"segment_id": unknown})),
            "Step \"x\": the segment",
        ),
        (
            "disabled",
            step("contact_update", json!({"properties": {"tier": "gold"}})),
            "Step \"x\": the contact property \"tier\"",
        ),
        (
            "disabled",
            step("webhook", json!({"url": "http://127.0.0.1/a"})),
            "Step \"x\": URL resolves to a non-public address.",
        ),
        (
            "enabled",
            step("send_email", json!({"template": {"id": "welcome"}})),
            "Step \"x\": set a `from` address here or a default one on the template.",
        ),
        (
            "enabled",
            step(
                "send_email",
                json!({"template": {"id": "strict"}, "from": "a@example.com"}),
            ),
            "Step \"x\": the template variable \"code\" has no fallback",
        ),
    ] {
        let body = json!({"name": "A", "status": status, "steps": [trigger("e"), step], "connections": chain(&["start", "x"])});
        let refused = app.request("POST", "/automations", body).await.json;
        let message = refused["message"].as_str().unwrap_or_default();
        assert!(
            message.starts_with(expected),
            "{message} should be {expected}"
        );
    }
    assert_eq!(app.count("select count(*) from automations").await, 0);
}

#[tokio::test]
async fn enabling_needs_a_verified_sender_outside_capture_mode() {
    let app = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let body = |from: &str| {
        json!({"name": "A", "status": "enabled", "connections": chain(&["start", "x"]),
            "steps": [trigger("e"), {"key": "x", "type": "send_email", "config": {"template": {"id": "welcome"}, "from": from}}]})
    };
    let refused = app
        .request("POST", "/automations", body("a@other.com"))
        .await
        .expect(422);
    assert_eq!(
        refused["message"],
        "Step \"x\": the `other.com` domain is not verified."
    );
    app.request("POST", "/automations", body("a@example.com"))
        .await
        .expect(201);
}

#[tokio::test]
async fn a_run_names_its_contact_and_steps() {
    let app = Fixture::new().await;
    let mut pause = delay("pause", "1 day");
    pause["name"] = json!("Let them settle in");
    let automation = app.simple(vec![trigger("user.created"), pause]).await;
    app.send("user.created", "ada@example.org", json!({})).await;
    app.settle().await;
    let listed = app.runs(automation).await.remove(0);
    assert_eq!(listed["contact"]["email"], "ada@example.org");
    let run = app
        .get(&format!("/automations/{automation}/runs/{}", id(&listed)))
        .await;
    assert_eq!(run["contact"], listed["contact"]);
    assert_eq!(run["steps"][0].get("name"), None);
    assert_eq!(run["steps"][1]["name"], "Let them settle in");
}

#[tokio::test]
async fn another_tenant_sees_nothing() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![trigger("user.created"), delay("pause", "1 day")])
        .await;
    app.request("POST", "/events", json!({"name": "user.created"}))
        .await
        .expect(201);
    app.send("user.created", "ada@example.org", json!({})).await;
    app.settle().await;
    let run = id(&app.runs(automation).await[0]);
    let (_, key) = app
        .create_key(app.production_tenant(), "full_access", None)
        .await;
    let bearer = format!("Bearer {key}");
    let other = async |method: &str, path: String, body: Value| {
        let body = (!body.is_null()).then_some(body);
        app.call_with(
            &app.router,
            method,
            &path,
            body,
            &[("authorization", &bearer)],
        )
        .await
    };
    let base = format!("/automations/{automation}");
    for (method, path, body) in [
        ("GET", base.clone(), Value::Null),
        ("PATCH", base.clone(), json!({"name": "Mine"})),
        ("DELETE", base.clone(), Value::Null),
        ("POST", format!("{base}/duplicate"), Value::Null),
        ("POST", format!("{base}/stop"), Value::Null),
        ("GET", format!("{base}/runs"), Value::Null),
        ("GET", format!("{base}/runs/{run}"), Value::Null),
        ("POST", format!("{base}/runs/{run}/cancel"), Value::Null),
        ("POST", format!("{base}/runs/{run}/retry"), Value::Null),
        ("GET", "/events/user.created".into(), Value::Null),
        ("DELETE", "/events/user.created".into(), Value::Null),
        (
            "POST",
            "/events/send".into(),
            json!({"event": "user.created", "contact_id": app.contact("bob@example.org").await}),
        ),
    ] {
        assert_eq!(
            other(method, path.clone(), body).await.status,
            404,
            "{method} {path}"
        );
    }
    for path in ["/automations", "/events"] {
        assert_eq!(
            other("GET", path.into(), Value::Null).await.expect(200)["data"],
            json!([])
        );
    }
    other(
        "POST",
        "/events/send".into(),
        json!({"event": "user.created", "email": "ada@example.org"}),
    )
    .await
    .expect(202);
    app.settle().await;
    assert_eq!(app.runs(automation).await.len(), 1);
}

#[tokio::test]
async fn the_list_of_runs_says_where_each_one_is() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![trigger("go"), delay("pause", "1 day"), email("hello")])
        .await;
    for address in ["ada@example.org", "bob_1@example.org", "bobx1@example.org"] {
        app.send("go", address, json!({})).await;
    }
    app.settle().await;
    sqlx::query("update automation_runs set error = 'The daily limit is reached.' where contact_id = (select id from contacts where email = 'ada@example.org')")
        .execute(&app.app.db)
        .await
        .unwrap();
    let runs = format!("/automations/{automation}/runs");
    let found = async |query: &str| {
        let listed = app.get(&format!("{runs}?{query}")).await;
        listed["data"].as_array().unwrap().clone()
    };
    let ada = found("q=%20ADA@").await;
    assert_eq!(ada.len(), 1);
    assert_eq!(
        (&ada[0]["current_step"], &ada[0]["error"]),
        (&json!("pause"), &json!("The daily limit is reached."))
    );
    let one = app
        .get(&format!("{runs}/{}", ada[0]["id"].as_str().unwrap()))
        .await;
    assert!(ada[0]["next_step_at"].is_string());
    for (name, value) in ada[0].as_object().unwrap() {
        assert_eq!(&one[name], value, "{name}");
    }
    assert_eq!(found("q=bob_1").await.len(), 1);
    assert_eq!(found("q=example.org&limit=2").await.len(), 2);
    assert_eq!(found("q=").await.len(), 3);
    assert_eq!(found("q=nobody").await, Vec::<Value>::new());

    app.rewind("2 days").await;
    app.settle().await;
    let done = found("q=bob_1&status=completed").await;
    assert_eq!(done.len(), 1);
    for name in ["current_step", "next_step_at", "error"] {
        assert_eq!(done[0][name], Value::Null, "{name}");
    }
    assert_eq!(found("q=bob_1&status=running").await.len(), 0);
    let wrong = format!("{runs}?q=ada&limit=0");
    app.request("GET", &wrong, Value::Null).await.expect(422);
    let (_, foreign) = app
        .create_key(app.production_tenant(), "full_access", None)
        .await;
    let bearer = format!("Bearer {foreign}");
    let path = format!("{runs}?q=ada");
    app.call_with(
        &app.router,
        "GET",
        &path,
        None,
        &[("authorization", &bearer)],
    )
    .await
    .expect(404);
}

#[tokio::test]
async fn received_events_show_what_they_started() {
    let app = Fixture::new().await;
    let steps = vec![trigger("order"), delay("later", "1 day")];
    let automation = app.simple(steps).await;
    app.send("order", "ada@example.org", json!({"total": 12}))
        .await;
    app.send("refund", "bob@example.org", json!({})).await;
    app.settle().await;
    let all = app.get("/events/received").await;
    let rows = all["data"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["event"], "refund");
    let order = app.get("/events/received?event=order").await["data"].clone();
    assert_eq!(order.as_array().unwrap().len(), 1);
    let order = &order[0];
    assert_eq!(order["payload"], json!({"total": 12}));
    assert_eq!(order["contact"]["email"], "ada@example.org");
    let contact = order["contact"]["id"].as_str().unwrap();
    let path = format!("/events/received?contact_id={contact}&limit=1");
    let mine = app.get(&path).await;
    assert_eq!(mine["data"][0]["id"], order["id"]);
    assert_eq!(mine["has_more"], false);
    let started = [&rows[0], &rows[1]]
        .iter()
        .flat_map(|row| row["runs"].as_array().unwrap().clone())
        .collect::<Vec<Value>>();
    assert_eq!(started.len(), 1, "{all}");
    assert_eq!(started[0]["automation_id"], json!(automation));
    assert_eq!(started[0]["status"], "running");
    let (_, key) = app
        .create_key(app.production_tenant(), "full_access", None)
        .await;
    let bearer = format!("Bearer {key}");
    let headers = [("authorization", bearer.as_str())];
    let foreign = app
        .call_with(&app.router, "GET", "/events/received", None, &headers)
        .await
        .expect(200);
    assert_eq!(foreign["data"], json!([]));
}

use crate::support::{Fixture, in_app, step, text, workflow};
use serde_json::{Value, json};

#[tokio::test]
async fn subscribers_are_saved_found_and_replaced() {
    let app = Fixture::new().await;
    let profile =
        json!({"subscriberId": "ada", "email": "ada@example.org", "data": {"plan": "gold"}});
    let saved = app.post("/v1/subscribers", profile).await;
    assert_eq!(saved["subscriber_id"], "ada");
    assert_eq!(saved["profile"]["timezone"], "UTC");
    assert_eq!(saved["preferences"], json!({}));
    app.post(
        "/v1/subscribers",
        json!({"subscriberId": "grace", "locale": "fr_FR"}),
    )
    .await;
    let again = app
        .post("/v1/subscribers", json!({"subscriberId": "ada"}))
        .await;
    assert_eq!(again["id"], saved["id"]);
    assert!(again["profile"].get("email").is_none());
    assert_eq!(
        app.get("/v1/subscribers/ada").await["profile"],
        again["profile"]
    );
    let found = app.get("/v1/subscribers?q=grac").await;
    assert_eq!(found["data"].as_array().unwrap().len(), 1);
    assert_eq!(
        app.get("/v1/subscribers").await["data"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for body in [
        json!({}),
        json!({"subscriberId": ""}),
        json!({"subscriberId": "x", "email": "x"}),
        json!({"subscriberId": "x", "locale": "fr"}),
        json!({"subscriberId": "x", "more": 1}),
    ] {
        let answer = app.request("POST", "/v1/subscribers", body.clone()).await;
        assert_eq!(answer.status, 400, "{body}");
    }
    for path in [
        "/v1/subscribers/none",
        "/v1/subscribers/none/preferences",
        "/v1/subscribers/none/inbox-token",
    ] {
        assert_eq!(app.request("GET", path, Value::Null).await.status, 404);
    }
    assert_eq!(
        app.request("GET", "/v1/subscribers?limit=0", Value::Null)
            .await
            .status,
        400
    );
}

#[tokio::test]
async fn preferences_are_saved_by_layer_and_explained() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let mut news = workflow("news", vec![in_app("bell", "Hi")]);
    news["defaults"] = json!({"email": false});
    app.post("/v1/workflows", news).await;
    let mut critical = workflow("critical", vec![]);
    critical["critical"] = json!(true);
    app.post("/v1/workflows", critical).await;
    let path = "/v1/subscribers/ada/preferences";
    let set = |body: Value| app.request("PUT", path, body);
    set(json!({"channels": {"email": true, "sms": false}}))
        .await
        .expect(200);
    let saved = set(json!({"workflowId": "news", "channels": {"email": false}}))
        .await
        .expect(200);
    assert_eq!(
        saved,
        json!({"global": {"email": true, "sms": false}, "news": {"email": false}})
    );
    let shown = app.get(path).await;
    let workflows = shown["workflows"].as_array().unwrap();
    assert_eq!(workflows.len(), 1);
    let resolved = &workflows[0]["resolved"];
    assert_eq!(resolved["email"]["source"], "subscriber workflow");
    assert_eq!(resolved["sms"]["enabled"], false);
    assert_eq!(resolved["push"]["source"], "system default");
    let refused = set(json!({"workflowId": "critical", "channels": {"email": false}})).await;
    assert_eq!(
        refused.expect(400)["message"],
        "Critical workflows ignore subscriber preferences"
    );
    assert_eq!(
        set(json!({"workflowId": "none", "channels": {}}))
            .await
            .status,
        404
    );
    assert_eq!(set(json!({"channels": {"fax": true}})).await.status, 400);
    assert_eq!(set(json!({"channels": {"email": "yes"}})).await.status, 400);
}

#[tokio::test]
async fn a_batch_answers_for_every_row() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let body = json!({"subscribers": [
        {"subscriber_id": "ada", "first_name": "Augusta", "timezone": "Africa/Abidjan"},
        {"subscriber_id": "grace", "email": "not-an-email"},
        {"subscriber_id": "linus", "data": {"plan": "free"}},
        {"subscriber_id": "linus"},
        {"email": "x@example.org"},
        "text",
    ]});
    let headers = [("idempotency-key", "batch-1")];
    let send = |body: Value| {
        app.call_with(
            &app.router,
            "POST",
            "/subscribers/batch",
            Some(body),
            &headers,
        )
    };
    let done = send(body.clone()).await.expect(200);
    let statuses: Vec<&str> = done["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| text(row, "status"))
        .collect();
    assert_eq!(
        statuses,
        ["updated", "failed", "created", "failed", "failed", "failed"]
    );
    assert!(text(&done["data"][1]["error"], "message").contains("email"));
    assert_eq!(done["data"][3]["subscriber_id"], "linus");
    assert_eq!(send(body).await.expect(200), done);
    let ada = app.get("/v1/subscribers/ada").await;
    assert_eq!(ada["profile"]["firstName"], "Augusta");
    assert_eq!(app.count("select count(*) from subscribers").await, 2);
    let many: Vec<Value> = (0..500)
        .map(|n| json!({"subscriber_id": format!("u{n}")}))
        .collect();
    app.request("POST", "/subscribers/batch", json!({"subscribers": many}))
        .await
        .expect(200);
    for body in [
        json!({}),
        json!({"subscribers": []}),
        json!({"subscribers": vec![json!({"subscriber_id": "a"}); 501]}),
    ] {
        assert_eq!(
            app.request("POST", "/subscribers/batch", body).await.status,
            422
        );
    }
}

#[tokio::test]
async fn the_inbox_token_belongs_to_one_subscriber() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("hello", vec![step("bell", "in_app", json!({"body": "Hi"}))])
        .await;
    let issued = app.get("/v1/subscribers/ada/inbox-token").await;
    assert_eq!(issued["subscriberId"], "ada");
    assert_eq!(issued["applicationIdentifier"], json!(app.development));
    assert!(issued["backendUrl"].is_string() && issued["expiresAt"].is_string());
    app.trigger("hello", json!(["ada", "grace"]), json!({}))
        .await;
    app.settle().await;
    let token = text(&issued, "token");
    let feed = app.inbox(token, "GET", "/inbox/notifications", Value::Null);
    assert_eq!(feed.await.expect(200)["data"].as_array().unwrap().len(), 1);
    let read_all = "/inbox/notifications/read";
    app.set_role("viewer").await;
    let issued = app
        .as_owner("GET", "/v1/subscribers/ada/inbox-token", Value::Null)
        .await
        .expect(200);
    let looking = text(&issued, "token");
    let feed = app.inbox(looking, "GET", "/inbox/notifications", Value::Null);
    assert_eq!(feed.await.expect(200)["data"].as_array().unwrap().len(), 1);
    let refused = app.inbox(looking, "POST", read_all, json!({})).await;
    assert_eq!(refused.status, 403);
    assert_eq!(refused.json["name"], "restricted_inbox_token");
    let allowed = app.inbox(token, "POST", read_all, json!({})).await;
    assert!(allowed.status.is_success(), "{}", allowed.json);
}

#[tokio::test]
async fn a_trigger_and_a_batch_change_only_what_they_name() {
    let app = Fixture::new().await;
    app.workflow("hello", vec![step("bell", "in_app", json!({"body": "Hi"}))])
        .await;
    app.post(
        "/v1/subscribers",
        json!({"subscriberId": "ada", "firstName": "Ada", "email": "ada@example.org", "locale": "fr_FR",
            "timezone": "Africa/Abidjan", "data": {"plan": "gold", "seats": 3}}),
    )
    .await;
    let profile = async || app.get("/v1/subscribers/ada").await["profile"].clone();
    let before = profile().await;
    app.trigger("hello", json!({"subscriberId": "ada"}), json!({}))
        .await;
    assert_eq!(profile().await, before);
    app.trigger(
        "hello",
        json!({"subscriberId": "ada", "phone": "+15550100", "data": {"seats": 4}}),
        json!({}),
    )
    .await;
    let mut expected = before.clone();
    expected["phone"] = json!("+15550100");
    expected["data"]["seats"] = json!(4);
    assert_eq!(profile().await, expected);
    let rows = json!({"subscribers": [{"subscriber_id": "ada", "first_name": "Augusta"}, {"subscriber_id": "grace"}]});
    app.request("POST", "/subscribers/batch", rows)
        .await
        .expect(200);
    expected["firstName"] = json!("Augusta");
    assert_eq!(profile().await, expected);
    let grace = app.get("/v1/subscribers/grace").await;
    assert_eq!(
        grace["profile"],
        json!({"subscriberId": "grace", "locale": "en_US", "timezone": "UTC", "data": {}})
    );
}

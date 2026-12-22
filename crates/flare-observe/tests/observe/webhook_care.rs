use crate::support::{Bench, Receiver};
use serde_json::{Value, json};

#[tokio::test]
async fn every_event_type_has_a_description_and_a_sample() {
    let bench = Bench::new(&[]).await;
    let types = bench.get("/webhooks/event-types").await;
    let types = types["data"].as_array().unwrap();
    let find = |kind: &str| types.iter().find(|item| item["type"] == kind).unwrap();
    for kind in ["email.delivered", "workflow.failed", "contact.created"] {
        let item = find(kind);
        assert!(item["description"].as_str().unwrap().ends_with('.'));
        assert_eq!(item["sample"]["type"], kind);
        assert!(item["sample"]["data"].is_object());
    }
    let bounced = &find("email.bounced")["sample"]["data"];
    assert_eq!(bounced["bounce"]["type"], "Permanent");
    assert_eq!(
        find("email.suppressed")["sample"]["data"]["suppressed"]["reason"],
        "previous_bounce"
    );
}

#[tokio::test]
async fn custom_headers_are_sent_but_never_shown() {
    let (first, second) = (Receiver::start().await, Receiver::start().await);
    let bench = Bench::with(&[&first, &second]).await;
    let body = json!({"endpoint": first.url, "events": ["contact.*"],
        "headers": {"Authorization": "Bearer top-secret", "X-Acme": "1"}});
    let created = bench.ok("POST", "/webhooks", body).await;
    let path = format!("/webhooks/{}", created["id"].as_str().unwrap());
    let shown = bench.get(&path).await;
    assert_eq!(shown["header_names"], json!(["authorization", "x-acme"]));
    assert!(!shown.to_string().contains("top-secret"));
    let stored: String = sqlx::query_scalar("select headers_cipher from webhook_endpoints")
        .fetch_one(&bench.test.app.db)
        .await
        .unwrap();
    assert!(!stored.contains("top-secret"));
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    let hook = &first.take()[0];
    assert_eq!(hook.header("authorization"), "Bearer top-secret");
    assert_eq!(hook.header("x-acme"), "1");
    assert_eq!(hook.header("content-type"), "application/json");

    for headers in [json!({"Host": "x"}), json!({"svix-id": "x"}), json!([1])] {
        bench
            .fails("PATCH", &path, json!({"headers": headers}), 422)
            .await;
    }
    let moved = bench
        .fails("PATCH", &path, json!({"endpoint": second.url}), 422)
        .await;
    assert!(moved["hint"].as_str().unwrap().contains("headers"));
    bench.ok("PATCH", &path, json!({"name": "Renamed"})).await;
    assert_eq!(
        bench.get(&path).await["header_names"],
        shown["header_names"]
    );
    let change = json!({"endpoint": second.url, "headers": {}});
    bench.ok("PATCH", &path, change).await;
    assert_eq!(bench.get(&path).await["header_names"], json!([]));
    bench.emit("contact.created", json!({})).await;
    bench.deliver().await;
    assert!(!second.take()[0].headers.contains_key("authorization"));
}

#[tokio::test]
async fn a_paused_webhook_tells_the_owner_and_resumes_with_one_call() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (id, _) = bench.webhook(&receiver.url, &["contact.*"]).await;
    let resume = format!("/webhooks/{id}/resume");
    bench
        .fails("POST", &resume, json!({"replay_missed": true}), 422)
        .await;
    receiver.answer(500);
    bench.emit("contact.created", json!({"n": 1})).await;
    bench
        .sql("update webhook_endpoints set failing_since = now() - interval '6 days'")
        .await;
    bench.exhaust().await;
    receiver.take();
    bench.emit("contact.created", json!({"n": 2})).await;
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 0);

    assert_eq!(bench.job("alert-emails").await, 1);
    assert_eq!(bench.job("alert-emails").await, 0);
    let (subject, to): (String, Value) = sqlx::query_as(
        "select request->>'subject', request->'to' from messages order by created_at desc limit 1",
    )
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap();
    assert_eq!(subject, "Webhook paused: 127.0.0.1");
    let owner: String = sqlx::query_scalar("select email from users where id = $1")
        .bind(bench.test.user_id)
        .fetch_one(&bench.test.app.db)
        .await
        .unwrap();
    assert_eq!(to, json!([owner]));

    receiver.answer(200);
    let resumed = bench
        .ok("POST", &resume, json!({"replay_missed": true}))
        .await;
    assert_eq!(resumed["status"], "enabled");
    assert_eq!(resumed["queued"], 2);
    assert_eq!(resumed["has_more"], false);
    bench.deliver().await;
    assert_eq!(receiver.take().len(), 2);
    let shown = bench.get(&format!("/webhooks/{id}")).await;
    assert_eq!(shown["disabled_reason"], Value::Null);
    let open = "select count(*) from operation_alerts where resolved_at is null";
    assert_eq!(bench.count(open).await, 0);
    let again = bench.ok("POST", &resume, json!({})).await;
    assert_eq!(again["queued"], 0);
}

#[tokio::test]
async fn activity_names_who_caused_each_entry() {
    let bench = Bench::new(&[]).await;
    bench.emit("contact.created", json!({})).await;
    let send = json!({"endpoint": "https://example.com/hook", "events": ["*"]});
    let created = bench.ok("POST", "/webhooks", send).await;
    let id = created["id"].as_str().unwrap();
    let router = axum::Router::new().route(
        "/emit",
        axum::routing::post(
            |axum::extract::State(app): axum::extract::State<flare_core::App>,
             principal: flare_core::Principal| async move {
                let mut tx = app.tenant(principal.tenant).await.unwrap();
                flare_core::outbox::emit(&mut tx, principal.tenant, "topic.created", json!({}))
                    .await
                    .unwrap();
                tx.commit().await.unwrap();
            },
        ),
    );
    let api = bench.test.authenticated(router);
    bench
        .test
        .call(&api, "POST", "/emit", Some(json!({})))
        .await
        .expect(200);
    bench
        .sql(
            "alter table event_outbox drop constraint every_event_names_its_actor;
            insert into event_outbox(org_id, environment_id, type, data)
            select org_id, environment_id, 'domain.created', '{}' from webhook_endpoints",
        )
        .await;
    let entries = bench.get("/activity").await;
    let actor = |kind: &str| {
        let data = entries["data"].as_array().unwrap();
        data.iter().find(|entry| entry["type"] == kind).unwrap()["actor"].clone()
    };
    let key: String = sqlx::query_scalar("select name from api_keys where id = $1")
        .bind(bench.test.key_id)
        .fetch_one(&bench.test.app.db)
        .await
        .unwrap();
    assert_eq!(
        actor("topic.created"),
        json!({"type": "api_key", "id": bench.test.key_id, "name": key})
    );
    assert_eq!(
        actor("contact.created"),
        json!({"type": "system", "id": null, "name": "Flare"})
    );
    assert_eq!(actor("domain.created"), Value::Null);
    assert!(!id.is_empty());
}

#[tokio::test]
async fn every_type_of_event_names_its_actor() {
    let bench = Bench::new(&[]).await;
    let reference: Value =
        serde_json::from_str(include_str!("../../../flare-server/src/openapi.json")).unwrap();
    let kinds = reference["components"]["schemas"]["EventType"]["enum"]
        .as_array()
        .unwrap();
    assert!(kinds.len() > 40);
    let (key, user) = (bench.test.key_id, bench.test.user_id);
    let run = uuid::Uuid::new_v4();
    let causes = [
        (
            format!("user:{user}"),
            json!({"type": "person", "id": user, "name": "Owner"}),
        ),
        (
            format!("api_key:{key}"),
            json!({"type": "api_key", "id": key, "name": "test"}),
        ),
        (
            format!("automation_run:{run}"),
            json!({"type": "automation", "id": null, "name": null, "run_id": run}),
        ),
        (
            format!("contact:{run}"),
            json!({"type": "system", "id": null, "name": "The contact"}),
        ),
        (
            "system".to_owned(),
            json!({"type": "system", "id": null, "name": "Flare"}),
        ),
    ];
    let tenant = bench.test.tenant();
    for (cause, actor) in causes {
        for kind in kinds {
            let kind = kind.as_str().unwrap();
            let app = &bench.test.app;
            let id = flare_core::cause::caused_by(cause.clone(), async {
                let mut tx = app.db.begin().await.unwrap();
                let id = flare_core::outbox::emit(&mut tx, tenant, kind, json!({}))
                    .await
                    .unwrap();
                tx.commit().await.unwrap();
                id
            })
            .await;
            let entries = bench.get(&format!("/activity?limit=1&types={kind}")).await;
            assert_eq!(entries["data"][0]["id"], json!(id), "{kind}");
            assert_eq!(entries["data"][0]["actor"], actor, "{kind}");
        }
    }
}

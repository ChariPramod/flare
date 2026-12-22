use crate::{
    content::{layout, template, translated_welcome},
    support::{Fixture, in_app, step, text, workflow},
};
use serde_json::{Value, json};

async fn publish(app: &Fixture, body: Value) -> Value {
    app.as_owner("POST", "/v1/publish", body).await.expect(201)
}

async fn detail(app: &Fixture, id: &Value) -> Value {
    app.get(&format!("/v1/publications/{}", id.as_str().unwrap()))
        .await
}

async fn live(app: &Fixture, id: &str) -> Value {
    let key = app.production_key().await;
    app.as_key(&key, "GET", &format!("/v1/workflows/{id}"), Value::Null)
        .await
        .expect(200)
}

#[tokio::test]
async fn a_workflow_goes_live_with_all_it_needs() {
    let app = Fixture::new().await;
    let source = translated_welcome(&app).await;
    app.subscriber("ada").await;
    let diff = app.get("/v1/publish/diff").await;
    assert_eq!(diff["workflows"][0]["changed"], true);
    assert!(diff["workflows"][0]["production"].is_null());
    assert_eq!(
        diff["translations"][0]["development"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let body = json!({"workflows": ["welcome"], "diff_token": diff["diff_token"]});
    let accepted = publish(&app, body.clone()).await;
    assert_eq!(accepted["status"], "pending");
    assert_eq!(
        accepted["items"],
        json!([{"kind": "workflow", "identifier": "welcome"}])
    );
    app.settle().await;
    let done = detail(&app, &accepted["id"]).await;
    assert_eq!(done["status"], "completed", "{done}");
    assert_eq!(done["items"][0]["attempts"], 1);
    assert!(done["items"][0].get("snapshot").is_none());
    let mine = app.get("/v1/workflows/welcome").await;
    let theirs = live(&app, "welcome").await;
    assert_eq!(theirs["definition"], mine["definition"]);
    assert_eq!(theirs["publication_blocked"], false);
    let copied = text(
        &theirs["source_definition"]["steps"][0]["controlValues"],
        "templateId",
    )
    .to_owned();
    assert_ne!(copied, source.to_string());
    let owned = app
        .values("select to_jsonb(t.id) from email_templates t join environments e on e.id = t.environment_id where e.name = 'Production'")
        .await;
    assert_eq!(owned, [copied]);
    let people = app.count("select count(*) from subscribers s join environments e on e.id = s.environment_id where e.name = 'Production'");
    assert_eq!(people.await, 0);
    let diff = app.get("/v1/publish/diff").await;
    assert_eq!(diff["workflows"][0]["changed"], false);
    let stale = app.as_owner("POST", "/v1/publish", body).await.expect(409);
    assert!(text(&stale, "message").contains("stale"));
    let history = app.get("/v1/publications").await;
    assert_eq!(history[0]["id"], accepted["id"]);
    let events = app
        .values("select to_jsonb(action) from audit_logs where action like 'publication.%' order by created_at")
        .await;
    assert_eq!(
        events,
        ["publication.accepted", "publication.item_completed"]
    );
}

#[tokio::test]
async fn the_published_workflow_runs_in_production() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    publish(&app, json!({"workflows": ["welcome"]})).await;
    app.settle().await;
    let key = app.production_key().await;
    let body = json!({"name": "welcome", "to": "ada"});
    app.as_key(&key, "POST", "/v1/events/trigger", body)
        .await
        .expect(201);
    app.settle().await;
    let place = app
        .values("select to_jsonb(environment_id) from inbox_items")
        .await;
    assert_eq!(place, [json!(app.production)]);
}

#[tokio::test]
async fn only_an_allowed_credential_may_publish_from_development() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    let body = json!({"workflows": ["welcome"]});
    let plain = app.request("POST", "/v1/publish", body.clone()).await;
    assert_eq!(plain.status, 403);
    let production = app.production_key().await;
    let wrong_side = app.as_key(&production, "POST", "/v1/publish", body.clone());
    assert_eq!(wrong_side.await.status, 403);
    let (_, sending) = app.create_key(app.tenant(), "sending_access", None).await;
    assert_ne!(
        app.as_key(&sending, "POST", "/v1/publish", body.clone())
            .await
            .status,
        201
    );
    let token = flare_core::crypto::new_api_key();
    sqlx::query(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, allow_publish)
         values ($1, $2, 'deploy', $3, $4, 'full_access', true)",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(&token.hash)
    .bind(&token.prefix)
    .execute(&app.app.db)
    .await
    .unwrap();
    app.as_key(&token.token, "POST", "/v1/publish", body)
        .await
        .expect(201);
}

#[tokio::test]
async fn a_developer_cannot_publish() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    app.set_role("developer").await;
    let body = json!({"workflows": ["welcome"]});
    assert_eq!(app.as_owner("POST", "/v1/publish", body).await.status, 403);
}

#[tokio::test]
async fn wrong_or_overlapping_publications_are_refused() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![]).await;
    layout(&app, app.tenant(), "brand", "{{{body}}}").await;
    for (body, status) in [
        (json!({}), 422),
        (json!({"workflows": []}), 422),
        (json!({"workflows": ["Not valid"]}), 422),
        (json!({"extra": ["x"]}), 422),
        (json!({"workflows": ["none"]}), 404),
        (json!({"layouts": ["none"]}), 404),
        (json!({"translations": ["welcome"]}), 404),
        (json!({"workflows": vec!["welcome"; 101]}), 422),
        (json!({"workflows": ["welcome"], "diff_token": "old"}), 422),
        (
            json!({"workflows": ["welcome"], "diff_token": "0".repeat(64)}),
            409,
        ),
    ] {
        let answer = app.as_owner("POST", "/v1/publish", body.clone()).await;
        assert_eq!(answer.status, status, "{body}: {}", answer.json);
    }
    let first = publish(&app, json!({"workflows": ["welcome"]})).await;
    let second = app.as_owner("POST", "/v1/publish", json!({"layouts": ["brand"]}));
    assert!(text(&second.await.expect(409), "message").contains("Finish or retry"));
    let retry = format!("/v1/publications/{}/retry", text(&first, "id"));
    assert_eq!(app.as_owner("POST", &retry, Value::Null).await.status, 409);
}

#[tokio::test]
async fn a_failing_database_is_tried_again_and_leaves_nothing_half_done() {
    let app = Fixture::new().await;
    translated_welcome(&app).await;
    app.sql(
        "create function refuse_workflow() returns trigger language plpgsql as $$ begin raise exception 'controlled'; end $$;
         create trigger refuse_workflow before insert on workflows for each row execute function refuse_workflow()",
    )
    .await;
    let accepted = publish(&app, json!({"workflows": ["welcome"]})).await;
    app.settle().await;
    let waiting = detail(&app, &accepted["id"]).await;
    assert_eq!(waiting["status"], "pending");
    assert_eq!(waiting["error"], "Publication database update failed");
    assert_eq!(waiting["items"][0]["attempts"], 1);
    let deferred = app.count(
        "select count(*) from publication_items where failures = 1 and next_attempt_at > now()",
    );
    assert_eq!(deferred.await, 1);
    let copied = "select count(*) from layouts l join environments e on e.id = l.environment_id where e.name = 'Production'";
    assert_eq!(app.count(copied).await, 0);
    app.sql("drop trigger refuse_workflow on workflows").await;
    app.settle().await;
    assert_eq!(detail(&app, &accepted["id"]).await["status"], "pending");
    app.sql("update publication_items set next_attempt_at = now()")
        .await;
    app.settle().await;
    let done = detail(&app, &accepted["id"]).await;
    assert_eq!(done["status"], "completed");
    assert_eq!(done["items"][0]["attempts"], 2);
    assert_eq!(app.count(copied).await, 1);
}

#[tokio::test]
async fn a_version_conflict_stops_until_a_replacement_covers_the_rest() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    layout(&app, app.tenant(), "brand", "<main>{{{body}}}</main>").await;
    layout(
        &app,
        app.production_tenant(),
        "brand",
        "<aside>{{{body}}}</aside>",
    )
    .await;
    let both = json!({"layouts": ["brand"], "workflows": ["welcome"]});
    let accepted = publish(&app, both.clone()).await;
    app.settle().await;
    let failed = detail(&app, &accepted["id"]).await;
    assert_eq!(failed["status"], "failed");
    assert!(text(&failed, "error").contains("version conflict"));
    let retry = format!("/v1/publications/{}/retry", text(&accepted, "id"));
    let again = app.as_owner("POST", &retry, Value::Null).await.expect(201);
    assert_eq!(again["status"], "pending");
    app.settle().await;
    assert_eq!(detail(&app, &accepted["id"]).await["status"], "failed");
    let partial = app.as_owner("POST", "/v1/publish", json!({"workflows": ["welcome"]}));
    assert!(text(&partial.await.expect(409), "message").contains("every unfinished"));
    app.sql("update layout_versions set html = '<main>{{{body}}}</main>'")
        .await;
    let replacement = publish(&app, both).await;
    app.settle().await;
    assert_eq!(detail(&app, &accepted["id"]).await["status"], "superseded");
    assert_eq!(
        detail(&app, &replacement["id"]).await["status"],
        "completed"
    );
}

#[tokio::test]
async fn an_automation_goes_live_with_its_pinned_templates() {
    let app = Fixture::new().await;
    let versions = [
        ("One", "<p>1</p>{{{FLARE_UNSUBSCRIBE_URL}}}"),
        ("Two", "<p>2</p>{{{FLARE_UNSUBSCRIBE_URL}}}"),
    ];
    let id = template(&app, app.tenant(), "sequence-email", &versions).await;
    app.create_domain(app.production_tenant(), "sequence.test")
        .await;
    let send = |step: &str, version: u32, next: Value| {
        json!({"id": step, "name": step, "type": "send_email", "from": "sender@sequence.test",
            "template_id": id, "template_version": version, "next": next})
    };
    let definition = json!({"trigger": "signup", "entry": "first",
        "steps": [send("first", 1, json!("second")), send("second", 2, Value::Null)]});
    sqlx::query(
        "insert into automations(org_id, environment_id, identifier, name, definition, enabled, revision)
         values ($1, $2, 'sequence', 'Sequence', $3, true, 3)",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(&definition)
    .execute(&app.app.db)
    .await
    .unwrap();
    let diff = app.get("/v1/publish/diff").await;
    let templates = &diff["automations"][0]["dependencies"]["templates"];
    assert_eq!(
        (&templates[0]["version"], &templates[1]["version"]),
        (&json!(1), &json!(2))
    );
    let body = json!({"automations": ["sequence"], "diff_token": diff["diff_token"]});
    let accepted = publish(&app, body).await;
    let snapshot = app.values("select snapshot from publication_items").await;
    assert!(!snapshot[0].to_string().contains(&id.to_string()));
    app.sql("update automations set name = 'Changed later', revision = 4")
        .await;
    app.settle().await;
    let done = detail(&app, &accepted["id"]).await;
    assert_eq!(done["status"], "completed", "{done}");
    let row = &app
        .values("select to_jsonb(a) from automations a join environments e on e.id = a.environment_id where e.name = 'Production'")
        .await[0];
    assert_eq!(row["name"], "Sequence");
    assert_eq!(row["revision"], 3);
    assert_eq!(row["enabled"], true);
    let steps = &row["definition"]["steps"];
    assert_ne!(steps[0]["template_id"], json!(id));
    assert_eq!(steps[0]["template_id"], steps[1]["template_id"]);
    assert_eq!(
        (&steps[0]["template_version"], &steps[1]["template_version"]),
        (&json!(1), &json!(2))
    );
}

#[tokio::test]
async fn an_automation_without_its_sender_domain_does_not_go_live() {
    let app = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let id = template(
        &app,
        app.tenant(),
        "mail",
        &[("Hi", "{{{FLARE_UNSUBSCRIBE_URL}}}")],
    )
    .await;
    let definition = json!({"trigger": "signup", "entry": "send", "steps": [{"id": "send", "name": "Send",
        "type": "send_email", "from": "sender@absent.test", "template_id": id, "template_version": 1, "next": null}]});
    sqlx::query(
        "insert into automations(org_id, environment_id, identifier, name, definition) values ($1, $2, 'lost', 'Lost', $3)",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(&definition)
    .execute(&app.app.db)
    .await
    .unwrap();
    let accepted = publish(&app, json!({"automations": ["lost"]})).await;
    app.settle().await;
    let failed = detail(&app, &accepted["id"]).await;
    assert_eq!(failed["status"], "failed", "{failed}");
    for table in ["automations", "email_templates"] {
        let query: &'static str = format!("select count(*) from {table} t join environments e on e.id = t.environment_id where e.name = 'Production'").leak();
        assert_eq!(app.count(query).await, 0, "{table}");
    }
}

#[tokio::test]
async fn a_change_replaces_the_live_workflow() {
    let app = Fixture::new().await;
    app.workflow("welcome", vec![in_app("hello", "Old")]).await;
    publish(&app, json!({"workflows": ["welcome"]})).await;
    app.settle().await;
    let body = workflow(
        "welcome",
        vec![step("hello", "in_app", json!({"body": "New"}))],
    );
    app.request("PUT", "/v1/workflows/welcome", body)
        .await
        .expect(200);
    assert_eq!(
        app.get("/v1/publish/diff").await["workflows"][0]["changed"],
        true
    );
    publish(&app, json!({"workflows": ["welcome"]})).await;
    app.settle().await;
    let theirs = live(&app, "welcome").await;
    assert_eq!(
        theirs["definition"]["steps"][0]["controlValues"]["body"],
        "New"
    );
    assert_eq!(theirs["revision"], 2);
}

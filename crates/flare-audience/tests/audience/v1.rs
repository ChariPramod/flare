use crate::support::{Audience, emails, id};
use serde_json::{Value, json};
use uuid::Uuid;

async fn person(app: &Audience, email: &str, extra: Value) -> Uuid {
    let mut body = json!({"email": email});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    id(&app.request("POST", "/v1/contacts", Some(body), 201).await)
}

async fn block(app: &Audience, address: &str, reason: &str) {
    sqlx::query("insert into suppressions(org_id, address, reason) values ($1, $2, $3)")
        .bind(app.org_id)
        .bind(address)
        .bind(reason)
        .execute(&app.app.db)
        .await
        .unwrap();
}

#[tokio::test]
async fn contacts_keep_the_dashboard_shape() {
    let app = Audience::new().await;
    app.define("plan", "string").await;
    app.define("seats", "number").await;
    let made = app
        .request(
            "POST",
            "/v1/contacts",
            Some(json!({"email": "Ada@Example.org", "first_name": "Ada", "properties": {"plan": "pro"}})),
            201,
        )
        .await;
    assert_eq!(made["email"], "ada@example.org");
    assert_eq!(made["last_name"], "");
    assert_eq!(made["unsubscribed"], false);
    assert_eq!(made["org_id"], json!(app.org_id));
    assert_eq!(made["properties"], json!({"plan": "pro"}));
    let ada = id(&made);
    let path = format!("/v1/contacts/{ada}");
    let body = json!({"last_name": "Lovelace", "properties": {"seats": 2, "plan": null}});
    let changed = app.request("PATCH", &path, Some(body), 200).await;
    assert_eq!(changed["first_name"], "Ada");
    assert_eq!(changed["properties"], json!({"seats": 2}));
    let found = app.get(&path).await;
    assert_eq!(found["last_name"], "Lovelace");
    assert_eq!(found["blocked_reason"], json!(null));
    assert_eq!(found["unsubscribed_from"], json!(null));
    assert_eq!(
        (&found["topics"], &found["lists"]),
        (&json!([]), &json!([]))
    );
    assert_eq!(app.get(&format!("{path}/activity")).await, json!([]));
    assert_eq!(app.events("contact.created").await.len(), 1);
    assert_eq!(app.events("contact.updated").await.len(), 1);

    let gone = app.request("DELETE", &path, None, 200).await;
    assert_eq!(gone, json!({"id": ada, "deleted": true}));
    app.request("GET", &path, None, 404).await;
    app.request("DELETE", &path, None, 200).await;
    assert_eq!(app.events("contact.deleted").await.len(), 1);
    let audited: i64 =
        sqlx::query_scalar("select count(*) from audit_logs where action = 'contact.deleted'")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(audited, 1);
}

#[tokio::test]
async fn statuses_are_separate_and_counted_once() {
    let app = Audience::new().await;
    person(&app, "ada@example.org", json!({"first_name": "Ada"})).await;
    let left = person(&app, "left@example.org", json!({})).await;
    person(&app, "bounced@example.org", json!({})).await;
    person(&app, "old@example.org", json!({"unsubscribed": true})).await;
    let path = format!("/v1/contacts/{left}/preferences");
    app.request("PATCH", &path, Some(json!({"unsubscribed": true})), 200)
        .await;
    block(&app, "bounced@example.org", "hard_bounce").await;
    block(&app, "left@example.org", "manual").await;
    for (status, expected) in [
        ("subscribed", vec!["ada@example.org"]),
        ("unsubscribed", vec!["left@example.org", "old@example.org"]),
        ("blocked", vec!["bounced@example.org"]),
    ] {
        let found = app.get(&format!("/v1/contacts?status={status}")).await;
        assert_eq!(emails(&found), expected);
        assert_eq!(found["total"], expected.len());
    }
    assert_eq!(
        app.get("/v1/contacts/summary").await,
        json!({"total": 4, "subscribed": 1, "unsubscribed": 2, "blocked": 1, "added_30d": 4, "unsubscribed_30d": 1})
    );
}

#[tokio::test]
async fn search_takes_wildcards_as_text_and_pages_by_number() {
    let app = Audience::new().await;
    person(
        &app,
        "a_b@example.org",
        json!({"first_name": "Ada", "last_name": "King"}),
    )
    .await;
    person(&app, "axb@example.org", json!({"first_name": "Max"})).await;
    let found = app.get("/v1/contacts?q=a_b").await;
    assert_eq!(emails(&found), ["a_b@example.org"]);
    assert_eq!(
        emails(&app.get("/v1/contacts?q=ada%20king").await),
        ["a_b@example.org"]
    );
    assert_eq!(app.get("/v1/contacts?q=%25").await["total"], 0);
    let second = app.get("/v1/contacts?limit=1&page=2").await;
    assert_eq!(emails(&second), ["a_b@example.org"]);
    assert_eq!(
        (&second["total"], &second["page"], &second["limit"]),
        (&json!(2), &json!(2), &json!(1))
    );
    for query in ["limit=0", "limit=101", "page=0", "status=gone", "list_id=x"] {
        app.request("GET", &format!("/v1/contacts?{query}"), None, 400)
            .await;
    }
}

#[tokio::test]
async fn bulk_changes_touch_only_the_chosen_contacts_of_the_environment() {
    let app = Audience::new().await;
    let mine = person(&app, "mine@example.org", json!({})).await;
    person(&app, "kept@example.org", json!({})).await;
    let list = id(&app
        .request(
            "POST",
            "/v1/contact-lists",
            Some(json!({"name": "Friends"})),
            201,
        )
        .await);
    let ids = json!([mine, Uuid::nil()]);
    let bulk = |body: Value| async {
        app.request("POST", "/v1/contacts/bulk", Some(body), 201)
            .await
    };
    let add = json!({"action": "add_to_list", "ids": ids, "list_id": list});
    assert_eq!(bulk(add.clone()).await, json!({"changed": 1}));
    assert_eq!(bulk(add).await, json!({"changed": 0}));
    let members = app.get(&format!("/v1/contacts?list_id={list}")).await;
    assert_eq!(emails(&members), ["mine@example.org"]);
    let detail = app.get(&format!("/v1/contacts/{mine}")).await;
    assert_eq!(detail["lists"], json!([{"id": list, "name": "Friends"}]));
    assert_eq!(
        app.get("/v1/contact-lists").await[0]["contact_count"],
        json!(1)
    );
    for (action, extra) in [
        ("remove_from_list", json!({"list_id": list})),
        ("unsubscribe", json!({})),
        ("delete", json!({})),
    ] {
        let mut body = json!({"action": action, "ids": ids});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(bulk(body).await, json!({"changed": 1}), "{action}");
    }
    assert_eq!(emails(&app.get("/v1/contacts").await), ["kept@example.org"]);
    for body in [
        json!({"action": "delete", "ids": []}),
        json!({"action": "delete", "ids": vec![mine; 101]}),
        json!({"action": "melt", "ids": ids}),
        json!({"action": "add_to_list", "ids": ids}),
        json!({"action": "delete", "ids": ids, "list_id": list}),
    ] {
        app.request("POST", "/v1/contacts/bulk", Some(body), 400)
            .await;
    }
}

#[tokio::test]
async fn an_export_has_the_filtered_rows_and_no_live_formulas() {
    let app = Audience::new().await;
    app.define("plan", "string").await;
    app.define("balance", "number").await;
    person(
        &app,
        "ada@example.org",
        json!({"first_name": "=1+1", "properties": {"plan": "pro", "balance": -5}}),
    )
    .await;
    person(&app, "left@example.org", json!({})).await;
    let response = app
        .call(&app.router, "GET", "/v1/contacts/export?q=ada", None)
        .await;
    assert_eq!(response.status, 200);
    assert_eq!(
        response.headers["content-disposition"],
        "attachment; filename=\"contacts.csv\""
    );
    let text = String::from_utf8(response.bytes.to_vec()).unwrap();
    let rows: Vec<&str> = text.split("\r\n").collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(
        rows[0],
        r#""email","first_name","last_name","unsubscribed","unsubscribed_at","blocked_reason","added_at","balance","plan""#
    );
    assert!(rows[1].starts_with(r#""ada@example.org","'=1+1","","false","","","#));
    assert!(rows[1].ends_with(r#","-5","pro""#));
}

#[tokio::test]
async fn used_lists_segments_and_topics_cannot_be_deleted() {
    let app = Audience::new().await;
    let everyone = json!({"mode": "all", "rules": []});
    let template = app
        .post(
            "/templates",
            json!({"name": "T", "html": "<p>x</p>", "subject": "S"}),
        )
        .await;
    app.post(&format!("/templates/{}/publish", id(&template)), json!({}))
        .await;
    for (path, column, body) in [
        ("contact-lists", "list_id", json!({"name": "News"})),
        (
            "audience-segments",
            "segment_id",
            json!({"name": "All", "definition": everyone}),
        ),
        ("audience-topics", "topic_id", json!({"name": "Offers"})),
    ] {
        let collection = format!("/v1/{path}");
        let made = id(&app
            .request("POST", &collection, Some(body.clone()), 201)
            .await);
        let campaign: Uuid = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "insert into broadcasts(org_id, environment_id, name, sender, template_id, template_version, status, scheduled_at, {column})
             values ($1, $2, 'Launch', 'a@example.com', $3, 1, 'scheduled', now() + interval '1 day', $4) returning id"
        )))
        .bind(app.org_id)
        .bind(app.development)
        .bind(id(&template))
        .bind(made)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
        let one = format!("{collection}/{made}");
        let refused = app.request("DELETE", &one, None, 409).await;
        assert!(refused["message"].as_str().unwrap().contains("Launch"));
        sqlx::query("update broadcasts set status = 'canceled' where id = $1")
            .bind(campaign)
            .execute(&app.app.db)
            .await
            .unwrap();
        let gone = app.request("DELETE", &one, None, 200).await;
        assert_eq!(gone, json!({"id": made, "deleted": true}));
        app.request("DELETE", &one, None, 404).await;
        app.request("POST", &collection, Some(body), 201).await;
    }
}

#[tokio::test]
async fn a_segment_is_counted_before_it_is_saved() {
    let app = Audience::new().await;
    app.define("seats", "number").await;
    person(
        &app,
        "ada@one.example.org",
        json!({"properties": {"seats": 3}}),
    )
    .await;
    person(&app, "lee@one.example.org", json!({"unsubscribed": true})).await;
    person(&app, "max@two.example.org", json!({})).await;
    let rule = |field: &str, op: &str, value: Value| json!({"definition": {"mode": "all", "rules": [{"field": field, "op": op, "value": value}]}});
    let preview = "/v1/audience-segments/preview";
    let body = rule("email", "contains", json!("@one.example"));
    let found = app.request("POST", preview, Some(body), 201).await;
    assert_eq!(
        (&found["total"], &found["subscribed"]),
        (&json!(2), &json!(1))
    );
    let sample = json!({"data": found["sample"]});
    assert_eq!(
        emails(&sample),
        ["ada@one.example.org", "lee@one.example.org"]
    );
    let body = rule("properties.seats", "gt", json!(2));
    let found = app.request("POST", preview, Some(body), 201).await;
    assert_eq!(found["total"], 1);
    for (status, body) in [
        (400, json!({})),
        (400, rule("password", "eq", json!("x"))),
        (400, rule("email", "melts", json!("x"))),
        (400, rule("properties.seats", "gt", json!("ten"))),
        (422, rule("properties.unknown", "eq", json!("x"))),
    ] {
        app.request("POST", preview, Some(body.clone()), status)
            .await;
        let mut named = body;
        named["name"] = json!("Bad");
        app.request("POST", "/v1/audience-segments", Some(named), status)
            .await;
    }
}

#[tokio::test]
async fn properties_and_topics_are_checked() {
    let app = Audience::new().await;
    let refused = |path: &'static str, body: Value, status: u16| {
        let app = &app;
        async move { app.request("POST", path, Some(body), status).await }
    };
    let properties = "/v1/contact-properties";
    let made = refused(
        properties,
        json!({"name": "born", "type": "date", "fallback": "2024-02-29"}),
        201,
    )
    .await;
    assert_eq!(made["fallback"], "2024-02-29");
    for body in [
        json!({"name": "x y", "type": "string"}),
        json!({"name": "constructor", "type": "string"}),
        json!({"name": "ok", "type": "color"}),
        json!({"name": "ok", "type": "string", "extra": 1}),
    ] {
        refused(properties, body, 400).await;
    }
    for (kind, fallback) in [("date", json!("2026-02-30")), ("number", json!("12"))] {
        let body = json!({"name": "wrong", "type": kind, "fallback": fallback});
        refused(properties, body, 422).await;
    }
    let topics = "/v1/audience-topics";
    let topic = refused(
        topics,
        json!({"name": "News", "description": "Monthly", "default_opt_in": true}),
        201,
    )
    .await;
    assert_eq!(topic["default_opt_in"], true);
    for body in [
        json!({}),
        json!({"name": " "}),
        json!({"name": "A", "extra": 1}),
    ] {
        refused(topics, body, 400).await;
    }
    let ada = person(&app, "ada@example.org", json!({})).await;
    let path = format!("/v1/contacts/{ada}/preferences");
    let choice = json!({"topics": {(topic["id"].as_str().unwrap()): false}});
    app.request("PATCH", &path, Some(choice), 200).await;
    let detail = app.get(&format!("/v1/contacts/{ada}")).await;
    assert_eq!(detail["topics"][0]["enabled"], false);
    assert_eq!(app.events("contact.topics.updated").await.len(), 1);
    let unknown = json!({"topics": {(Uuid::nil().to_string()): false}});
    app.request("PATCH", &path, Some(unknown), 422).await;
    app.request("PATCH", &path, Some(json!({"other": 1})), 400)
        .await;
}

#[tokio::test]
async fn a_preference_link_opens_the_page_of_that_contact() {
    let app = Audience::new().await;
    let ada = person(&app, "ada@example.org", json!({})).await;
    let path = format!("/v1/contacts/{ada}/preference-link");
    let made = app.request("POST", &path, None, 201).await;
    let token = made["url"].as_str().unwrap().rsplit('/').next().unwrap();
    let page = format!("/v1/preferences/{token}");
    let found = app.call(&app.public, "GET", &page, None).await.expect(200);
    assert_eq!(found["unsubscribed"], false);
    let changed = format!("{page}x");
    app.call(&app.public, "GET", &changed, None)
        .await
        .expect(401);
}

#[tokio::test]
async fn every_route_refuses_other_roles_and_other_environments() {
    let app = Audience::new().await;
    let ada = person(&app, "ada@example.org", json!({})).await;
    let rules = json!({"mode": "all", "rules": []});
    let file = json!({"source": {"format": "csv", "data": "email\nx@example.org"}, "mapping": {"email": "email"}});
    let mut made = Vec::new();
    for (path, body) in [
        ("contact-lists", json!({"name": "A"})),
        ("audience-topics", json!({"name": "A"})),
        (
            "audience-segments",
            json!({"name": "B", "definition": rules}),
        ),
        ("contact-properties", json!({"name": "a", "type": "string"})),
    ] {
        let collection = format!("/v1/{path}");
        let one = id(&app
            .request("POST", &collection, Some(body.clone()), 201)
            .await);
        made.push((collection, one, body));
    }
    let viewer = app.viewer().await;
    let (_, sender) = app.create_key(app.tenant(), "sending_access", None).await;
    let stranger = app.stranger().await;
    let contact = format!("/v1/contacts/{ada}");
    let bulk = json!({"action": "unsubscribe", "ids": [ada]});
    let mut writes = vec![
        (
            "POST",
            "/v1/contacts".to_owned(),
            json!({"email": "x@example.org"}),
        ),
        ("POST", "/v1/contacts/bulk".to_owned(), bulk),
        ("POST", "/v1/contacts/import".to_owned(), file),
        ("PATCH", contact.clone(), json!({"first_name": "X"})),
        ("DELETE", contact.clone(), json!(null)),
        (
            "PATCH",
            format!("{contact}/preferences"),
            json!({"unsubscribed": true}),
        ),
        ("POST", format!("{contact}/preference-link"), json!({})),
    ];
    let mut reads = vec![
        "/v1/contacts".to_owned(),
        "/v1/contacts/summary".to_owned(),
        "/v1/contacts/export".to_owned(),
        contact.clone(),
        format!("{contact}/activity"),
    ];
    let mut hidden = vec![
        ("GET", contact.clone(), json!(null)),
        ("GET", format!("{contact}/activity"), json!(null)),
        ("PATCH", contact.clone(), json!({"first_name": "X"})),
        ("DELETE", contact.clone(), json!(null)),
        (
            "PATCH",
            format!("{contact}/preferences"),
            json!({"unsubscribed": true}),
        ),
        ("POST", format!("{contact}/preference-link"), json!({})),
    ];
    for (collection, one, body) in &made {
        let path = format!("{collection}/{one}");
        reads.push(collection.clone());
        writes.push(("POST", collection.clone(), body.clone()));
        if collection.ends_with("properties") {
            continue;
        }
        writes.push(("DELETE", path.clone(), json!(null)));
        hidden.push(("PATCH", path.clone(), body.clone()));
        hidden.push(("DELETE", path, json!(null)));
    }
    for (method, path, body) in &writes {
        for key in [&viewer, &sender] {
            let status = app.status_with(key, method, path, Some(body.clone())).await;
            assert_eq!(status, 403, "{method} {path}");
        }
    }
    for path in &reads {
        assert_eq!(app.status_with(&viewer, "GET", path, None).await, 200);
        assert_eq!(app.status_with(&sender, "GET", path, None).await, 403);
        assert_eq!(app.status_with("fl_nothing", "GET", path, None).await, 401);
    }
    for (method, path, body) in &hidden {
        let status = app
            .status_with(&stranger, method, path, Some(body.clone()))
            .await;
        assert_eq!(status, 404, "{method} {path}");
    }
    let body = json!({"action": "delete", "ids": [ada]});
    app.status_with(&stranger, "POST", "/v1/contacts/bulk", Some(body))
        .await;
    app.get(&contact).await;
    for (method, path) in [
        ("GET", "/v1/contacts/x"),
        ("PATCH", "/v1/contacts/x"),
        ("DELETE", "/v1/contact-lists/x"),
        ("DELETE", "/v1/audience-topics/x"),
    ] {
        app.request(method, path, Some(json!({})), 400).await;
    }
    for path in ["/v1/contacts", "/v1/contact-lists", "/v1/contacts/import"] {
        app.request("POST", path, Some(json!({"other": 1})), 400)
            .await;
    }
}

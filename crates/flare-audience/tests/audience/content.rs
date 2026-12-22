use crate::support::{Audience, id};
use crate::v1_campaigns::{approve_route, with_relay};
use flare_core::{Tenant, testing::TestResponse};
use serde_json::{Value, json};
use uuid::Uuid;

const PAGE: &str = "<main>{{{body}}}</main>";

impl Audience {
    async fn keyed(&self, method: &str, path: &str, key: &str, body: Value) -> TestResponse {
        let bearer = format!("Bearer {}", self.key);
        let headers = [("authorization", bearer.as_str()), ("idempotency-key", key)];
        self.call_with(&self.router, method, path, Some(body), &headers)
            .await
    }

    async fn template(&self, name: &str, extra: Value) -> Uuid {
        let mut body = json!({"name": name, "subject": format!("{name} subject"), "html": format!("<p>{name}</p>")});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        id(&self.post("/templates", body).await)
    }

    async fn published(&self, name: &str) -> Uuid {
        let template = self.template(name, json!({})).await;
        self.post(&format!("/templates/{template}/publish"), json!({}))
            .await;
        template
    }

    async fn workflow(&self, identifier: &str, active: bool, step: Value, content: Value) {
        let definition = json!({"workflowId": identifier, "name": format!("The {identifier}"), "active": active,
            "steps": [{"stepId": "mail", "name": "Mail", "type": "email", "controlValues": step}]});
        sqlx::query(
            "insert into workflows(org_id, environment_id, identifier, definition, source_definition, content_dependencies)
             values ($1, $2, $3, $4, $4, $5)",
        )
        .bind(self.org_id)
        .bind(self.development)
        .bind(identifier)
        .bind(definition)
        .bind(content)
        .execute(&self.app.db)
        .await
        .unwrap();
    }

    async fn audited(&self, action: &str) -> i64 {
        sqlx::query_scalar("select count(*) from audit_logs where action = $1")
            .bind(action)
            .fetch_one(&self.app.db)
            .await
            .unwrap()
    }

    pub async fn outsider(&self) -> String {
        let (org_id, environment_id) = sqlx::query_as(
            "with org as (insert into organizations(name, slug) values ('Other', 'other') returning id)
             insert into environments(org_id, name) select id, 'Development' from org returning org_id, id",
        )
        .fetch_one(&self.app.db)
        .await
        .unwrap();
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        self.create_key(tenant, "full_access", None).await.1
    }
}

fn author() -> Value {
    json!("test")
}

fn field<'a>(listing: &'a Value, name: &str) -> Vec<&'a Value> {
    let rows = listing["data"].as_array().unwrap();
    rows.iter().map(|row| &row[name]).collect()
}

#[tokio::test]
async fn the_template_list_is_searched_filtered_sorted_and_paged() {
    let app = Audience::new().await;
    let banana = app.published("banana").await;
    app.template("Apple", json!({"alias": "fruit_one"})).await;
    let cherry = app.template("Cherry", json!({"subject": "100% off"})).await;
    let named = async |query: &str| {
        let listing = app.get(&format!("/templates?{query}")).await;
        let names = field(&listing, "name");
        let names: Vec<String> = names
            .iter()
            .map(|name| name.as_str().unwrap().to_owned())
            .collect();
        names.join(" ")
    };
    assert_eq!(named("").await, "Cherry Apple banana");
    assert_eq!(named("sort=name").await, "Apple banana Cherry");
    assert_eq!(named("sort=name&order=desc").await, "Cherry banana Apple");
    assert_eq!(
        named(&format!("sort=name&limit=1&after={banana}")).await,
        "Cherry"
    );
    assert_eq!(
        named(&format!("sort=name&limit=5&before={cherry}")).await,
        "Apple banana"
    );
    let change = Some(json!({"name": "Banana"}));
    let path = format!("/templates/{banana}");
    app.request("PATCH", &path, change, 200).await;
    assert_eq!(named("sort=updated_at&limit=1").await, "Banana");
    assert_eq!(named("search=100%25").await, "Cherry");
    assert_eq!(named("search=t_o").await, "Apple");
    assert_eq!(named("search=tpl-").await, "");
    assert_eq!(named("search=BANANA%20subject").await, "Banana");
    assert_eq!(named("status=published").await, "Banana");
    assert_eq!(named("status=draft").await, "Cherry Apple");

    let listing = app.get("/templates?status=published").await;
    let row = &listing["data"][0];
    assert_eq!(row["subject"], "banana subject");
    assert_eq!(row["versions"], 1);
    assert_eq!(row["archived"], false);
    assert_eq!(row["saved_by"]["name"], author());
    assert_eq!(row["saved_by"]["type"], "api_key");
    assert!(row.get("html").is_none());
    let listing = app.get("/templates?include=html&sort=name").await;
    assert_eq!(
        field(&listing, "html"),
        ["<p>Apple</p>", "<p>banana</p>", "<p>Cherry</p>"]
    );
    assert_eq!(listing["data"][0]["saved_by"], Value::Null);
    for query in [
        "include=html&limit=21",
        "sort=size",
        "status=sent",
        "order=up",
    ] {
        app.request("GET", &format!("/templates?{query}"), None, 422)
            .await;
    }
}

#[tokio::test]
async fn versions_keep_their_author_and_note() {
    let app = Audience::new().await;
    let template = app.template("News", json!({})).await;
    let publish = format!("/templates/{template}/publish");
    let long = json!({"note": "x".repeat(201)});
    app.request("POST", &publish, Some(long), 422).await;
    app.post(&publish, json!({"note": " First edition "})).await;
    let again = Some(json!({"note": "Nothing changed"}));
    app.request("POST", &publish, again, 422).await;
    app.request("POST", &publish, None, 200).await;
    let content = json!({"subject": "Second", "html": "<b>2</b>"});
    app.post(&format!("/v1/templates/{template}/versions"), content)
        .await;
    let versions = app.get(&format!("/templates/{template}/versions")).await;
    assert_eq!(field(&versions, "version"), [2, 1]);
    assert_eq!(
        field(&versions, "note"),
        [&Value::Null, &json!("First edition")]
    );
    for version in versions["data"].as_array().unwrap() {
        assert_eq!(version["created_by"]["id"], json!(app.key_id));
        assert_eq!(version["created_by"]["name"], author());
    }
}

#[tokio::test]
async fn a_deleted_template_comes_back_with_its_alias() {
    let app = Audience::new().await;
    let first = app.template("First", json!({"alias": "news"})).await;
    let path = format!("/templates/{first}");
    app.request("DELETE", &path, None, 200).await;
    assert_eq!(app.get("/templates").await["data"], json!([]));
    let archived = app.get("/templates?archived=true&search=news").await;
    assert_eq!(field(&archived, "alias"), ["news"]);
    assert_eq!(field(&archived, "archived"), [true]);
    let unarchive = format!("{path}/unarchive");
    let back = app.request("POST", &unarchive, None, 200).await;
    assert_eq!(back["alias"], "news");
    assert_eq!(app.get("/templates/news").await["id"], json!(first));
    app.request("POST", &unarchive, None, 200).await;
    assert_eq!(app.audited("template.unarchived").await, 1);

    app.request("DELETE", &path, None, 200).await;
    app.template("Second", json!({"alias": "news"})).await;
    let back = app.request("POST", &unarchive, None, 200).await;
    assert_eq!(back["alias"], Value::Null);
    assert_eq!(app.get(&path).await["alias"], Value::Null);
}

#[tokio::test]
async fn a_repeated_copy_is_made_once() {
    let app = Audience::new().await;
    let template = app.template("News", json!({})).await;
    let segment = app.segment("People").await;
    let broadcast = app.broadcast(segment, json!({"name": "Spring"})).await;
    for (path, status, table) in [
        (
            format!("/templates/{template}/duplicate"),
            200,
            "email_templates where not archived",
        ),
        (
            format!("/broadcasts/{broadcast}/duplicate"),
            201,
            "broadcasts",
        ),
    ] {
        let first = app.keyed("POST", &path, "copy-1", json!({})).await;
        assert_eq!(first.status.as_u16(), status);
        let again = app.keyed("POST", &path, "copy-1", json!({})).await;
        assert_eq!(again.headers["idempotent-replayed"], "true");
        assert_eq!(again.expect(status)["id"], first.json["id"]);
        let query = format!("select count(*) from {table}");
        let count: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(query))
            .fetch_one(&app.app.db)
            .await
            .unwrap();
        assert_eq!(count, 2, "{path}");
        let other = path.replace(&template.to_string(), "other");
        if other != path {
            app.keyed("POST", &other, "copy-1", json!({}))
                .await
                .expect(409);
        }
    }
}

#[tokio::test]
async fn usage_names_what_sends_a_template_and_what_it_brought() {
    let app = Audience::new().await;
    let template = app.published("News").await;
    let segment = app.segment("People").await;
    let campaign = json!({"name": "Spring", "sender": "News <news@example.com>", "list_id": segment,
        "template_id": template, "template_version": 1});
    let campaign = id(&app.post("/v1/broadcasts", campaign).await);
    let definition = json!({"trigger": "user.created", "entry": "hello", "steps": [
        {"id": "hello", "type": "send_email", "template_id": template, "template_version": 1, "next": null}]});
    let automation: Uuid = sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, enabled)
         values ($1, $2, 'welcome', 'Welcome', $3, true) returning id",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(definition)
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    let step = json!({"templateId": template, "templateVersion": 1});
    let nothing = json!({"layouts": [], "templates": [], "translations": []});
    app.workflow("order", true, step, nothing).await;
    let path = format!("/templates/{template}");
    let usage = app.get(&format!("{path}/usage")).await;
    assert_eq!(
        usage["campaigns"],
        json!([{"id": campaign, "name": "Spring", "status": "draft", "version": 1}])
    );
    assert_eq!(
        usage["automations"],
        json!([{"id": automation, "name": "Welcome", "status": "enabled", "version": 1}])
    );
    assert_eq!(
        usage["workflows"],
        json!([{"id": "order", "name": "The order", "status": "active", "version": 1}])
    );
    let error = app.request("DELETE", &path, None, 409).await;
    let message = error["message"].as_str().unwrap();
    assert!(
        message.contains("the automation `Welcome`")
            && message.contains("the workflow `The order`"),
        "{message}"
    );
    assert!(!message.contains("Spring"), "{message}");

    let send = |extra: Value| {
        let mut email = json!({"from": "a@example.com", "to": "ada@example.org"});
        email
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        email
    };
    let (principal, mut messages) = (app.principal(), Vec::new());
    for email in [
        send(json!({"template": {"id": template}})),
        send(json!({"subject": "x", "html": "x"})),
        send(json!({"subject": "x", "html": "x"})),
        send(json!({"template": {"id": template}})),
    ] {
        let sent = flare_delivery::submit(
            &app.app,
            &principal,
            vec![email],
            flare_delivery::Submission::default(),
        );
        messages.push(sent.await.unwrap().data[0].id);
    }
    sqlx::query("update messages set sandbox = false")
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("update messages set broadcast_id = $2 where id = $1")
        .bind(messages[1])
        .bind(campaign)
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("update messages set created_at = now() - interval '31 days' where id = $1")
        .bind(messages[3])
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query(
        "with run as (insert into workflow_runs(org_id, environment_id, transaction_id, parent_transaction_id, workflow_id, payload)
            values ($1, $2, 'one', 'one', 'order', '{}') returning id),
         execution as (insert into workflow_executions(org_id, environment_id, run_id, workflow_id, subscriber_id)
            select $1, $2, id, 'order', 'ada' from run returning id)
         insert into workflow_execution_steps(org_id, environment_id, execution_id, step_id, ordinal, type, status, message_id)
         select $1, $2, id, 'mail', 0, 'email', 'completed', $3 from execution",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(messages[2])
    .execute(&app.app.db)
    .await
    .unwrap();
    sqlx::query("update message_recipients set sent_at = now(), delivered_at = now()")
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("update message_recipients set opened_at = now() where message_id = $1")
        .bind(messages[0])
        .execute(&app.app.db)
        .await
        .unwrap();
    assert_eq!(
        app.get(&format!("{path}/usage")).await["last_30_days"],
        json!({"sent": 3, "delivered": 3, "opened": 1, "clicked": 0})
    );
    sqlx::raw_sql("update automations set enabled = false; update workflows set definition = jsonb_set(definition, '{active}', 'false')")
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query(
        "update broadcasts set status = 'scheduled', scheduled_at = now() + interval '1 day'",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    let error = app.request("DELETE", &path, None, 409).await;
    assert_eq!(
        error["message"],
        "This template is used by the campaign `Spring`."
    );
    sqlx::query("update broadcasts set status = 'canceled'")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.request("DELETE", &path, None, 200).await;
}

#[tokio::test]
async fn a_test_is_sent_once_and_names_what_is_missing() {
    let app = with_relay().await;
    let template = app
        .template(
            "News",
            json!({"from": "Acme <news@example.com>", "subject": "Hi {{ name }}", "html": "<p>{{ plan }}</p>"}),
        )
        .await;
    let path = format!("/templates/{template}/test");
    let body = json!({"to": ["ada@example.org", "bob@example.org"], "variables": {"name": "Ada"}});
    app.request("POST", &path, Some(body.clone()), 400).await;
    let first = app.keyed("POST", &path, "t-1", body.clone()).await;
    let first = first.expect(200);
    assert_eq!(
        first["missing_variables"],
        json!([{"name": "plan", "part": "html", "line": 1}])
    );
    let again = app.keyed("POST", &path, "t-1", body.clone()).await;
    assert_eq!(again.expect(200), first);
    let sent: Vec<(String, Value, Option<Uuid>)> =
        sqlx::query_as("select request ->> 'subject', request -> 'to', template_id from messages order by request ->> 'to'")
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    assert_eq!(
        sent,
        ["ada@example.org", "bob@example.org"].map(|to| (
            "[TEST] Hi Ada".to_owned(),
            json!([to]),
            None
        ))
    );
    assert_eq!(app.audited("template.tested").await, 1);

    let four = json!(["a@x.org", "b@x.org", "c@x.org", "d@x.org"]);
    for (key, extra) in [
        ("none", json!({"to": []})),
        ("four", json!({"to": four})),
        ("bad", json!({"to": "nobody"})),
    ] {
        app.keyed("POST", &path, key, extra).await.expect(422);
    }
    let old = json!({"to": "ada@example.org", "version": 9});
    app.keyed("POST", &path, "old", old).await.expect(404);

    app.live().await;
    approve_route(&app, "transactional").await;
    app.keyed("POST", &path, "t-2", body).await.expect(429);
    let messages: i64 = sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(messages, 2);
}

#[tokio::test]
async fn layouts_get_a_version_when_their_content_changes() {
    let app = Audience::new().await;
    let body = json!({"identifier": "main", "name": "Main", "html": PAGE});
    let made = app
        .request("POST", "/layouts", Some(body.clone()), 201)
        .await;
    assert_eq!(made["version"], 1);
    app.request("POST", "/layouts", Some(body.clone()), 409)
        .await;
    let change = async |body: Value| {
        let changed = app.request("PATCH", "/layouts/main", Some(body), 200).await;
        changed["version"].as_i64().unwrap()
    };
    assert_eq!(change(json!({"name": "Renamed", "html": PAGE})).await, 1);
    let html = "<div>{{{body}}} {{t.bye}}</div>";
    app.request("PATCH", "/layouts/main", Some(json!({"html": html})), 422)
        .await;
    assert_eq!(change(json!({"html": html, "translations": true})).await, 2);
    let restored = app
        .request("POST", "/layouts/main/versions/1/restore", None, 200)
        .await;
    assert_eq!(restored["version"], 3);
    let by_id = app
        .get(&format!("/layouts/{}", made["id"].as_str().unwrap()))
        .await;
    assert_eq!(
        (&by_id["html"], &by_id["name"], &by_id["translations"]),
        (&json!(PAGE), &json!("Renamed"), &json!(false))
    );
    let versions = app.get("/layouts/main/versions?limit=2").await;
    assert_eq!(field(&versions, "version"), [3, 2]);
    assert_eq!(field(&versions, "current"), [true, false]);
    assert_eq!(versions["data"][0]["created_by"]["name"], author());
    assert_eq!(versions["has_more"], true);
    app.request("POST", "/layouts/main/versions/9/restore", None, 404)
        .await;

    let used = json!({"layouts": [{"identifier": "main", "version": 3}], "templates": [], "translations": []});
    app.workflow("order", false, json!({"layoutIdentifier": "main"}), used)
        .await;
    let listing = app.get("/layouts?search=RENAM").await;
    assert_eq!(field(&listing, "workflows"), [1]);
    assert_eq!(app.get("/layouts?search=nope").await["data"], json!([]));
    assert_eq!(
        app.get("/layouts/main").await["workflows"],
        json!([{"id": "order", "name": "The order", "status": "inactive", "version": 3}])
    );
    let refused = app.request("DELETE", "/layouts/main", None, 409).await;
    assert_eq!(
        refused["message"],
        "These workflows use this layout: `The order`."
    );
    sqlx::query("delete from workflows")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.request("DELETE", "/layouts/main", None, 200).await;
    app.request("GET", "/layouts/main", None, 404).await;
    let again = app.request("POST", "/layouts", Some(body), 201).await;
    assert_eq!(again["version"], 4);
    for action in ["layout.updated", "layout.deleted"] {
        assert_eq!(app.audited(action).await, 1, "{action}");
    }
}

#[tokio::test]
async fn translations_say_what_each_language_misses() {
    let app = Audience::new().await;
    let needed =
        json!({"layouts": [], "templates": [], "translations": [{"key": "hello"}, {"key": "bye"}]});
    app.workflow("order", true, json!({}), needed).await;
    let none = json!({"layouts": [], "templates": [], "translations": []});
    app.workflow("plain", true, json!({}), none).await;
    let french = "/translations/order/fr_FR";
    let base = "/translations/order/en_US";
    let all = json!({"entries": {"hello": "Hello", "bye": "Bye", "extra": "Extra"}});
    let saved = app.request("PUT", base, Some(all), 200).await;
    assert_eq!(
        (&saved["version"], &saved["missing_keys"]),
        (&json!(1), &json!({}))
    );
    let some = json!({"entries": {"hello": "Salut"}});
    let saved = app.request("PUT", french, Some(some.clone()), 200).await;
    assert_eq!(saved["missing_keys"], json!({"fr_FR": ["bye", "extra"]}));
    let same = app.request("PUT", french, Some(some), 200).await;
    assert_eq!(same["version"], 1);
    let merge = json!({"entries": {"bye": "Au revoir", "hello": null}});
    let merged = app.request("PATCH", french, Some(merge), 200).await;
    assert_eq!(
        (&merged["version"], &merged["missing_keys"]),
        (&json!(2), &json!({"fr_FR": ["extra", "hello"]}))
    );
    let found = app.get(french).await;
    assert_eq!(found["entries"], json!({"bye": "Au revoir"}));
    assert_eq!(found["missing_keys"], json!(["extra", "hello"]));
    assert_eq!(found["base"], false);
    let listing = app.get("/translations").await;
    assert_eq!(field(&listing, "workflow"), ["order"]);
    let row = &listing["data"][0];
    assert_eq!(
        (&row["keys"], &row["name"]),
        (&json!(3), &json!("The order"))
    );
    assert_eq!(row["languages"][0]["locale"], "en_US");
    assert_eq!(
        row["languages"][1]["missing_keys"],
        json!(["extra", "hello"])
    );

    let drop = |key: &str| Some(json!({"entries": {key: null}}));
    app.request("PATCH", base, drop("hello"), 422).await;
    let wider = app.request("PATCH", base, drop("extra"), 200).await;
    assert_eq!(wider["missing_keys"], json!({"fr_FR": ["hello"]}));
    let lines = Some(json!({"entries": {"bye": "two\nlines"}}));
    app.request("PATCH", french, lines, 422).await;
    app.request("PATCH", "/translations/order/de_DE", drop("x"), 404)
        .await;
    let lines = Some(json!({"entries": {"hello": "Hallo"}}));
    let refused = app
        .request("PUT", "/translations/order/german", lines, 422)
        .await;
    assert_eq!(refused["message"], "The `locale` must look like `en_US`.");
    app.request("GET", "/translations/none/fr_FR", None, 404)
        .await;

    let restored = app
        .request("POST", &format!("{french}/versions/1/restore"), None, 200)
        .await;
    assert_eq!(restored["version"], 3);
    assert_eq!(app.get(french).await["entries"], json!({"hello": "Salut"}));
    let versions = app.get(&format!("{french}/versions")).await;
    assert_eq!(field(&versions, "version"), [3, 2, 1]);
    assert_eq!(field(&versions, "keys"), [1, 1, 1]);
    assert_eq!(versions["data"][2]["created_by"]["name"], author());
    app.request("POST", &format!("{french}/versions/9/restore"), None, 404)
        .await;

    app.request("DELETE", base, None, 422).await;
    app.request("DELETE", french, None, 200).await;
    app.request("DELETE", french, None, 404).await;
    assert_eq!(app.audited("translation.deleted").await, 1);
    let back = json!({"entries": {"hello": "Salut"}});
    let back = app.request("PUT", french, Some(back), 200).await;
    assert_eq!(back["version"], 4);
}

#[tokio::test]
async fn others_are_refused_on_every_content_route() {
    let app = Audience::new().await;
    let template = app.published("News").await;
    let layout = json!({"identifier": "main", "name": "Main", "html": PAGE});
    app.post("/layouts", layout.clone()).await;
    let none = json!({"layouts": [], "templates": [], "translations": []});
    app.workflow("order", true, json!({}), none).await;
    let entries = json!({"entries": {"hello": "Hello"}});
    for locale in ["en_US", "fr_FR"] {
        let path = format!("/translations/order/{locale}");
        app.request("PUT", &path, Some(entries.clone()), 200).await;
    }
    let (reader, stranger, outsider) = (
        app.viewer().await,
        app.stranger().await,
        app.outsider().await,
    );
    let sending = app.create_key(app.tenant(), "sending_access", None).await.1;
    sqlx::query("update memberships set role = 'viewer'")
        .execute(&app.app.db)
        .await
        .unwrap();
    let session = format!("Bearer {}", app.session_token());
    let (organization, environment) = (app.org_id.to_string(), app.development.to_string());
    let person = [
        ("authorization", session.as_str()),
        ("x-org-id", organization.as_str()),
        ("x-environment-id", environment.as_str()),
    ];
    let own = format!("/templates/{template}");
    let french = "/translations/order/fr_FR".to_owned();
    let test = json!({"to": "ada@example.org", "from": "a@example.com"});
    for (method, path, body, foreign) in [
        ("GET", format!("{own}/usage"), None, 404),
        ("GET", format!("{own}/versions"), None, 404),
        ("GET", "/layouts/main".into(), None, 404),
        ("GET", "/layouts/main/versions".into(), None, 404),
        ("GET", french.clone(), None, 404),
        ("GET", format!("{french}/versions"), None, 404),
        ("POST", format!("{own}/duplicate"), None, 404),
        ("POST", format!("{own}/unarchive"), None, 404),
        ("POST", format!("{own}/publish"), Some(json!({})), 404),
        ("POST", format!("{own}/test"), Some(test), 400),
        ("DELETE", own.clone(), None, 404),
        ("POST", "/layouts".into(), Some(layout), 403),
        ("PATCH", "/layouts/main".into(), Some(json!({})), 403),
        ("POST", "/layouts/main/versions/1/restore".into(), None, 403),
        ("DELETE", "/layouts/main".into(), None, 403),
        ("PUT", french.clone(), Some(entries.clone()), 403),
        ("PATCH", french.clone(), Some(entries), 403),
        ("POST", format!("{french}/versions/1/restore"), None, 403),
        ("DELETE", french.clone(), None, 403),
    ] {
        let read = method == "GET";
        let what = format!("{method} {path}");
        let status = async |key: &str| app.status_with(key, method, &path, body.clone()).await;
        assert_eq!(
            status(&reader).await,
            if read { 200 } else { 403 },
            "{what}"
        );
        assert_eq!(status(&sending).await, 401, "{what}");
        assert_eq!(status(&stranger).await, foreign, "{what}");
        let elsewhere = status(&outsider).await;
        assert!(
            elsewhere == 404 || !read && elsewhere < 500,
            "{what}: {elsewhere}"
        );
        let seen = app
            .call_with(&app.router, method, &path, body.clone(), &person)
            .await;
        let expected = if read { 200 } else { 403 };
        assert_eq!(seen.status.as_u16(), expected, "{what} as a viewer");
    }
    for path in ["/templates", "/layouts", "/translations"] {
        assert_eq!(app.get(path).await["data"].as_array().unwrap().len(), 1);
        assert_eq!(app.status_with(&sending, "GET", path, None).await, 401);
        for key in [&stranger, &outsider] {
            let bearer = format!("Bearer {key}");
            let headers = [("authorization", bearer.as_str())];
            let seen = app.call_with(&app.router, "GET", path, None, &headers);
            let data = seen.await.expect(200)["data"].clone();
            let foreign = data.as_array().unwrap();
            assert!(
                foreign
                    .iter()
                    .all(|row| row["identifier"] == "main" && *key == outsider),
                "{path}"
            );
        }
    }
    assert_eq!(app.get("/layouts/main").await["version"], 1);
    assert_eq!(app.get(&french).await["version"], 1);
}

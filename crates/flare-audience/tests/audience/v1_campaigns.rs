use crate::support::{Audience, id};
use flare_delivery::transports::Transports;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

const LINK: &str = "{{{FLARE_UNSUBSCRIBE_URL}}}";

fn content() -> Value {
    json!({
        "subject": "Hello {{first_name}}",
        "html": format!("<p>Hi {{{{first_name}}}}</p><a href=\"{LINK}\">Leave</a>"),
        "variables": {"first_name": "you"},
    })
}

fn draft(extra: Value) -> Value {
    let mut body =
        json!({"name": "Spring", "sender": "News <news@example.com>", "content": content()});
    body.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    body
}

async fn campaign(app: &Audience, extra: Value) -> Uuid {
    let made = app.request("POST", "/v1/broadcasts", Some(draft(extra)), 201);
    id(&made.await)
}

async fn count(app: &Audience, source: &str) -> i64 {
    let query = format!("select count(*) from {source}");
    sqlx::query_scalar(sqlx::AssertSqlSafe(query))
        .fetch_one(&app.app.db)
        .await
        .unwrap()
}

pub async fn with_relay() -> Audience {
    let relay = json!([{"id": "relay", "kind": "smtp", "server_id": "relay", "pool_id": "pool",
        "credential_version": "v1", "host": "127.0.0.1", "port": 9, "secure": false, "delivery_tls_required": false}])
    .to_string();
    Audience::with_env(&[("MAIL_TRANSPORTS", &relay)]).await
}

pub async fn approve_route(app: &Audience, class: &str) {
    let transports = Transports::from_config(&app.app.config).unwrap();
    let identity = json!([transports.find("relay").unwrap().identity.clone()]);
    let route: Uuid = sqlx::query_scalar(
        "insert into mail_routes(id, revision, name, traffic_class, trust_tier, transport_instances,
            instance_snapshot, physical_ips, verified_at, created_by)
         values (gen_random_uuid(), 1, 'News', $2, 'customer', '[\"relay\"]', $1, '[\"8.8.8.8\"]', now(), 'test')
         returning id",
    )
    .bind(identity)
    .bind(class)
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    sqlx::query("update sending_policies set marketing_enabled = true, daily_limit = 1, route_bindings = $1")
        .bind(json!({class: {"id": route, "revision": 1}}))
        .execute(&app.app.db)
        .await
        .unwrap();
}

async fn sql(app: &Audience, statement: &'static str) {
    sqlx::raw_sql(statement).execute(&app.app.db).await.unwrap();
}

async fn schedule(app: &Audience, id: Uuid, status: u16) -> Value {
    let path = format!("/v1/broadcasts/{id}/schedule");
    app.request("POST", &path, Some(json!({})), status).await
}

async fn outcomes(app: &Audience, id: Uuid) -> BTreeMap<String, String> {
    sqlx::query_as(
        "select c.email, r.status from broadcast_recipients r join contacts c on c.id = r.contact_id
         where r.broadcast_id = $1",
    )
    .bind(id)
    .fetch_all(&app.app.db)
    .await
    .unwrap()
    .into_iter()
    .collect()
}

async fn keyed(app: &Audience, path: &str, key: &str, body: Value) -> (u16, Value) {
    let bearer = format!("Bearer {}", app.key);
    let headers = [("authorization", bearer.as_str()), ("idempotency-key", key)];
    let response = app
        .call_with(&app.router, "POST", path, Some(body), &headers)
        .await;
    (response.status.as_u16(), response.json)
}

async fn test_body(app: &Audience, id: Uuid, recipients: &[&str]) -> Value {
    let preflight = app.get(&format!("/v1/broadcasts/{id}/preflight")).await;
    json!({"sandbox": preflight["sandbox"], "revision": preflight["revision"], "recipients": recipients})
}

#[tokio::test]
async fn every_route_refuses_viewers_strangers_and_bad_bodies() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let body = json!({"name": "Welcome", "identifier": "welcome", "content": content()});
    let template = id(&app
        .request("POST", "/v1/templates", Some(body.clone()), 201)
        .await);
    let layout = json!({"identifier": "frame", "name": "Frame", "html": "<i>{{{body}}}</i>"});
    app.request("POST", "/v1/layouts", Some(layout.clone()), 201)
        .await;
    let broadcast = campaign(&app, json!({"list_id": news})).await;
    let (viewer, stranger) = (app.viewer().await, app.stranger().await);
    let template_path = format!("/v1/templates/{template}");
    let path = format!("/v1/broadcasts/{broadcast}");
    for (method, path, body, foreign) in [
        ("POST", "/v1/templates".to_owned(), body, 403),
        ("POST", format!("{template_path}/versions"), content(), 403),
        ("POST", format!("{template_path}/preview"), json!({}), 404),
        ("POST", "/v1/layouts".into(), layout.clone(), 403),
        ("PUT", "/v1/layouts/frame".into(), layout, 403),
        ("PUT", "/v1/translations/flow/en_US".into(), json!({}), 403),
        ("POST", "/v1/broadcasts".into(), draft(json!({})), 403),
        ("PATCH", path.clone(), draft(json!({})), 404),
        ("POST", format!("{path}/schedule"), json!({}), 404),
        ("POST", format!("{path}/cancel"), json!({}), 404),
    ] {
        let refused = app.status_with(&viewer, method, &path, Some(body.clone()));
        assert_eq!(refused.await, 403, "{method} {path} as a viewer");
        let refused = app.status_with(&stranger, method, &path, Some(body));
        assert_eq!(refused.await, foreign, "{method} {path} as a stranger");
        if !path.ends_with("/cancel") {
            let wrong = json!({"unknown": true, "name": 1});
            let status = app
                .call(&app.router, method, &path, Some(wrong))
                .await
                .status;
            assert!(
                [400, 422].contains(&status.as_u16()),
                "{method} {path}: {status}"
            );
        }
    }
    for path in [
        template_path,
        "/v1/layouts/frame".into(),
        path.clone(),
        format!("{path}/audience-preview"),
        format!("{path}/preflight"),
    ] {
        assert_eq!(app.status_with(&viewer, "GET", &path, None).await, 200);
        assert_eq!(app.status_with(&stranger, "GET", &path, None).await, 404);
    }
    for path in ["/v1/templates", "/v1/layouts", "/v1/broadcasts"] {
        assert_ne!(app.get(path).await, json!([]), "{path}");
        let bearer = format!("Bearer {stranger}");
        let headers = [("authorization", bearer.as_str())];
        let empty = app.call_with(&app.router, "GET", path, None, &headers);
        assert_eq!(empty.await.json, json!([]), "{path}");
    }
    let preview = json!({"workflow": {"workflowId": "flow", "name": "Flow", "steps": []}});
    let allowed = app.status_with(&viewer, "POST", "/v1/content/preview", Some(preview));
    assert_eq!(allowed.await, 201);
}

#[tokio::test]
async fn templates_keep_every_version() {
    let app = Audience::new().await;
    let body = json!({"name": " Welcome ", "identifier": "welcome", "content": content(), "design": {"a": 1}});
    let made = app
        .request("POST", "/v1/templates", Some(body.clone()), 201)
        .await;
    assert_eq!(
        (&made["name"], &made["current_version"]),
        (&json!("Welcome"), &json!(1))
    );
    app.request("POST", "/v1/templates", Some(body), 409).await;
    let path = format!("/v1/templates/{}", id(&made));
    let second = json!({"subject": "Second", "html": "{{a}}", "variables": {"a": "<x>"}});
    let added = app
        .request("POST", &format!("{path}/versions"), Some(second), 201)
        .await;
    assert_eq!(added["version"], 2);
    let found = app.get(&path).await;
    assert_eq!(
        (&found["subject"], &found["design"]),
        (&json!("Second"), &Value::Null)
    );
    assert_eq!(found["versions"].as_array().unwrap().len(), 2);
    let first = app.get(&format!("{path}?version=1")).await;
    assert_eq!(
        (&first["version"], &first["design"]),
        (&json!(1), &json!({"a": 1}))
    );
    app.request("GET", &format!("{path}?version=3"), None, 404)
        .await;
    app.request("GET", &format!("{path}?version=0"), None, 400)
        .await;
    let preview = format!("{path}/preview");
    let shown = app.request("POST", &preview, Some(json!({})), 201).await;
    assert_eq!(
        shown,
        json!({"subject": "Second", "html": "&lt;x&gt;", "text": ""})
    );
    let bad = json!({"subject": "x", "html": "{{#each a}}"});
    app.request("POST", &format!("{path}/versions"), Some(bad), 422)
        .await;
    assert_eq!(
        count(&app, "audit_logs where action like 'template.%'").await,
        2
    );
}

#[tokio::test]
async fn a_preview_uses_the_contact_or_samples_and_names_what_is_missing() {
    let app = Audience::new().await;
    app.define("plan", "string").await;
    let ada = app
        .contact(
            "ada@example.org",
            json!({"first_name": "Ada", "properties": {"plan": "<pro>"}}),
        )
        .await;
    let source = json!({"subject": "{{EMAIL}}", "html": format!("{{{{first_name}}}} {{{{plan}}}} {{{{gone}}}} {LINK}")});
    let body = json!({"content": source, "contact_id": ada});
    let shown = app
        .request("POST", "/v1/template-preview", Some(body.clone()), 201)
        .await;
    assert_eq!(shown["subject"], "ada@example.org");
    assert_eq!(
        shown["html"],
        "Ada &lt;pro&gt;  https://example.test/preferences/preview"
    );
    assert_eq!(shown["missing_variables"], json!(["gone"]));
    let source = json!({"subject": "{{ first_name|upper }}", "html": format!("{{% if plan %}}Plan {{{{ plan }}}}{{% endif %}} {{{{{{gone|you}}}}}} {LINK}")});
    let shown = json!({"content": source, "contact_id": ada});
    let shown = app
        .request("POST", "/v1/template-preview", Some(shown), 201)
        .await;
    assert_eq!(shown["subject"], "ADA");
    assert_eq!(
        shown["html"],
        "Plan &lt;pro&gt; you https://example.test/preferences/preview"
    );
    assert_eq!(shown["missing_variables"], json!([]));
    let mut both = body;
    both["variables"] = json!({"a": 1});
    app.request("POST", "/v1/template-preview", Some(both), 400)
        .await;
    let unknown = json!({"content": content(), "contact_id": Uuid::new_v4()});
    app.request("POST", "/v1/template-preview", Some(unknown), 404)
        .await;
}

#[tokio::test]
async fn the_default_dictionary_keeps_every_needed_key() {
    let app = Audience::new().await;
    sqlx::query(
        "insert into workflows(org_id, environment_id, identifier, definition, content_dependencies)
         values ($1, $2, 'flow', '{}', '{\"translations\": [{\"key\": \"hello\"}]}')",
    )
    .bind(app.org_id)
    .bind(app.development)
    .execute(&app.app.db)
    .await
    .unwrap();
    let path = "/v1/translations/flow/en_US";
    app.request("PUT", path, Some(json!({"bye": "Bye"})), 422)
        .await;
    let saved = app
        .request("PUT", path, Some(json!({"hello": "Hello"})), 200)
        .await;
    assert_eq!(
        saved,
        json!({"locale": "en_US", "version": 1, "entries": {"hello": "Hello"}})
    );
    let french = "/v1/translations/flow/fr_FR";
    for version in 1..=2 {
        let saved = app.request("PUT", french, Some(json!({"hello": "Salut"})), 200);
        assert_eq!(saved.await["version"], version);
    }
    assert_eq!(
        app.get("/v1/translations/flow")
            .await
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let missing = "/v1/translations/none/fr_FR";
    app.request("PUT", missing, Some(json!({"hello": "x"})), 404)
        .await;
    assert_eq!(
        count(&app, "audit_logs where resource_id = 'flow/fr_FR'").await,
        2
    );
}

#[tokio::test]
async fn concurrent_creations_with_one_key_make_one_draft() {
    let app = Audience::new().await;
    let path = "/v1/broadcasts";
    let (one, two) = tokio::join!(
        keyed(&app, path, "same", draft(json!({}))),
        keyed(
            &app,
            path,
            "same",
            draft(json!({"rate_per_second": 10, "topic_id": null}))
        ),
    );
    assert_eq!((one.0, two.0), (201, 201));
    assert_eq!(one.1["id"], two.1["id"]);
    let (one, two) = tokio::join!(
        keyed(&app, path, "other", draft(json!({"name": "First"}))),
        keyed(&app, path, "other", draft(json!({"name": "Changed"}))),
    );
    let mut statuses = [one.0, two.0];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
    for (source, expected) in [
        ("broadcasts", 2),
        ("template_versions", 2),
        ("event_outbox where type = 'broadcast.created'", 2),
        ("audit_logs where action = 'broadcast.created'", 2),
        ("messages", 0),
    ] {
        assert_eq!(count(&app, source).await, expected, "{source}");
    }
}

#[tokio::test]
async fn scheduling_freezes_the_list_and_keeps_later_opt_outs_visible() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let ada = app
        .contact("ada@example.org", json!({"segments": [{"id": news}]}))
        .await;
    let bob = app.contact("bob@example.org", json!({})).await;
    let id = campaign(&app, json!({"list_id": news})).await;
    let path = format!("/v1/broadcasts/{id}/audience-preview");
    let before = app.get(&path).await;
    assert_eq!(
        (&before["total"], &before["snapshot"]),
        (&json!(1), &json!(false))
    );
    schedule(&app, id, 201).await;
    sqlx::query("update contact_list_members set contact_id = $1")
        .bind(bob)
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("update contacts set unsubscribed = true where id = $1")
        .bind(ada)
        .execute(&app.app.db)
        .await
        .unwrap();
    let after = app.get(&path).await;
    assert_eq!(
        after,
        json!({"total": 1, "eligible": 0, "snapshot": true, "sample": [],
            "excluded": {"unsubscribed": 1, "suppressed": 0, "topic_opt_out": 0, "deleted": 0}})
    );
    let edit = Some(draft(json!({})));
    app.request("PATCH", &format!("/v1/broadcasts/{id}"), edit, 409)
        .await;
    app.drain().await;
    assert_eq!(outcomes(&app, id).await["ada@example.org"], "skipped");
    assert_eq!(count(&app, "messages").await, 0);
}

#[tokio::test]
async fn an_edit_that_meets_the_schedule_changes_nothing() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let id = campaign(&app, json!({"list_id": news})).await;
    let path = format!("/v1/broadcasts/{id}");
    let mut held = app.app.db.begin().await.unwrap();
    sqlx::query("select 1 from broadcasts for update")
        .execute(&mut *held)
        .await
        .unwrap();
    let edit = async {
        while count(
            &app,
            "pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        )
        .await
            < 1
        {
            tokio::task::yield_now().await;
        }
        let edited = app.call(
            &app.router,
            "PATCH",
            &path,
            Some(draft(json!({"name": "Late"}))),
        );
        let release = async {
            while count(
                &app,
                "pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
            )
            .await
                < 2
            {
                tokio::task::yield_now().await;
            }
            held.commit().await.unwrap();
        };
        tokio::join!(edited, release).0
    };
    let (_, edited) = tokio::join!(schedule(&app, id, 201), edit);
    assert_eq!(edited.status.as_u16(), 409);
    assert_eq!(count(&app, "template_versions").await, 1);
    let found = app.get(&path).await;
    assert_eq!(
        (&found["name"], &found["status"]),
        (&json!("Spring"), &json!("scheduled"))
    );
}

#[tokio::test]
async fn a_campaign_without_eligible_people_stays_a_draft() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let id = campaign(&app, json!({"list_id": news})).await;
    let refused = schedule(&app, id, 409).await;
    assert_eq!(refused["checks"][0]["id"], "empty_audience");
    app.contact("blocked@example.org", json!({"segments": [{"id": news}]}))
        .await;
    sql(&app, "insert into suppressions(org_id, address, reason) select org_id, email, 'manual' from contacts").await;
    let refused = schedule(&app, id, 409).await;
    assert_eq!(refused["name"], "campaign_not_ready");
    let found = app.get(&format!("/v1/broadcasts/{id}")).await;
    assert_eq!(found["status"], "draft");
    assert_eq!(count(&app, "broadcast_recipients").await, 0);
    assert_eq!(
        count(&app, "event_outbox where type = 'broadcast.scheduled'").await,
        0
    );
}

#[tokio::test]
async fn a_campaign_scheduled_and_run_many_times_goes_out_once() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 6).await;
    let id = campaign(&app, json!({"list_id": news, "rate_per_second": 2})).await;
    let path = format!("/v1/broadcasts/{id}/schedule");
    let body = || Some(json!({}));
    let (one, two) = tokio::join!(
        app.request("POST", &path, body(), 201),
        app.request("POST", &path, body(), 201),
    );
    assert_eq!(
        (&one["status"], &two["status"]),
        (&json!("scheduled"), &json!("scheduled"))
    );
    for _ in 0..12 {
        tokio::join!(app.run("broadcasts"), app.run("broadcasts"));
        sql(
            &app,
            "update broadcasts set next_dispatch_at = now() where status = 'sending'",
        )
        .await;
    }
    schedule(&app, id, 409).await;
    assert_eq!(
        app.get(&format!("/v1/broadcasts/{id}")).await["status"],
        "sent"
    );
    assert_eq!(count(&app, "messages").await, 6);
    assert_eq!(
        count(&app, "(select distinct address from message_recipients) a").await,
        6
    );
    assert_eq!(app.events("broadcast.sent").await.len(), 1);
    app.request("POST", &format!("/v1/broadcasts/{id}/cancel"), None, 409)
        .await;
}

#[tokio::test]
async fn a_campaign_moved_to_later_does_not_start_early() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 2).await;
    let id = campaign(&app, json!({"list_id": news})).await;
    schedule(&app, id, 201).await;
    sql(
        &app,
        "update broadcasts set scheduled_at = now() + interval '1 hour'",
    )
    .await;
    app.run("broadcasts").await;
    let found = app.get(&format!("/v1/broadcasts/{id}")).await;
    assert_eq!(
        (&found["status"], &found["started_at"]),
        (&json!("scheduled"), &Value::Null)
    );
    assert_eq!(count(&app, "messages").await, 0);
}

#[tokio::test]
async fn nobody_who_left_or_is_blocked_gets_the_campaign() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 5).await;
    let topic = id(&app
        .request(
            "POST",
            "/v1/audience-topics",
            Some(json!({"name": "Offers", "default_opt_in": true})),
            201,
        )
        .await);
    let broadcast = campaign(&app, json!({"list_id": news, "topic_id": topic})).await;
    schedule(&app, broadcast, 201).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(format!(
        "update contacts set unsubscribed = true where email = 'p0@example.org';
         update contacts set deleted_at = now() where email = 'p1@example.org';
         insert into suppressions(org_id, address, reason) select org_id, email, 'manual' from contacts where email = 'p2@example.org';
         insert into contact_topic_preferences(org_id, environment_id, contact_id, topic_id, enabled)
            select org_id, environment_id, id, '{topic}', false from contacts where email = 'p3@example.org'"
    )))
    .execute(&app.app.db)
    .await
    .unwrap();
    app.drain().await;
    let outcomes: Vec<String> = outcomes(&app, broadcast).await.into_values().collect();
    assert_eq!(
        outcomes,
        ["skipped", "skipped", "skipped", "skipped", "queued"]
    );
    let addresses: Vec<String> = sqlx::query_scalar("select address from message_recipients")
        .fetch_all(&app.app.db)
        .await
        .unwrap();
    assert_eq!(addresses, ["p4@example.org"]);
}

#[tokio::test]
async fn the_preflight_names_every_blocking_problem() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let checks = async |extra: Value| -> BTreeMap<String, String> {
        let id = campaign(&app, extra).await;
        let found = app.get(&format!("/v1/broadcasts/{id}/preflight")).await;
        let checks = found["checks"].as_array().unwrap().iter();
        let blocked: BTreeMap<String, String> = checks
            .filter(|check| check["status"] == "blocked")
            .map(|check| {
                let text = |key: &str| check[key].as_str().unwrap().to_owned();
                (text("id"), text("message"))
            })
            .collect();
        assert_eq!(found["ready"], json!(blocked.is_empty()));
        if !blocked.is_empty() {
            assert!([403, 409, 422].contains(&{
                let path = format!("/v1/broadcasts/{id}/schedule");
                app.call(&app.router, "POST", &path, Some(json!({})))
                    .await
                    .status
                    .as_u16()
            }));
        }
        blocked
    };
    let ids = |found: BTreeMap<String, String>| found.into_keys().collect::<Vec<_>>();
    assert_eq!(ids(checks(json!({"list_id": news})).await), ["audience"]);
    app.people(news, 1).await;
    assert!(checks(json!({"list_id": news})).await.is_empty());
    let bare = json!({"content": {"subject": "x", "html": "<p>x</p>"}});
    assert_eq!(ids(checks(bare).await), ["content"]);
    let with = |html: String| json!({"content": {"subject": "x", "html": html}});
    let open = draft(with(format!("{{% if a %}} {LINK}")));
    app.request("POST", "/v1/broadcasts", Some(open), 422).await;
    let resend = "{{ first_name|upper }} {{{RESEND_UNSUBSCRIBE_URL}}}";
    let mut good = with(resend.into());
    good["list_id"] = json!(news);
    assert!(checks(good).await.is_empty());
    let found = checks(with(format!("{{{{ email|times(2) }}}} {LINK}"))).await;
    assert!(found["content"].contains("rendering failed"), "{found:?}");
    assert_eq!(
        ids(checks(json!({"sender": "a@unknown.test"})).await),
        ["sender"]
    );
    app.live().await;
    sql(
        &app,
        "update sending_policies set marketing_enabled = false",
    )
    .await;
    let id = campaign(&app, json!({"list_id": news})).await;
    let found = app.get(&format!("/v1/broadcasts/{id}/preflight")).await;
    assert_eq!(
        (&found["ready"], &found["can_test"]),
        (&json!(false), &json!(false))
    );
    let sender = found["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|check| check["id"] == "sender");
    assert_eq!(sender.unwrap()["code"], "marketing_not_approved");
}

#[tokio::test]
async fn canceling_stops_the_rest_and_nothing_revives() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 5).await;
    let id = campaign(&app, json!({"list_id": news, "rate_per_second": 2})).await;
    schedule(&app, id, 201).await;
    app.run("broadcasts").await;
    let path = format!("/v1/broadcasts/{id}/cancel");
    let canceled = app.request("POST", &path, None, 201).await;
    assert_eq!(
        canceled,
        json!({"id": id, "status": "canceled", "canceled_messages": 2})
    );
    let again = app.request("POST", &path, None, 201).await;
    assert_eq!(again["canceled_messages"], 0);
    assert_eq!(app.events("broadcast.canceled").await.len(), 1);
    sql(&app, "update broadcasts set next_dispatch_at = now()").await;
    app.run("broadcasts").await;
    assert_eq!(count(&app, "messages").await, 2);
    assert_eq!(count(&app, "messages where status = 'canceled'").await, 2);
    assert_eq!(
        count(&app, "broadcast_recipients where status = 'canceled'").await,
        3
    );
    schedule(&app, id, 409).await;
}

#[tokio::test]
async fn concurrent_tests_with_one_key_send_one_email() {
    let app = Audience::new().await;
    let id = campaign(&app, json!({})).await;
    let path = format!("/v1/broadcasts/{id}/test");
    let body = test_body(&app, id, &["Reviewer@Example.net"]).await;
    let (one, two) = tokio::join!(
        keyed(&app, &path, "one", body.clone()),
        keyed(&app, &path, "one", body.clone()),
    );
    assert_eq!((one.0, &one.1), (201, &two.1));
    let messages: Vec<(String, String, Option<Uuid>)> =
        sqlx::query_as("select subject, request->>'html', broadcast_id from messages")
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].0, "[TEST] Hello Test");
    assert!(
        messages[0]
            .1
            .starts_with("<p><strong>Flare test email.</strong>")
    );
    assert_eq!(messages[0].2, None);
    assert_eq!(count(&app, "broadcast_recipients").await, 0);
    assert_eq!(
        count(&app, "audit_logs where action = 'broadcast.test_accepted'").await,
        1
    );
    let mut other = body.clone();
    other["recipients"] = json!(["else@example.net"]);
    assert_eq!(keyed(&app, &path, "one", other).await.0, 409);
    let edit = Some(draft(json!({"name": "Edited"})));
    app.request("PATCH", &format!("/v1/broadcasts/{id}"), edit, 200)
        .await;
    assert_eq!(keyed(&app, &path, "one", body.clone()).await.0, 201);
    assert_eq!(keyed(&app, &path, "two", body).await.0, 409);
}

#[tokio::test]
async fn separate_tests_share_the_real_quota() {
    let app = with_relay().await;
    app.live().await;
    approve_route(&app, "marketing").await;
    let id = campaign(&app, json!({})).await;
    let path = format!("/v1/broadcasts/{id}/test");
    let body = test_body(&app, id, &["reviewer@example.net"]).await;
    let (one, two) = tokio::join!(
        keyed(&app, &path, "one", body.clone()),
        keyed(&app, &path, "two", body),
    );
    let mut statuses = [one.0, two.0];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 429], "{} {}", one.1, two.1);
    assert_eq!(count(&app, "messages").await, 1);
    assert_eq!(
        count(&app, "sending_quota where state = 'reserved'").await,
        1
    );
}

#[tokio::test]
async fn an_opt_out_after_the_test_was_accepted_still_counts() {
    let app = Audience::new().await;
    let reviewer = app.contact("reviewer@example.net", json!({})).await;
    let id = campaign(&app, json!({})).await;
    let path = format!("/v1/broadcasts/{id}/test");
    let body = test_body(&app, id, &["reviewer@example.net"]).await;
    let accepted = keyed(&app, &path, "one", body.clone()).await;
    assert_eq!(accepted.0, 201, "{}", accepted.1);
    sqlx::query("update contacts set unsubscribed = true where id = $1")
        .bind(reviewer)
        .execute(&app.app.db)
        .await
        .unwrap();
    app.deliver().await;
    let message: (String, Option<Uuid>) =
        sqlx::query_as("select status, broadcast_id from messages")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(message, ("suppressed".into(), None));
    assert_eq!(keyed(&app, &path, "two", body).await.0, 422);
}

#[tokio::test]
async fn results_come_with_the_list_and_the_versions_are_saved() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 4).await;
    let versions =
        json!([{"name": " A ", "subject": "One"}, {"name": "B", "subject": "Two", "weight": 3}]);
    let test = json!({"list_id": news, "variants": versions, "test_percent": 50, "winner_metric": "open", "decide_after_seconds": 60});
    let id = campaign(&app, test).await;
    let path = format!("/v1/broadcasts/{id}");
    let kept = app.request("PATCH", &path, Some(draft(json!({"list_id": news}))), 200);
    let kept = kept.await;
    assert_eq!(
        kept["variants"][0],
        json!({"name": "A", "subject": "One", "weight": 1})
    );
    assert_eq!(kept["test_percent"], 50);
    schedule(&app, id, 201).await;
    app.run("broadcasts").await;
    let listed = app.get("/v1/broadcasts").await;
    assert_eq!(
        (
            &listed[0]["results"]["recipients"],
            &listed[0]["results"]["pending"]
        ),
        (&json!(4), &json!(2))
    );
    let found = app.get(&path).await;
    assert_eq!(
        found["stats"]["recipients"],
        json!([{"status": "pending", "count": 2}, {"status": "queued", "count": 2}])
    );
    let subjects: i64 = count(&app, "messages where subject in ('One', 'Two')").await;
    assert_eq!(subjects, 2);
}

#[tokio::test]
async fn link_parameters_are_kept_changed_and_removed() {
    let app = Audience::new().await;
    let utm = json!({"source": "news", "medium": "email", "campaign": "spring"});
    let made = app
        .request(
            "POST",
            "/v1/broadcasts",
            Some(draft(json!({"utm": utm}))),
            201,
        )
        .await;
    assert_eq!(made["utm"], utm);
    let path = format!("/v1/broadcasts/{}", id(&made));
    let root = format!("/broadcasts/{}", id(&made));
    let other = json!({"source": "shop"});
    for (change, kept) in [
        (json!({}), &utm),
        (json!({"utm": other}), &other),
        (json!({"utm": null}), &Value::Null),
    ] {
        let changed = app.request("PATCH", &path, Some(draft(change)), 200).await;
        assert_eq!(&changed["utm"], kept);
        assert_eq!(&app.get(&path).await["utm"], kept);
        assert_eq!(&app.get("/v1/broadcasts").await[0]["utm"], kept);
        assert_eq!(&app.get(&root).await["utm"], kept);
    }
    for invalid in [
        json!({"source": ""}),
        json!({"source": "x".repeat(1000)}),
        json!({"place": "x"}),
        json!("news"),
    ] {
        for (method, path) in [("POST", "/v1/broadcasts"), ("PATCH", path.as_str())] {
            let body = draft(json!({"utm": invalid}));
            app.request(method, path, Some(body), 400).await;
        }
    }
    let body = draft(json!({"utm": utm}));
    let viewer = app.viewer().await;
    let refused = app.status_with(&viewer, "PATCH", &path, Some(body.clone()));
    assert_eq!(refused.await, 403);
    let stranger = app.stranger().await;
    let refused = app.status_with(&stranger, "PATCH", &path, Some(body));
    assert_eq!(refused.await, 404);
    assert_eq!(app.get(&path).await["utm"], Value::Null);
}

#[tokio::test]
async fn a_blocked_campaign_is_only_scheduled_on_purpose() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 2).await;
    app.live().await;
    sql(
        &app,
        "update sending_policies set marketing_enabled = false",
    )
    .await;
    let broken = json!({"subject": "x", "html": format!("{{{{ email|times(2) }}}} {LINK}")});
    let broken = campaign(&app, json!({"list_id": news, "content": broken})).await;
    let refused = schedule(&app, broken, 409).await;
    assert_eq!(
        (&refused["statusCode"], &refused["name"]),
        (&json!(409), &json!("campaign_not_ready"))
    );
    let checks = refused["checks"].as_array().unwrap();
    let ids: Vec<&str> = checks
        .iter()
        .map(|check| check["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["marketing_not_approved", "rendering_failed"]);
    let found = app.get(&format!("/v1/broadcasts/{broken}")).await;
    assert_eq!(found["status"], "draft");
    assert_eq!(count(&app, "broadcast_recipients").await, 0);

    let anyway = || Some(json!({"allow_blocked": true}));
    let good = campaign(&app, json!({"list_id": news})).await;
    let path = format!("/v1/broadcasts/{good}/schedule");
    schedule(&app, good, 409).await;
    let body = Some(json!({"allow_blocked": false}));
    app.request("POST", &path, body, 409).await;
    let viewer = app.viewer().await;
    assert_eq!(app.status_with(&viewer, "POST", &path, anyway()).await, 403);
    let stranger = app.stranger().await;
    let refused = app.status_with(&stranger, "POST", &path, anyway());
    assert_eq!(refused.await, 404);
    let planned = app.request("POST", &path, anyway(), 201).await;
    assert_eq!(planned["status"], "scheduled");
    assert_eq!(count(&app, "broadcast_recipients").await, 2);

    let empty = app.segment("Empty").await;
    let nobody = campaign(&app, json!({"list_id": empty})).await;
    let path = format!("/v1/broadcasts/{nobody}/schedule");
    app.request("POST", &path, anyway(), 201).await;

    for (extra, status) in [
        (json!({"list_id": news, "sender": "a@unknown.test"}), 403),
        (
            json!({"list_id": news, "content": {"subject": "x", "html": "<p>x</p>"}}),
            422,
        ),
    ] {
        let id = campaign(&app, extra).await;
        let path = format!("/v1/broadcasts/{id}/schedule");
        app.request("POST", &path, anyway(), status).await;
    }
    let gone = campaign(&app, json!({"list_id": empty})).await;
    sql(
        &app,
        "update contact_lists set deleted_at = now() where name = 'Empty'",
    )
    .await;
    let path = format!("/v1/broadcasts/{gone}/schedule");
    let response = app.call(&app.router, "POST", &path, anyway()).await;
    assert!(response.status.is_client_error());
    let found = app.get(&format!("/v1/broadcasts/{gone}")).await;
    assert_eq!(found["status"], "draft");
}

#[tokio::test]
async fn a_deleted_draft_takes_its_hidden_template_with_it() {
    let app = Audience::new().await;
    let left = async || {
        let templates = count(&app, "email_templates").await;
        (templates, count(&app, "template_versions").await)
    };
    let remove = async |id: Uuid, status: u16| {
        app.request("DELETE", &format!("/broadcasts/{id}"), None, status)
            .await
    };
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let saved = app
        .request(
            "POST",
            "/v1/templates",
            Some(json!({"name": "Saved", "identifier": "saved", "content": content()})),
            201,
        )
        .await;
    let uses = |template: &Value| json!({"name": "Uses", "sender": "News <news@example.com>", "template_id": template, "template_version": 1});

    let own = campaign(&app, json!({"list_id": news})).await;
    let root = app.broadcast(news, json!({})).await;
    let edit = json!({"html": "<p>Again</p>"});
    app.request("PATCH", &format!("/broadcasts/{root}"), Some(edit), 200)
        .await;
    assert_eq!(left().await, (3, 4));
    for path in ["/v1/templates", "/templates"] {
        let listed = app.get(path).await;
        let rows = listed.get("data").unwrap_or(&listed).as_array().unwrap();
        assert_eq!(rows.len(), 1, "{path}");
        assert_eq!(rows[0]["id"], saved["id"]);
    }
    assert_eq!(app.get("/templates?archived=true").await["data"], json!([]));

    let foreign = app.outsider().await;
    let path = format!("/broadcasts/{own}");
    assert_eq!(app.status_with(&foreign, "DELETE", &path, None).await, 404);
    let viewer = app.viewer().await;
    assert_eq!(app.status_with(&viewer, "DELETE", &path, None).await, 403);
    assert_eq!(left().await, (3, 4));
    remove(root, 200).await;
    assert_eq!(left().await, (2, 2));

    let hidden = app.get(&format!("/v1{path}")).await["template_id"].clone();
    let copy = app
        .request("POST", "/v1/broadcasts", Some(uses(&hidden)), 201)
        .await;
    remove(own, 200).await;
    assert_eq!(left().await, (2, 2));
    let shown = app
        .get(&format!("/v1/templates/{}", hidden.as_str().unwrap()))
        .await;
    assert_eq!(shown["subject"], "Hello {{first_name}}");
    remove(id(&copy), 200).await;
    assert_eq!(left().await, (1, 1));

    let plain = app
        .request("POST", "/v1/broadcasts", Some(uses(&saved["id"])), 201)
        .await;
    remove(id(&plain), 200).await;
    assert_eq!(left().await, (1, 1));

    let automated = campaign(&app, json!({"list_id": news})).await;
    sqlx::query(
        "insert into automations(org_id, environment_id, identifier, name, definition)
         select org_id, environment_id, 'welcome', 'Welcome', jsonb_build_object('steps', jsonb_build_array(
            jsonb_build_object('id', 'mail', 'type', 'send_email', 'template_id', template_id, 'template_version', 1)))
         from broadcasts where id = $1",
    )
    .bind(automated)
    .execute(&app.app.db)
    .await
    .unwrap();
    remove(automated, 200).await;
    assert_eq!(left().await, (2, 2));

    let sent = app.broadcast(news, json!({})).await;
    app.post(&format!("/broadcasts/{sent}/send"), json!({}))
        .await;
    app.drain().await;
    remove(sent, 422).await;
    assert!(app.get(&format!("/broadcasts/{sent}")).await["html"].is_string());
    assert_eq!(left().await, (3, 3));
}

#[tokio::test]
async fn published_versions_cannot_be_deleted_even_by_mistake() {
    let app = Audience::new().await;
    let saved = json!({"name": "Saved", "identifier": "saved", "content": content()});
    app.request("POST", "/v1/templates", Some(saved), 201).await;
    let mut tx = app.app.tenant(app.tenant()).await.unwrap();
    let deleted = sqlx::query("delete from template_versions")
        .execute(&mut *tx)
        .await
        .unwrap();
    assert_eq!(deleted.rows_affected(), 0);
}

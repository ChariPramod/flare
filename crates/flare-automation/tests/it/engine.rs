use crate::support::{Fixture, chain, delay, email, id, step, trigger, wait};
use flare_core::{Tenant, outbox};
use serde_json::{Value, json};
use uuid::Uuid;

fn rule(field: &str, operator: &str, value: Value) -> Value {
    json!({"type": "rule", "field": field, "operator": operator, "value": value})
}

fn condition(key: &str, config: Value) -> Value {
    json!({"key": key, "type": "condition", "config": config})
}

#[tokio::test]
async fn a_run_sends_the_rendered_email_and_records_each_step() {
    let app = Fixture::new().await;
    let mut hello = email("hello");
    hello["config"]["template"]["variables"] = json!({"plan": {"var": "event.plan"}});
    let automation = app.simple(vec![trigger("user.created"), hello]).await;
    app.send("user.created", "ada@example.org", json!({"plan": "<pro>"}))
        .await;
    app.send("user.deleted", "ada@example.org", json!({})).await;
    app.settle().await;
    let emails = app.emails().await;
    assert_eq!(emails.len(), 1);
    assert_eq!(emails[0]["to"], json!(["ada@example.org"]));
    let html = emails[0]["html"].as_str().unwrap();
    assert!(html.contains("Hi there, plan &lt;pro&gt;"), "{html}");
    assert!(html.contains("/preferences/"));
    assert!(
        emails[0]["headers"]["List-Unsubscribe"]
            .as_str()
            .unwrap()
            .ends_with("/unsubscribe>")
    );
    let run = app.run(automation).await;
    assert_eq!(run["status"], "completed");
    let sent = step(&run, "hello");
    assert_eq!(sent["status"], "completed");
    assert_eq!(sent["output"]["to"], "ada@example.org");
    let linked: i64 = app
        .count("select count(*) from messages m join automation_steps s on s.message_id = m.id and s.run_id = m.automation_run_id and m.contact_id is not null")
        .await;
    assert_eq!(linked, 1);
}

#[tokio::test]
async fn many_workers_and_a_crash_send_each_email_once() {
    let app = Fixture::new().await;
    app.simple(vec![
        trigger("user.created"),
        delay("pause", "1 hour"),
        email("one"),
        email("two"),
    ])
    .await;
    for index in 0..10 {
        app.send(
            "user.created",
            &format!("user{index}@example.org"),
            json!({}),
        )
        .await;
    }
    app.settle().await;
    app.rewind("2 hours").await;
    sqlx::query(
        "update automation_runs set claim_id = gen_random_uuid(), lease_until = now() + interval '1 minute'
         where id in (select id from automation_runs order by id limit 3)",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    futures::future::join_all((0..4).map(|_| app.settle())).await;
    assert_eq!(app.count("select count(*) from messages").await, 14);
    sqlx::query("update automation_runs set lease_until = now() - interval '1 second' where lease_until is not null")
        .execute(&app.app.db)
        .await
        .unwrap();
    futures::future::join_all((0..4).map(|_| app.settle())).await;
    assert_eq!(app.count("select count(*) from messages").await, 20);
    assert_eq!(
        app.count("select count(distinct (contact_id, automation_run_id)) from messages")
            .await,
        10
    );
    assert_eq!(
        app.count("select count(*) from automation_runs where status = 'completed'")
            .await,
        10
    );
}

#[tokio::test]
async fn waits_end_with_the_event_or_the_timeout() {
    let app = Fixture::new().await;
    let mut paid = wait("paid", "order.paid");
    paid["config"]["filter_rule"] = rule("event.order", "eq", json!({"var": "event.order"}));
    let check = condition(
        "big",
        rule("wait_events.order.paid.total", "gte", json!(100)),
    );
    let automation = app
        .automation(
            json!([
                trigger("order.created"),
                paid,
                check,
                email("thanks"),
                email("reminder")
            ]),
            json!([
                {"from": "start", "to": "paid"},
                {"from": "paid", "to": "big", "type": "event_received"},
                {"from": "paid", "to": "reminder", "type": "timeout"},
                {"from": "big", "to": "thanks", "type": "condition_met"}
            ]),
            json!({}),
        )
        .await;
    app.send("order.created", "ada@example.org", json!({"order": 1}))
        .await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(
        (
            run["status"].as_str(),
            step(&run, "paid")["status"].as_str()
        ),
        (Some("running"), Some("waiting"))
    );
    assert_eq!(step(&run, "thanks")["status"], "pending");
    app.send(
        "order.paid",
        "ada@example.org",
        json!({"order": 2, "total": 500}),
    )
    .await;
    app.send(
        "order.paid",
        "bob@example.org",
        json!({"order": 1, "total": 500}),
    )
    .await;
    app.settle().await;
    assert_eq!(app.emails().await.len(), 0);
    app.send(
        "order.paid",
        "ada@example.org",
        json!({"order": 1, "total": 150}),
    )
    .await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(run["status"], "completed");
    assert_eq!(step(&run, "thanks")["status"], "completed");
    assert_eq!(step(&run, "reminder")["status"], "skipped");

    app.send("order.created", "cleo@example.org", json!({"order": 9}))
        .await;
    app.settle().await;
    app.rewind("25 hours").await;
    app.settle().await;
    let late = app.runs(automation).await.pop().unwrap();
    let late = app
        .get(&format!("/automations/{automation}/runs/{}", id(&late)))
        .await;
    assert_eq!(step(&late, "paid")["output"]["received"], false);
    assert_eq!(step(&late, "reminder")["status"], "completed");
}

#[tokio::test]
async fn conditions_read_whether_an_email_was_opened() {
    let app = Fixture::new().await;
    let automation = app
        .automation(
            json!([trigger("user.created"), email("hello"), delay("pause", "2 days"), condition("opened", rule("steps.hello.opened", "eq", json!(true))), email("nudge")]),
            json!([
                {"from": "start", "to": "hello"}, {"from": "hello", "to": "pause"}, {"from": "pause", "to": "opened"},
                {"from": "opened", "to": "nudge", "type": "condition_not_met"}
            ]),
            json!({}),
        )
        .await;
    app.send("user.created", "ada@example.org", json!({})).await;
    app.send("user.created", "bob@example.org", json!({})).await;
    app.settle().await;
    sqlx::query("update message_recipients set opened_at = now(), open_count = 1 where address = 'ada@example.org'")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.rewind("3 days").await;
    app.settle().await;
    let emails = app.emails().await;
    assert_eq!(emails.len(), 3);
    assert_eq!(emails[2]["to"], json!(["bob@example.org"]));
    assert_eq!(app.runs(automation).await.len(), 2);
}

#[tokio::test]
async fn contact_steps_change_the_contact_its_segments_and_topics() {
    let app = Fixture::new().await;
    let tenant = app.tenant();
    let insert = async |statement: &'static str| -> Uuid {
        sqlx::query_scalar(statement)
            .bind(tenant.org_id)
            .bind(tenant.environment_id)
            .fetch_one(&app.app.db)
            .await
            .unwrap()
    };
    let segment = insert("insert into contact_lists(org_id, environment_id, name) values ($1, $2, 'VIP') returning id").await;
    let topic = insert("insert into audience_topics(org_id, environment_id, name) values ($1, $2, 'News') returning id").await;
    sqlx::query("insert into contact_properties(org_id, environment_id, name, type) values ($1, $2, 'seats', 'number')")
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .execute(&app.app.db)
        .await
        .unwrap();
    let mut news = email("news");
    news["config"]["topic_id"] = json!(topic);
    let automation = app
        .simple(vec![
            trigger("user.upgraded"),
            json!({"key": "update", "type": "contact_update", "config": {
                "first_name": {"var": "event.name"}, "last_name": {"var": "event.surname"},
                "properties": {"seats": {"var": "event.seats"}}}}),
            json!({"key": "segment", "type": "add_to_segment", "config": {"segment_id": segment}}),
            json!({"key": "topic", "type": "topic_update", "config": {"topic_id": topic, "subscription": "opt_out"}}),
            news,
            json!({"key": "gone", "type": "contact_delete", "config": {}}),
            delay("after", "1 second"),
            email("never"),
        ])
        .await;
    let contact = app.contact("ada@example.org").await;
    app.send(
        "user.upgraded",
        "ada@example.org",
        json!({"name": "Grace", "seats": "5"}),
    )
    .await;
    app.settle().await;
    app.rewind("1 minute").await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(
        (run["status"].as_str(), run["status_reason"].as_str()),
        (Some("skipped"), Some("contact_deleted"))
    );
    assert_eq!(
        step(&run, "update")["output"],
        json!({"contact_id": contact, "changed": ["first_name", "seats"], "missing": ["last_name"]})
    );
    assert_eq!(
        step(&run, "topic")["output"],
        json!({"contact_id": contact, "topic_id": topic, "subscription": "opt_out", "changed": true})
    );
    assert_eq!(
        step(&run, "news")["output"],
        json!({"skipped": true, "reason": "topic_unsubscribed"})
    );
    assert_eq!(step(&run, "never")["status"], "skipped");
    assert_eq!(app.emails().await.len(), 0);
    let (name, properties, deleted): (String, Value, bool) =
        sqlx::query_as("select first_name, properties, deleted_at is not null from contacts")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(
        (name.as_str(), properties, deleted),
        ("Grace", json!({"seats": 5}), true)
    );
    assert_eq!(
        app.count("select count(*) from contact_list_members").await,
        1
    );
    let events: Vec<String> = sqlx::query_scalar(
        "select type from event_outbox where type like 'contact.%' order by created_at, id",
    )
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(events.len(), 3, "{events:?}");
}

#[tokio::test]
async fn skip_repeats_lets_a_contact_through_once_per_window() {
    let app = Fixture::new().await;
    let once = json!({"key": "once", "type": "skip_repeats", "config": {"skip": "for", "duration": "7 days"}});
    let automation = app
        .simple(vec![trigger("cart.left"), once, email("mail")])
        .await;
    for _ in 0..3 {
        app.send("cart.left", "ada@example.org", json!({})).await;
    }
    futures::future::join_all((0..3).map(|_| app.settle())).await;
    let runs = app.runs(automation).await;
    let count =
        |runs: &[Value], status: &str| runs.iter().filter(|run| run["status"] == status).count();
    assert_eq!((count(&runs, "completed"), count(&runs, "skipped")), (1, 2));
    let skipped = runs.iter().find(|run| run["status"] == "skipped").unwrap();
    assert_eq!(skipped["status_reason"], "skip_repeats");
    let passed = runs
        .iter()
        .find(|run| run["status"] == "completed")
        .unwrap();
    let detail = app
        .get(&format!("/automations/{automation}/runs/{}", id(skipped)))
        .await;
    assert_eq!(
        step(&detail, "once")["output"]["blocking_run_id"],
        passed["id"]
    );
    app.rewind("8 days").await;
    app.send("cart.left", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.emails().await.len(), 2);
}

#[tokio::test]
async fn unsubscribed_contacts_are_skipped_and_missing_variables_fail_the_run() {
    let app = Fixture::new().await;
    let mut needy = email("needy");
    app.template("needy", "Hi", "{{code}}", json!({})).await;
    needy["config"]["template"] =
        json!({"id": "needy", "variables": {"code": {"var": "event.code"}}});
    let automation = app.simple(vec![trigger("go"), email("mail"), needy]).await;
    let contact = app.contact("ada@example.org").await;
    sqlx::query("update contacts set unsubscribed = true where id = $1")
        .bind(contact)
        .execute(&app.app.db)
        .await
        .unwrap();
    app.send("go", "ada@example.org", json!({})).await;
    app.send("go", "bob@example.org", json!({})).await;
    app.settle().await;
    let runs = app.runs(automation).await;
    assert_eq!(runs[0]["status"], "completed");
    assert_eq!(
        (
            runs[1]["status"].as_str(),
            runs[1]["status_reason"].as_str()
        ),
        (Some("failed"), Some("missing_variable"))
    );
    let failed = app
        .get(&format!("/automations/{automation}/runs/{}", id(&runs[1])))
        .await;
    assert_eq!(step(&failed, "mail")["status"], "completed");
    let error = &step(&failed, "needy")["error"];
    assert_eq!(error["code"], "missing_variable");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("\"event.code\"")
    );
    let path = format!("/automations/{automation}/runs/{}/retry", id(&runs[1]));
    let refused = app.request("POST", &path, Value::Null).await.expect(422);
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .starts_with("Only runs that failed because")
    );
}

#[tokio::test]
async fn temporary_failures_are_retried_and_then_open_for_a_manual_retry() {
    let app = Fixture::new().await;
    let automation = app.simple(vec![trigger("go"), email("mail")]).await;
    let replace_key = async |key: &str| -> String {
        sqlx::query_scalar(
            "with old as (select id, dkim_private_cipher from domains where name = 'example.com')
             update domains d set dkim_private_cipher = $1 from old where d.id = old.id returning old.dkim_private_cipher",
        )
        .bind(key)
        .fetch_one(&app.app.db)
        .await
        .unwrap()
    };
    let working = replace_key("broken").await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.run(automation).await["status"], "running");
    for _ in 0..4 {
        app.rewind("1 hour").await;
        app.settle().await;
    }
    let run = app.run(automation).await;
    assert_eq!(
        (run["status"].as_str(), run["status_reason"].as_str()),
        (Some("failed"), Some("internal_error"))
    );
    replace_key(&working).await;
    let path = format!("/automations/{automation}/runs/{}/retry", id(&run));
    let retried = app.request("POST", &path, Value::Null).await.expect(200);
    assert_ne!(retried["id"], run["id"]);
    let again = app.request("POST", &path, Value::Null).await.expect(422);
    assert_eq!(again["message"], "This run was already retried.");
    app.settle().await;
    assert_eq!(app.emails().await.len(), 1);
    let done = app
        .get(&format!("/automations/{automation}/runs/{}", id(&retried)))
        .await;
    assert_eq!(
        (done["status"].as_str(), &done["retry_of"]),
        (Some("completed"), &run["id"])
    );
}

#[tokio::test]
async fn cancelling_stopping_and_draining_end_runs_as_asked() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![
            trigger("go"),
            email("first"),
            delay("pause", "1 day"),
            email("last"),
        ])
        .await;
    for name in ["a", "b", "c"] {
        app.send("go", &format!("{name}@example.org"), json!({}))
            .await;
    }
    app.settle().await;
    let runs = app.runs(automation).await;
    let path = format!("/automations/{automation}/runs/{}", id(&runs[0]));
    let cancel = format!("{path}/cancel");
    assert_eq!(
        app.request("POST", &cancel, Value::Null).await.expect(200)["status"],
        "cancelled"
    );
    app.request("POST", &cancel, Value::Null).await.expect(200);
    let run = app.get(&path).await;
    assert_eq!(
        (
            run["status"].as_str(),
            step(&run, "pause")["status"].as_str()
        ),
        (Some("cancelled"), Some("skipped"))
    );
    assert_eq!(
        app.count("select count(*) from messages where status = 'canceled'")
            .await,
        1
    );

    let stop = format!("/automations/{automation}/stop");
    assert_eq!(
        app.request("POST", &stop, json!({"drain": true}))
            .await
            .expect(200)["status"],
        "draining"
    );
    app.send("go", "late@example.org", json!({})).await;
    app.rewind("2 days").await;
    app.settle().await;
    let found = app.get(&format!("/automations/{automation}")).await;
    assert_eq!(found["status"], "disabled");
    let runs = app
        .get(&format!(
            "/automations/{automation}/runs?status=completed,failed"
        ))
        .await;
    assert_eq!(runs["data"].as_array().unwrap().len(), 2);
    let done = format!(
        "/automations/{automation}/runs/{}/cancel",
        id(&runs["data"][0])
    );
    assert_eq!(app.request("POST", &done, Value::Null).await.status, 422);

    app.request(
        "PATCH",
        &format!("/automations/{automation}"),
        json!({"status": "enabled"}),
    )
    .await
    .expect(200);
    app.send("go", "new@example.org", json!({})).await;
    app.settle().await;
    app.request(
        "PATCH",
        &format!("/automations/{automation}"),
        json!({"status": "disabled"}),
    )
    .await
    .expect(200);
    let cancelled = app
        .get(&format!("/automations/{automation}/runs?status=cancelled"))
        .await;
    assert_eq!(cancelled["data"].as_array().unwrap().len(), 2);
    app.request("DELETE", &format!("/automations/{automation}"), Value::Null)
        .await
        .expect(200);
    assert_eq!(app.count("select count(*) from automation_runs").await, 0);
}

#[tokio::test]
async fn runs_keep_the_steps_they_started_with() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![trigger("go"), delay("pause", "1 day"), email("old")])
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    let path = format!("/automations/{automation}");
    app.request("POST", &format!("{path}/stop"), json!({"drain": true}))
        .await
        .expect(200);
    let graph = json!({"steps": [trigger("go"), delay("other", "1 day")], "connections": chain(&["start", "other"])});
    app.request("PATCH", &path, graph).await.expect(200);
    app.rewind("2 days").await;
    app.settle().await;
    assert_eq!(app.emails().await.len(), 1);
    assert_eq!(app.run(automation).await["steps"][2]["key"], "old");
}

#[tokio::test]
async fn automations_created_by_the_typescript_api_run_unchanged() {
    let app = Fixture::new().await;
    let template = app
        .template(
            "ts",
            "Hi {{first_name}}",
            "{{event.plan}} {{{FLARE_UNSUBSCRIBE_URL}}}",
            json!({}),
        )
        .await;
    let definition = json!({
        "trigger": "user.created", "entry": "pause", "steps": [
            {"id": "pause", "name": "Pause", "type": "wait", "seconds": 60, "next": "paid"},
            {"id": "paid", "name": "Paid", "type": "wait_for_event", "event": "order.paid", "timeout_seconds": 60, "next": "check", "on_timeout": null},
            {"id": "check", "name": "Check", "type": "condition", "condition": {"==": [{"var": "event.plan"}, "pro"]}, "then": "mail", "else": null},
            {"id": "mail", "name": "Mail", "type": "send_email", "from": "hi@example.com", "template_id": template, "template_version": 1, "next": null}
        ]
    });
    let contact = app.contact("ada@example.org").await;
    let automation: Uuid = sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, enabled) values ($1, $2, 'ts', 'TS', $3, true) returning id",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(&definition)
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    for (name, data) in [
        ("user.created", json!({"plan": "pro"})),
        ("user.created", json!({"plan": "free"})),
    ] {
        sqlx::query("insert into automation_events(org_id, environment_id, contact_id, name, external_id, data) values ($1, $2, $3, $4, $5, $6)")
            .bind(app.org_id)
            .bind(app.development)
            .bind(contact)
            .bind(name)
            .bind(Uuid::new_v4().to_string())
            .bind(data)
            .execute(&app.app.db)
            .await
            .unwrap();
    }
    sqlx::query(
        "insert into automation_runs(org_id, environment_id, automation_id, contact_id, event_id, definition, revision, current_step)
         select org_id, environment_id, $1, contact_id, id, $2, 1, 'pause' from automation_events",
    )
    .bind(automation)
    .bind(&definition)
    .execute(&app.app.db)
    .await
    .unwrap();
    app.settle().await;
    app.rewind("2 minutes").await;
    app.settle().await;
    app.send("order.paid", "ada@example.org", json!({})).await;
    app.settle().await;
    let emails = app.emails().await;
    assert_eq!(emails.len(), 1);
    assert!(emails[0]["html"].as_str().unwrap().starts_with("pro http"));
    assert_eq!(
        app.count("select count(*) from automation_runs where status = 'completed'")
            .await,
        2
    );
    let stored: Value = sqlx::query_scalar("select definition from automations where id = $1")
        .bind(automation)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(stored, definition);
    let shown = app.get(&format!("/automations/{automation}")).await;
    assert_eq!(
        shown["steps"][1],
        json!({"key": "pause", "name": "Pause", "type": "delay", "config": {"duration": "1 minute"}})
    );
}

#[tokio::test]
async fn an_edit_from_the_typescript_api_replaces_the_steps() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![trigger("go"), email("mail"), delay("pause", "1 day")])
        .await;
    let path = format!("/automations/{automation}");
    app.request("PATCH", &path, json!({"name": "Renamed"}))
        .await
        .expect(200);
    assert_eq!(app.get(&path).await["steps"][0]["key"], "start");
    sqlx::query("update automations set definition = $2 where id = $1")
        .bind(automation)
        .bind(json!({"trigger": "go", "entry": "nap", "steps": [{"id": "nap", "name": "Nap", "type": "wait", "seconds": 3600, "next": null}]}))
        .execute(&app.app.db)
        .await
        .unwrap();
    let found = app.get(&path).await;
    assert_eq!(found["steps"][1]["config"]["duration"], "1 hour");
    assert_eq!(
        found["connections"],
        json!([{"from": "trigger", "to": "nap", "type": "default"}])
    );
}

#[tokio::test]
async fn a_sending_policy_block_pauses_the_run_without_using_its_retries() {
    let app = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", "live")]).await;
    let automation = app.simple(vec![trigger("go"), email("mail")]).await;
    sqlx::query("update sending_policies set state = 'suspended'")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.send("go", "ada@example.org", json!({})).await;
    for _ in 0..6 {
        app.settle().await;
        app.rewind("2 hours").await;
    }
    let run = app.run(automation).await;
    assert_eq!(run["status"], "running");
    let error = run["error"].as_str().unwrap();
    assert!(error.starts_with("sending_not_approved: "), "{error}");
    assert_eq!(
        app.count("select count(*) from automation_runs where attempts = 0")
            .await,
        1
    );
    assert_eq!(app.emails().await.len(), 0);
}

pub async fn emit(app: &Fixture, kind: &str, data: Value) {
    let tenant: Tenant = app.tenant();
    let mut tx = app.app.tenant(tenant).await.unwrap();
    outbox::emit(&mut tx, tenant, kind, data).await.unwrap();
    tx.commit().await.unwrap();
}

async fn waiting_run(app: &Fixture) -> Uuid {
    let automation = app
        .simple(vec![
            trigger("go"),
            wait("paid", "order.paid"),
            email("mail"),
        ])
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    automation
}

async fn change(app: &Fixture, statement: &'static str) {
    sqlx::raw_sql(statement).execute(&app.app.db).await.unwrap();
}

#[tokio::test]
async fn a_wait_takes_only_events_inside_its_window_to_the_microsecond() {
    for (events, received) in [
        (["00.123454", "00.123458"].as_slice(), false),
        (&["00.123454", "00.123456", "00.123458"], true),
    ] {
        let app = Fixture::new().await;
        let automation = waiting_run(&app).await;
        change(
            &app,
            "update automation_steps set started_at = '2026-01-01T00:00:00.123455Z',
                wake_at = '2026-01-01T00:00:00.123457Z';
             update automation_runs set next_step_at = now()",
        )
        .await;
        for second in events {
            sqlx::query(
                "insert into automation_events(org_id, environment_id, contact_id, name, external_id, data, created_at)
                 select org_id, environment_id, id, 'order.paid', $1, '{}', ('2026-01-01T00:00:' || $1 || 'Z')::timestamptz
                 from contacts",
            )
            .bind(second)
            .execute(&app.app.db)
            .await
            .unwrap();
        }
        app.settle().await;
        let run = app.run(automation).await;
        assert_eq!(step(&run, "paid")["output"]["received"], received);
        let matched = "select count(*) from automation_steps s join automation_events e on e.id = s.matched_event_id
            where e.external_id = '00.123456'";
        assert_eq!(app.count(matched).await, i64::from(received));
    }
}

#[tokio::test]
async fn a_restarted_wait_keeps_its_window() {
    let app = Fixture::new().await;
    let automation = waiting_run(&app).await;
    let window = "select coalesce(extract(epoch from started_at) * 1000000 + extract(epoch from wake_at), 0)::bigint
        from automation_steps where step_id = 'paid'";
    let before = app.count(window).await;
    change(
        &app,
        "update automation_steps set status = 'failed', error = 'x', finished_at = now() where step_id = 'paid';
         update automation_runs set status = 'queued', attempts = 0, waiting_for = null, next_step_at = now()",
    )
    .await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(step(&run, "paid")["status"], "waiting");
    assert_eq!(step(&run, "paid")["error"], Value::Null);
    assert_eq!(app.count(window).await, before);
    app.send("order.paid", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.run(automation).await["status"], "completed");
}

#[tokio::test]
async fn a_wait_that_never_began_ignores_what_came_before_its_restart() {
    let app = Fixture::new().await;
    let automation = waiting_run(&app).await;
    change(
        &app,
        "update automation_steps set status = 'failed', error = 'x', wake_at = null,
            started_at = now() - interval '1 hour' where step_id = 'paid';
         update automation_runs set status = 'failed', waiting_for = null",
    )
    .await;
    app.send("order.paid", "ada@example.org", json!({})).await;
    app.settle().await;
    change(
        &app,
        "update automation_runs set status = 'queued', attempts = 0, next_step_at = now()",
    )
    .await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(step(&run, "paid")["status"], "waiting");
    app.send("order.paid", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.run(automation).await["status"], "completed");
}

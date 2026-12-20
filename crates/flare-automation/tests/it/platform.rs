use crate::{
    engine::emit,
    support::{Fixture, chain, delay, email, id, step, trigger, wait},
};
use axum::{Router, http::HeaderMap, routing::post};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use uuid::Uuid;

#[tokio::test]
async fn platform_events_start_runs_and_are_marked_as_read() {
    let app = Fixture::new().await;
    let created = app
        .simple(vec![trigger("contact.created"), email("hello")])
        .await;
    let opened = app
        .simple(vec![trigger("email.opened"), delay("wait", "1 day")])
        .await;
    let received = app
        .simple(vec![trigger("email.received"), delay("wait", "1 day")])
        .await;
    app.send("anything", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.run(created).await["status"], "completed");
    let message: Uuid = sqlx::query_scalar("select id from messages")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    emit(
        &app,
        "email.opened",
        json!({"email_id": message, "automated": true}),
    )
    .await;
    emit(&app, "email.opened", json!({"email_id": message})).await;
    emit(&app, "email.delivered", json!({"email_id": message})).await;
    emit(&app, "email.opened", json!({"email_id": "not-an-id"})).await;
    emit(&app, "domain.updated", json!({"id": message})).await;
    emit(
        &app,
        "email.received",
        json!({"inbound_id": Uuid::new_v4(), "from": "Bob <Bob@example.net>", "subject": "Hi"}),
    )
    .await;
    emit(&app, "email.received", json!({"from": ""})).await;
    app.settle().await;
    assert_eq!(app.run(opened).await["contact"]["email"], "ada@example.org");
    assert_eq!(
        app.run(received).await["contact"]["email"],
        "bob@example.net"
    );
    assert_eq!(
        app.count("select count(*) from event_outbox where automation_dispatched_at is null")
            .await,
        0
    );
    assert_eq!(app.count("select count(*) from automation_events where name in ('email.delivered', 'domain.updated')").await, 0);
    assert_eq!(app.runs(created).await.len(), 2);
}

#[tokio::test]
async fn an_automation_that_triggers_itself_is_stopped_and_explained() {
    let app = Fixture::new().await;
    sqlx::query("insert into contact_properties(org_id, environment_id, name, type) values ($1, $2, 'step', 'string')")
        .bind(app.org_id)
        .bind(app.development)
        .execute(&app.app.db)
        .await
        .unwrap();
    let update = |value: Value| json!({"key": "update", "type": "contact_update", "config": {"properties": {"step": value}}});
    let first = app
        .simple(vec![trigger("contact.updated"), update(json!("one"))])
        .await;
    let second = app
        .simple(vec![trigger("contact.updated"), update(json!("two"))])
        .await;
    let contact = app.contact("ada@example.org").await;
    emit(&app, "contact.updated", json!({"id": contact})).await;
    app.settle().await;
    let mut stopped = 0;
    for automation in [first, second] {
        for run in app.runs(automation).await {
            if run["status_reason"] == "loop_detected" {
                stopped += 1;
                let detail = app
                    .get(&format!("/automations/{automation}/runs/{}", id(&run)))
                    .await;
                assert_eq!(detail["status"], "skipped");
                assert!(
                    detail["error"]
                        .as_str()
                        .unwrap()
                        .starts_with("Stopped to prevent a loop: run ")
                );
            }
        }
    }
    assert!(stopped >= 2, "{stopped}");
    assert!(app.count("select count(*) from automation_runs").await <= 10);
}

#[tokio::test]
async fn goals_exits_and_re_entry_rules_control_a_run() {
    let app = Fixture::new().await;
    let settings = json!({"re_entry": {"rule": "once_per_interval", "interval": "7 days"}, "goal_events": ["order.paid"], "exit_events": ["user.left"]});
    let automation = app
        .automation(
            json!([trigger("go"), delay("pause", "1 day"), email("mail")]),
            chain(&["start", "pause", "mail"]),
            settings.clone(),
        )
        .await;
    assert_eq!(
        app.get(&format!("/automations/{automation}")).await["settings"]["goal_events"],
        json!(["order.paid"])
    );
    for (address, end) in [
        ("ada@example.org", "order.paid"),
        ("bob@example.org", "user.left"),
    ] {
        app.send("go", address, json!({})).await;
        app.send("go", address, json!({})).await;
        app.send(end, address, json!({})).await;
    }
    app.settle().await;
    let runs = app.runs(automation).await;
    let reasons: Vec<_> = runs
        .iter()
        .map(|run| {
            (
                run["status"].as_str().unwrap(),
                run["status_reason"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        reasons,
        [("completed", "goal_reached"), ("completed", "exit_event")]
    );
    app.rewind("8 days").await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.runs(automation).await.len(), 3);
    let once = app
        .automation(
            json!([trigger("join"), delay("pause", "1 day")]),
            chain(&["start", "pause"]),
            json!({"re_entry": {"rule": "once"}}),
        )
        .await;
    for _ in 0..4 {
        app.send("join", "ada@example.org", json!({})).await;
    }
    futures::future::join_all((0..4).map(|_| app.settle())).await;
    assert_eq!(app.runs(once).await.len(), 1);
    for bad in [
        json!({"quiet_hours": {"start": "22:00", "end": "07:00", "time_zone": "Mars"}}),
        json!({"re_entry": {"rule": "never"}}),
    ] {
        assert_eq!(
            app.request(
                "PATCH",
                &format!("/automations/{automation}"),
                json!({"settings": bad})
            )
            .await
            .status,
            422
        );
    }
}

#[tokio::test]
async fn quiet_hours_hold_an_email_until_they_end() {
    let app = Fixture::new().await;
    let now = chrono::Utc::now();
    let clock = |hours: i64| {
        (now + chrono::TimeDelta::hours(hours))
            .format("%H:%M")
            .to_string()
    };
    let settings =
        json!({"quiet_hours": {"start": clock(-1), "end": clock(2), "time_zone": "UTC"}});
    let automation = app
        .automation(
            json!([trigger("go"), email("mail")]),
            chain(&["start", "mail"]),
            settings,
        )
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(
        (
            run["status"].as_str(),
            step(&run, "mail")["status"].as_str()
        ),
        (Some("running"), Some("waiting"))
    );
    let resumes: chrono::DateTime<chrono::Utc> = step(&run, "mail")["resumes_at"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let hours = (resumes - now).num_minutes();
    assert!((118..=120).contains(&hours), "{hours}");
    assert_eq!(app.emails().await.len(), 0);
    sqlx::query("update automation_runs set settings = '{}', next_step_at = now()")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.settle().await;
    assert_eq!(app.run(automation).await["status"], "completed");
}

type Seen = Arc<Mutex<Vec<(HeaderMap, Value)>>>;

async fn receiver(status: Arc<Mutex<u16>>, seen: Seen) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new().route(
        "/hook",
        post(
            move |headers: HeaderMap, body: axum::Json<Value>| async move {
                seen.lock().unwrap().push((headers, body.0));
                let status = axum::http::StatusCode::from_u16(*status.lock().unwrap()).unwrap();
                (status, axum::Json(json!({"vip": true, "coupon": "SAVE"})))
            },
        ),
    );
    tokio::spawn(async move { axum::serve(listener, router).await });
    origin
}

#[tokio::test]
async fn a_webhook_step_is_signed_retried_and_feeds_later_steps() {
    let status = Arc::new(Mutex::new(500));
    let seen = Seen::default();
    let origin = receiver(status.clone(), seen.clone()).await;
    let app = Fixture::with_env(&[("WEBHOOK_ALLOWED_ORIGINS", &origin)]).await;
    let mut mail = email("mail");
    mail["config"]["template"]["variables"] = json!({"plan": {"var": "steps.ask.response.coupon"}});
    let automation = app
        .automation(
            json!([
                trigger("go"),
                {"key": "ask", "type": "webhook", "config": {"url": format!("{origin}/hook")}},
                {"key": "vip", "type": "condition", "config": {"type": "rule", "field": "steps.ask.response.vip", "operator": "eq", "value": true}},
                mail
            ]),
            json!([{"from": "start", "to": "ask"}, {"from": "ask", "to": "vip"}, {"from": "vip", "to": "mail", "type": "condition_met"}]),
            json!({}),
        )
        .await;
    let secret = app.get(&format!("/automations/{automation}")).await["signing_secret"].clone();
    assert!(secret.as_str().unwrap().starts_with("whsec_"));
    app.send("go", "ada@example.org", json!({"order": 7})).await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(
        (run["status"].as_str(), run["error"].as_str()),
        (
            Some("running"),
            Some("The webhook answered with status 500.")
        )
    );
    *status.lock().unwrap() = 200;
    app.rewind("1 hour").await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(run["status"], "completed");
    assert_eq!(
        step(&run, "ask")["output"],
        json!({"status": 200, "response": {"vip": true, "coupon": "SAVE"}})
    );
    assert!(
        app.emails().await[0]["html"]
            .as_str()
            .unwrap()
            .contains("plan SAVE")
    );
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].0["svix-id"], seen[1].0["svix-id"]);
    assert!(
        seen[0].0["svix-signature"]
            .to_str()
            .unwrap()
            .starts_with("v1,")
    );
    assert_eq!(seen[1].1["data"]["event"], json!({"order": 7}));
    assert_eq!(seen[1].1["data"]["contact"]["email"], "ada@example.org");
}

#[tokio::test]
async fn a_wait_keeps_no_worker_busy_and_ignores_other_events() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![
            trigger("go"),
            wait("paid", "order.paid"),
            email("mail"),
        ])
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    app.send("page.viewed", "ada@example.org", json!({})).await;
    let due = "select count(*) from automation_runs where next_step_at <= now()";
    app.settle().await;
    assert_eq!(app.count(due).await, 0);
    app.send("order.paid", "ada@example.org", json!({})).await;
    app.settle().await;
    assert_eq!(app.run(automation).await["status"], "completed");
}

#[tokio::test]
async fn statistics_count_each_step_and_its_emails() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![
            trigger("go"),
            email("mail"),
            delay("pause", "1 day"),
            email("last"),
        ])
        .await;
    for name in ["ada", "bob", "cleo", "dan"] {
        app.send("go", &format!("{name}@example.org"), json!({}))
            .await;
    }
    app.settle().await;
    for statement in [
        "update message_recipients set delivered_at = now() where address <> 'dan@example.org'",
        "update message_recipients set opened_at = now() where address = 'ada@example.org'",
        "update message_recipients set clicked_at = now() where address = 'bob@example.org'",
        "update message_recipients set bounced_at = now() where address = 'dan@example.org'",
    ] {
        sqlx::query(statement).execute(&app.app.db).await.unwrap();
    }
    let stats = app.get(&format!("/automations/{automation}/stats")).await;
    assert_eq!(stats["runs"]["running"], 4);
    let mail = step(&stats, "mail");
    assert_eq!(
        (&mail["entered"], &mail["completed"]),
        (&json!(4), &json!(4))
    );
    let emails = &mail["emails"];
    assert_eq!(
        (
            &emails["delivered"],
            &emails["opened"],
            &emails["clicked"],
            &emails["bounced"]
        ),
        (&json!(3), &json!(2), &json!(1), &json!(1))
    );
    assert!((emails["open_rate"].as_f64().unwrap() - 2.0 / 3.0).abs() < 1e-9);
    assert_eq!(step(&stats, "pause")["waiting"], 4);
    assert_eq!(step(&stats, "last")["entered"], 0);
    assert_eq!(step(&stats, "last")["emails"]["open_rate"], Value::Null);
}

#[tokio::test]
async fn a_simulation_returns_the_path_and_the_emails_without_side_effects() {
    let app = Fixture::new().await;
    let rule = |field: &str, value: Value| json!({"type": "rule", "field": field, "operator": "eq", "value": value});
    let automation = app
        .automation(
            json!([
                trigger("go"), email("hello"), wait("paid", "order.paid"),
                {"key": "opened", "type": "condition", "config": rule("steps.hello.opened", json!(true))},
                {"key": "rename", "type": "contact_update", "config": {"first_name": {"var": "event.name"}}},
                email("thanks")
            ]),
            json!([
                {"from": "start", "to": "hello"}, {"from": "hello", "to": "paid"},
                {"from": "paid", "to": "opened", "type": "timeout"},
                {"from": "opened", "to": "rename", "type": "condition_met"}, {"from": "rename", "to": "thanks"}
            ]),
            json!({}),
        )
        .await;
    let before = app.count("select count(*) from event_outbox").await;
    let path = format!("/automations/{automation}/simulate");
    let keys = |result: &Value| -> Vec<String> {
        result["steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|step| step["key"].as_str().unwrap().to_owned())
            .collect()
    };
    let result = app
        .request("POST", &path, json!({"email": "ada@example.org", "payload": {"name": "Grace"}, "steps": {"hello": {"opened": true}}, "at": "2026-01-01T00:00:00Z"}))
        .await
        .expect(200);
    assert_eq!(result["status"], "completed");
    assert_eq!(
        keys(&result),
        ["hello", "paid", "opened", "rename", "thanks"]
    );
    assert_eq!(result["emails"][0]["subject"], "Hello ");
    assert_eq!(result["emails"][1]["subject"], "Hello Grace");
    assert_eq!(result["emails"][1]["at"], "2026-01-02T00:00:00Z");
    let result = app
        .request("POST", &path, json!({"events": {"order.paid": {}}}))
        .await
        .expect(200);
    assert_eq!(keys(&result), ["hello", "paid"]);
    let result = app
        .request("POST", &path, json!({"contact": {"unsubscribed": true}}))
        .await
        .expect(200);
    assert_eq!(result["emails"], json!([]));
    assert_eq!(app.count("select count(*) from event_outbox").await, before);
    for table in [
        "select count(*) from contacts",
        "select count(*) from messages",
        "select count(*) from automation_runs",
    ] {
        assert_eq!(
            sqlx::query_scalar::<_, i64>(table)
                .fetch_one(&app.app.db)
                .await
                .unwrap(),
            0
        );
    }
}

#[tokio::test]
async fn an_email_step_uses_the_template_sender_and_reply_address() {
    let app = Fixture::new().await;
    sqlx::query("update template_versions set sender = 'Team <team@example.com>', reply_to = '{help@example.com}'")
        .execute(&app.app.db)
        .await
        .unwrap();
    let plain = json!({"key": "mail", "type": "send_email", "config": {"template": {"id": "welcome"}, "subject": "For {{first_name}}"}});
    app.simple(vec![trigger("go"), plain]).await;
    app.contact("ada@example.org").await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    let sent = &app.emails().await[0];
    assert_eq!(
        (&sent["from"], &sent["reply_to"]),
        (
            &json!("Team <team@example.com>"),
            &json!(["help@example.com"])
        )
    );
    assert_eq!(sent["subject"], "For Ada");
    let from: Value = sqlx::query_scalar("select definition->'steps'->0->'from' from automations")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(from, "Team <team@example.com>");
}

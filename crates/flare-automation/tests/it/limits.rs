use crate::support::{Fixture, chain, delay, email, step, trigger, wait};
use flare_core::Tenant;
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

struct Neighbour<'a> {
    app: &'a Fixture,
    tenant: Tenant,
    bearer: String,
}

impl<'a> Neighbour<'a> {
    async fn new(app: &'a Fixture) -> Self {
        let (org_id, environment_id): (Uuid, Uuid) = sqlx::query_as(
            "with org as (insert into organizations(name, slug) values ('Other', 'other') returning id)
             insert into environments(org_id, name) select id, 'Development' from org returning org_id, id",
        )
        .fetch_one(&app.app.db)
        .await
        .unwrap();
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let (_, key) = app.create_key(tenant, "full_access", None).await;
        Self {
            app,
            tenant,
            bearer: format!("Bearer {key}"),
        }
    }

    async fn post(&self, path: &str, body: Value) -> Value {
        let headers = [("authorization", self.bearer.as_str())];
        let response = self
            .app
            .call_with(&self.app.router, "POST", path, Some(body), &headers)
            .await;
        assert!(response.status.is_success(), "{}", response.json);
        response.json
    }

    async fn automate(&self, event: &str) {
        let steps = json!([trigger(event), delay("pause", "1 hour")]);
        let connections = chain(&["start", "pause"]);
        self.post(
            "/automations",
            json!({"name": "Other", "status": "enabled", "steps": steps, "connections": connections}),
        )
        .await;
    }

    async fn waiting_runs(&self) -> i64 {
        sqlx::query_scalar(
            "select count(*) from automation_runs where org_id = $1 and status = 'waiting'",
        )
        .bind(self.tenant.org_id)
        .fetch_one(&self.app.app.db)
        .await
        .unwrap()
    }
}

async fn silent_endpoint() -> (String, Arc<AtomicUsize>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let calls = Arc::new(AtomicUsize::new(0));
    let counted = calls.clone();
    tokio::spawn(async move {
        let mut open = Vec::new();
        while let Ok((connection, _)) = listener.accept().await {
            open.push(connection);
            counted.fetch_add(1, Ordering::SeqCst);
        }
    });
    (origin, calls)
}

fn webhook(key: &str, origin: &str) -> Value {
    json!({"key": key, "type": "webhook", "config": {"url": format!("{origin}/hook")}})
}

async fn until(what: &str, mut reached: impl AsyncFnMut() -> bool) {
    let started = Instant::now();
    while !reached().await {
        assert!(
            started.elapsed() < Duration::from_secs(8),
            "{what} took too long"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn huge_condition() -> Value {
    let check = json!({"==": [{"var": "event.list"}, 1]});
    let group = json!({"or": vec![check; 20]});
    json!({"and": vec![group; 20]})
}

async fn typescript_automation(app: &Fixture, definition: Value) -> Uuid {
    sqlx::query_scalar(
        "insert into automations(org_id, environment_id, identifier, name, definition, enabled)
         values ($1, $2, 'ts', 'TS', $3, true) returning id",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(definition)
    .fetch_one(&app.app.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_huge_condition_is_refused_when_it_is_saved_and_when_it_runs() {
    let app = Fixture::new().await;
    let expression = huge_condition();
    let filter = json!({"type": "json_logic", "expression": expression});
    let mut waiting = wait("big", "order.paid");
    waiting["config"]["filter_rule"] = filter.clone();
    for big in [
        json!({"key": "big", "type": "condition", "config": filter}),
        waiting,
    ] {
        let body = json!({"name": "Big", "steps": [trigger("go"), big], "connections": chain(&["start", "big"])});
        let refused = app.request("POST", "/automations", body).await.expect(422);
        assert_eq!(
            refused["message"],
            "Step \"big\": The condition is too large. It can have at most 500 rules, groups and expression values."
        );
    }
    let automation = typescript_automation(
        &app,
        json!({"trigger": "go", "entry": "big", "steps": [
            {"id": "big", "name": "Big", "type": "condition", "condition": expression, "then": null, "else": null}
        ]}),
    )
    .await;
    app.send("go", "ada@example.org", json!({"list": [1, 2, 3]}))
        .await;
    app.settle().await;
    let run = app.run(automation).await;
    assert_eq!(
        (run["status"].as_str(), run["status_reason"].as_str()),
        (Some("failed"), Some("invalid_condition"))
    );
    let simulated = app
        .request(
            "POST",
            &format!("/automations/{automation}/simulate"),
            json!({}),
        )
        .await
        .expect(200);
    assert_eq!(simulated["status_reason"], "invalid_condition");
}

#[tokio::test]
async fn a_simulation_takes_small_inputs_and_returns_a_bounded_answer() {
    let app = Fixture::new().await;
    let large = "x".repeat(64 * 1024);
    let automation = app
        .simple(vec![trigger("go"), delay("pause", "1 hour")])
        .await;
    let path = format!("/automations/{automation}/simulate");
    for (field, body) in [
        ("payload", json!({"payload": {"text": large}})),
        ("contact", json!({"contact": {"first_name": large}})),
        ("events", json!({"events": {"order.paid": large}})),
        ("steps", json!({"steps": {"pause": {"text": large}}})),
    ] {
        let refused = app.request("POST", &path, body).await.expect(422);
        assert_eq!(
            refused["message"],
            format!("The `{field}` must be at most 64 KiB.")
        );
    }
    app.template(
        "heavy",
        "Hi",
        &format!("{}{{{{first_name}}}}", "y".repeat(1_900_000)),
        json!({"first_name": "there"}),
    )
    .await;
    let mails = (0..12).map(|index| {
        let mut mail = email(&format!("mail{index}"));
        mail["config"]["template"]["id"] = "heavy".into();
        mail
    });
    let automation = app
        .simple(std::iter::once(trigger("go")).chain(mails).collect())
        .await;
    let refused = app
        .request(
            "POST",
            &format!("/automations/{automation}/simulate"),
            json!({}),
        )
        .await
        .expect(422);
    assert_eq!(
        refused["message"],
        "The templates of this automation total more than 20 MiB, which is too large to simulate."
    );
}

#[tokio::test]
async fn a_run_fails_before_it_loads_too_much_data() {
    let app = Fixture::new().await;
    sqlx::query(
        "insert into contact_properties(org_id, environment_id, name, type) values ($1, $2, 'note', 'string')",
    )
    .bind(app.org_id)
    .bind(app.development)
    .execute(&app.app.db)
    .await
    .unwrap();
    let automation = app
        .simple(vec![
            trigger("go"),
            delay("pause", "1 hour"),
            json!({"key": "note", "type": "contact_update", "config": {"properties": {"note": {"var": "event.text"}}}}),
        ])
        .await;
    let text = |length: usize| json!({"text": "x".repeat(length)});
    app.send("go", "long@example.org", text(4001)).await;
    app.send("go", "full@example.org", text(4000)).await;
    app.settle().await;
    sqlx::query(
        "insert into automation_steps(org_id, environment_id, run_id, step_id, type, status, output)
         select r.org_id, r.environment_id, r.id, 'call' || n, 'webhook', 'completed', to_jsonb(repeat('x', 60000))
         from automation_runs r join contacts c on c.id = r.contact_id and c.email = 'full@example.org', generate_series(1, 9) n",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    app.rewind("2 hours").await;
    app.settle().await;
    let mut reasons: Vec<String> = app
        .runs(automation)
        .await
        .iter()
        .map(|run| run["status_reason"].as_str().unwrap_or_default().to_owned())
        .collect();
    reasons.sort();
    assert_eq!(reasons, ["invalid_contact_value", "step_data_too_large"]);
}

#[tokio::test]
async fn a_run_that_stops_the_server_every_time_ends_as_failed() {
    let (origin, calls) = silent_endpoint().await;
    let app = Fixture::with_env(&[("WEBHOOK_ALLOWED_ORIGINS", &origin)]).await;
    let automation = app
        .simple(vec![
            trigger("go"),
            delay("pause", "1 hour"),
            webhook("ask", &origin),
        ])
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    app.settle().await;
    app.rewind("2 hours").await;
    for crash in 1..=5 {
        let jobs = flare_automation::jobs(&app.app);
        let server = tokio::spawn(flare_core::jobs::run(
            app.app.clone(),
            jobs,
            CancellationToken::new(),
        ));
        until("the webhook call", async || {
            calls.load(Ordering::SeqCst) == crash
        })
        .await;
        server.abort();
        assert!(server.await.unwrap_err().is_cancelled());
        let status = app.run(automation).await["status"].clone();
        assert_eq!(status, "running", "after {crash} crashes");
        sqlx::query("update automation_runs set lease_until = now() - interval '1 second'")
            .execute(&app.app.db)
            .await
            .unwrap();
    }
    app.settle().await;
    assert_eq!(calls.load(Ordering::SeqCst), 5);
    let run = app.run(automation).await;
    assert_eq!(
        (run["status"].as_str(), run["status_reason"].as_str()),
        (Some("failed"), Some("internal_error"))
    );
    assert_eq!(
        step(&run, "ask")["error"]["message"],
        "The server stopped each time it ran this step."
    );
}

#[tokio::test]
async fn a_silent_endpoint_does_not_hold_up_other_organizations() {
    let (origin, calls) = silent_endpoint().await;
    let app = Fixture::with_env(&[("WEBHOOK_ALLOWED_ORIGINS", &origin)]).await;
    app.simple(vec![trigger("go"), webhook("ask", &origin)])
        .await;
    for index in 0..40 {
        app.send("go", &format!("user{index}@example.org"), json!({}))
            .await;
    }
    let neighbour = Neighbour::new(&app).await;
    neighbour.automate("hello").await;
    let jobs = flare_automation::jobs(&app.app);
    let server = tokio::spawn(flare_core::jobs::run(
        app.app.clone(),
        jobs,
        CancellationToken::new(),
    ));
    until("the first webhook calls", async || {
        calls.load(Ordering::SeqCst) >= 4
            && app
                .count("select count(*) from automation_events where dispatched_at is null")
                .await
                == 0
    })
    .await;
    neighbour
        .post(
            "/events/send",
            json!({"event": "hello", "email": "bob@example.org"}),
        )
        .await;
    until("the other organization's run", async || {
        neighbour.waiting_runs().await == 1
    })
    .await;
    assert_eq!(calls.load(Ordering::SeqCst), 4);
    server.abort();
}

#[tokio::test]
async fn an_import_does_not_hold_up_the_events_of_other_organizations() {
    let app = Fixture::new().await;
    let neighbour = Neighbour::new(&app).await;
    neighbour.automate("contact.created").await;
    app.simple(vec![trigger("imported"), delay("pause", "1 hour")])
        .await;
    for statement in [
        "insert into contacts(org_id, environment_id, email)
         select $1, $2, 'user' || n || '@example.org' from generate_series(1, 1200) n",
        "insert into event_outbox(org_id, environment_id, type, data, created_at, actor)
         select org_id, environment_id, 'contact.created', jsonb_build_object('id', id), now() - interval '1 hour', 'system'
         from contacts where org_id = $1 and environment_id = $2",
        "insert into automation_events(org_id, environment_id, contact_id, name, external_id, created_at)
         select org_id, environment_id, id, 'imported', id::text, now() - interval '1 hour'
         from contacts where org_id = $1 and environment_id = $2",
    ] {
        sqlx::query(statement)
            .bind(app.org_id)
            .bind(app.development)
            .execute(&app.app.db)
            .await
            .unwrap();
    }
    sqlx::query(
        "with contact as (insert into contacts(org_id, environment_id, email) values ($1, $2, 'bob@example.org') returning id)
         insert into event_outbox(org_id, environment_id, type, data, actor)
         select $1, $2, 'contact.created', jsonb_build_object('id', id), 'system' from contact",
    )
    .bind(neighbour.tenant.org_id)
    .bind(neighbour.tenant.environment_id)
    .execute(&app.app.db)
    .await
    .unwrap();
    for job in flare_automation::jobs(&app.app) {
        job.run_once(&app.app).await.unwrap();
    }
    assert_eq!(neighbour.waiting_runs().await, 1);
    let left = app
        .count("select count(*) from event_outbox where automation_dispatched_at is null")
        .await;
    assert!(left > 1000, "{left}");
}

#[tokio::test]
async fn a_step_done_by_the_typescript_engine_meanwhile_is_not_done_again() {
    let app = Fixture::new().await;
    let automation = app
        .simple(vec![trigger("go"), email("first"), email("second")])
        .await;
    app.send("go", "ada@example.org", json!({})).await;
    let mut typescript = app.app.db.begin().await.unwrap();
    sqlx::query("select pg_advisory_xact_lock(hashtextextended($1::text || '/sending-policy', 0))")
        .bind(app.org_id)
        .execute(&mut *typescript)
        .await
        .unwrap();
    let finish = async {
        until("the claim", async || {
            app.count(
                "select count(*) from pg_locks l join automation_runs r on r.claim_id is not null
                 where l.locktype = 'advisory' and not l.granted
                    and l.database = (select oid from pg_database where datname = current_database())",
            )
            .await
                == 1
        })
        .await;
        sqlx::query(
            "with run as (update automation_runs set current_step = 'second', next_step_at = now(), attempts = 0
                returning org_id, environment_id, id)
             insert into automation_steps(org_id, environment_id, run_id, step_id, type, status, finished_at)
             select org_id, environment_id, id, 'first', 'send_email', 'completed', now() from run",
        )
        .execute(&mut *typescript)
        .await
        .unwrap();
        typescript.commit().await.unwrap();
    };
    tokio::join!(app.settle(), finish);
    assert_eq!(app.emails().await.len(), 1);
    let run = app.run(automation).await;
    assert_eq!(run["status"], "completed");
    assert_eq!(step(&run, "first")["output"], Value::Null);
    assert_eq!(step(&run, "second")["output"]["to"], "ada@example.org");
}

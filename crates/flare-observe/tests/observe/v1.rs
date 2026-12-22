use crate::support::{Bench, Receiver};
use axum::{
    Json, Router,
    middleware::from_fn_with_state,
    routing::{get, post},
};
use chrono::Utc;
use flare_core::testing::TestResponse;
use flare_delivery::events::EventKind;
use serde_json::{Value, json};
use uuid::Uuid;

const NOBODY: &str = "00000000-0000-4000-8000-000000000000";

async fn with_key(bench: &Bench, key: &str, method: &str, path: &str) -> TestResponse {
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    let body = (method != "GET").then(|| json!({}));
    bench
        .test
        .call_with(&bench.api, method, path, body, &headers)
        .await
}

async fn refused_to_others(bench: &Bench, routes: &[(&str, String)]) {
    let tenant = bench.test.tenant();
    let (id, reader) = bench.test.create_key(tenant, "full_access", None).await;
    sqlx::query(
        "with full_key as (update api_keys set revoked_at = now() where id = $1 returning *)
         insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission)
         select org_id, environment_id, name, 'restricted:' || token_hash, prefix, 'read_only' from full_key",
    )
    .bind(id)
    .execute(&bench.test.app.db)
    .await
    .unwrap();
    let (_, sender) = bench.test.create_key(tenant, "sending_access", None).await;
    for (method, path) in routes {
        let refused = with_key(bench, &reader, method, path).await;
        assert_eq!(refused.status, 403, "{method} {path}");
        let refused = with_key(bench, &sender, method, path).await;
        assert_eq!(refused.status, 403, "{method} {path}");
    }
}

async fn unknown_to_another_tenant(bench: &Bench, routes: &[(&str, String)], status: u16) {
    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    for (method, path) in routes {
        let answer = with_key(bench, &key, method, path).await;
        assert_eq!(answer.status, status, "{method} {path}: {}", answer.json);
    }
}

#[tokio::test]
async fn webhooks_keep_the_old_shapes() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let body = json!({"name": " Orders ", "url": receiver.url});
    let made = bench.ok("POST", "/v1/webhooks", body).await;
    let id = made["id"].as_str().unwrap().to_owned();
    assert_eq!(made["name"], "Orders");
    assert_eq!(made["events"], json!(["*"]));
    assert_eq!(made["enabled"], true);
    assert!(made["secret"].as_str().unwrap().starts_with("whsec_"));

    let listed = bench.get("/v1/webhooks").await;
    let fields: Vec<&String> = listed[0].as_object().unwrap().keys().collect();
    assert_eq!(fields.len(), 8, "{fields:?}");
    assert!(!listed.to_string().contains("whsec_"));

    let path = format!("/v1/webhooks/{id}");
    let changed = bench
        .ok(
            "PATCH",
            &path,
            json!({"events": ["email.*"], "enabled": false}),
        )
        .await;
    assert_eq!(
        changed,
        json!({"id": id, "name": "Orders", "url": receiver.url, "events": ["email.*"], "enabled": false})
    );
    bench
        .fails("POST", &format!("{path}/test"), json!({}), 400)
        .await;
    bench
        .sql(
            "update webhook_endpoints set disabled_reason = 'broken';
             insert into operation_alerts(org_id, environment_id, kind, resource_id, message)
                select org_id, environment_id, 'webhook.disabled', id, 'broken' from webhook_endpoints;",
        )
        .await;
    let alerts = bench.get("/v1/operation-alerts").await;
    assert_eq!(alerts[0]["resource_id"], id.as_str());
    bench.ok("PATCH", &path, json!({"enabled": true})).await;
    assert_eq!(bench.get("/v1/operation-alerts").await, json!([]));
    assert_eq!(
        bench.get("/v1/webhooks").await[0]["disabled_reason"],
        Value::Null
    );

    let rotated = bench.ok("POST", &format!("{path}/rotate"), json!({})).await;
    assert_eq!(rotated["previous_secret_grace_hours"], 24);
    assert_ne!(rotated["secret"], made["secret"]);

    let event = bench.ok("POST", &format!("{path}/test"), json!({})).await;
    bench.deliver().await;
    let hook = receiver.take().remove(0);
    assert_eq!(hook.json()["id"], event["id"]);
    assert_eq!(hook.json()["type"], "webhook.test");
    assert_eq!(
        hook.json()["data"]["message"],
        "Flare webhook connection test"
    );
    assert_eq!(
        hook.header("svix-signature").split(' ').count(),
        2,
        "the previous secret still signs"
    );
    let audits =
        "select count(*) from audit_logs where action in ('webhook.created', 'webhook.updated',
        'webhook.secret_rotated', 'webhook.test_requested')";
    assert_eq!(bench.count(audits).await, 5);

    let routes = [
        ("PATCH", path.clone()),
        ("POST", format!("{path}/rotate")),
        ("POST", format!("{path}/test")),
    ];
    unknown_to_another_tenant(&bench, &routes, 404).await;
    refused_to_others(&bench, &routes).await;
    refused_to_others(&bench, &[("POST", "/v1/webhooks".into())]).await;
}

#[tokio::test]
async fn bad_webhooks_are_refused_with_400() {
    let bench = Bench::new(&[]).await;
    let url = "https://example.com/hook";
    for body in [
        json!({"url": url}),
        json!({"name": " ", "url": url}),
        json!({"name": "x".repeat(121), "url": url}),
        json!({"name": "a", "url": "ftp://example.com"}),
        json!({"name": "a", "url": "http://10.0.0.1/hook"}),
        json!({"name": "a", "url": "https://user:pass@example.com"}),
        json!({"name": "a", "url": url, "events": []}),
        json!({"name": "a", "url": url, "events": ["Email.Sent"]}),
        json!({"name": "a", "url": url, "extra": true}),
        json!({"name": "a", "url": url, "enabled": "yes"}),
    ] {
        bench.fails("POST", "/v1/webhooks", body, 400).await;
    }
    let made = bench
        .ok("POST", "/v1/webhooks", json!({"name": "a", "url": url}))
        .await;
    let path = format!("/v1/webhooks/{}", made["id"].as_str().unwrap());
    for body in [
        json!({"name": null}),
        json!({"extra": 1}),
        json!({"events": null}),
    ] {
        bench.fails("PATCH", &path, body, 400).await;
    }
    bench
        .fails("PATCH", "/v1/webhooks/nope", json!({}), 400)
        .await;
}

#[tokio::test]
async fn deliveries_are_listed_and_replayed() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let (endpoint, _) = bench.webhook(&receiver.url, &["contact.*"]).await;
    receiver.answer(500);
    bench.emit("contact.created", json!({"id": "1"})).await;
    bench.exhaust().await;
    let page = bench
        .get(&format!(
            "/v1/webhook-deliveries?endpoint_id={endpoint}&status=failed&limit=5"
        ))
        .await;
    assert_eq!((&page["page"], &page["limit"]), (&json!(1), &json!(5)));
    let row = &page["data"][0];
    assert_eq!(row["type"], "contact.created");
    assert_eq!(row["attempts"], 8);
    assert!(row["endpoint_name"].is_string() && row["payload"].is_string());
    let path = format!("/v1/webhook-deliveries/{}", row["id"].as_str().unwrap());
    let detail = bench.get(&path).await;
    let attempts = detail["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 8);
    assert_eq!(attempts[0]["ordinal"], 1);
    assert_eq!(attempts[0]["status_code"], 500);

    receiver.answer(200);
    let replay = format!("{path}/replay");
    let answer = bench.ok("POST", &replay, json!({})).await;
    assert_eq!(answer, json!({"id": row["id"], "replayed": true}));
    let waiting = bench.get(&path).await;
    assert_eq!(waiting["status"], "pending");
    assert_eq!(waiting["replays"], 1);
    assert_eq!(waiting["cycle_attempts"], 0);
    bench.deliver().await;
    assert_eq!(bench.get(&path).await["status"], "delivered");

    bench
        .sql("update webhook_endpoints set enabled = false")
        .await;
    bench.fails("POST", &replay, json!({}), 400).await;
    let unknown = format!("/v1/webhook-deliveries/{NOBODY}/replay");
    bench.fails("POST", &unknown, json!({}), 400).await;
    for bad in ["status=done", "limit=101", "page=0", "endpoint_id=x"] {
        let path = format!("/v1/webhook-deliveries?{bad}");
        bench
            .test
            .call(&bench.api, "GET", &path, None)
            .await
            .expect(400);
    }
    unknown_to_another_tenant(&bench, &[("GET", path.clone())], 404).await;
    unknown_to_another_tenant(&bench, &[("POST", replay.clone())], 400).await;
    refused_to_others(&bench, &[("POST", replay)]).await;
}

async fn stored(bench: &Bench, path: &str, status: i32, minutes: i32) -> Uuid {
    sqlx::query_scalar(
        "insert into request_logs(id, org_id, environment_id, key_id, actor_id, method, path, status,
            latency_ms, request_body, response_body, created_at)
         values (gen_random_uuid(), $1, $2, $3, $3::text, 'GET', $4, $5, 12,
            '{\"body\": {\"note\": \"kept\"}, \"query\": {\"token\": \"private\"}}', '{\"secret\": \"private\"}',
            now() - make_interval(mins => $6)) returning id",
    )
    .bind(bench.test.org_id)
    .bind(bench.test.development)
    .bind(bench.test.key_id)
    .bind(path)
    .bind(status)
    .bind(minutes)
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn logs_are_searched_summed_and_exported() {
    let bench = Bench::new(&[]).await;
    let first = stored(&bench, "/v1/contacts", 200, 3).await;
    stored(&bench, "/v1/templates/:id", 404, 2).await;
    stored(&bench, "=cmd", 500, 60 * 48).await;
    let total = async |query: &str| {
        let page = bench.get(&format!("/v1/logs?{query}")).await;
        page["data"].as_array().unwrap().len()
    };
    for (query, count) in [
        ("", 3),
        ("q=TEMPLATES", 1),
        ("status=404", 1),
        ("status_class=5", 1),
        ("method=POST", 0),
        ("limit=1&page=2", 1),
        ("to=2020-01-01T00:00:00Z", 0),
        ("from=2020-01-01T00:00:00Z", 3),
    ] {
        assert_eq!(total(query).await, count, "{query}");
    }
    for bad in [
        "status=99",
        "status_class=6",
        "method=get",
        "from=2020-01-01",
        "limit=0",
    ] {
        let path = format!("/v1/logs?{bad}");
        bench
            .test
            .call(&bench.api, "GET", &path, None)
            .await
            .expect(400);
    }
    let log = bench.get(&format!("/v1/logs/{first}")).await;
    assert_eq!(log["request_body"]["body"], json!({"note": "kept"}));
    assert!(!log.to_string().contains("private"), "{log}");
    let templates = bench.get("/v1/logs?q=templates").await;
    assert_eq!(
        templates["data"][0]["response_body"],
        "[EMAIL CONTENT REDACTED]"
    );
    assert_eq!(
        bench.get("/v1/logs/summary").await,
        json!({"window_hours": 24, "total": 2,
            "classes": [{"status_class": 2, "count": 1}, {"status_class": 4, "count": 1}]})
    );
    let file = bench
        .test
        .call(&bench.api, "GET", "/v1/logs/export", None)
        .await;
    assert_eq!(
        file.headers["content-disposition"],
        "attachment; filename=\"flare-requests.csv\""
    );
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    let lines: Vec<&str> = text.split("\r\n").collect();
    assert_eq!(lines.len(), 4);
    assert_eq!(
        lines[0],
        "id,method,path,status,key_id,latency_ms,created_at"
    );
    assert!(lines[3].contains("\"'=cmd\""), "{}", lines[3]);
    let routes = [("GET", format!("/v1/logs/{first}"))];
    unknown_to_another_tenant(&bench, &routes, 404).await;
}

#[tokio::test]
async fn logs_stored_before_the_privacy_rules_are_cleaned_when_read() {
    let bench = Bench::new(&[]).await;
    let hash = "c5".repeat(32);
    let copied = json!({"subscriberHash": hash, "proof": hash}).to_string();
    let inbox = "[INBOX CREDENTIAL REDACTED]";
    let logs = "[LOG CONTENT REDACTED]";
    let nested =
        json!({"data": [{"path": "/v1/logs/:id", "response_body": {"response_body": copied}}]});
    let cases = [
        (
            "/v1/subscribers/:id/inbox-token",
            json!(copied),
            Some(inbox),
        ),
        (
            "/V1/SUBSCRIBERS/customer-17/INBOX-TOKEN/",
            json!(copied),
            Some(inbox),
        ),
        ("/v1/logs", nested.clone(), Some(logs)),
        ("/V1/LOGS/:id/", nested, Some(logs)),
        (
            "/v1/subscribers/:id",
            json!({"subscriberId": "customer-17", "nested": [{"SUBSCRIBER-HASH": hash}],
                "diagnostic": format!("https://inbox.example.test/s?subscriberHash={hash}&page=2")}),
            None,
        ),
    ];
    for (path, response, marker) in cases {
        let id = stored(&bench, path, 200, 1).await;
        let query =
            json!({"body": {"subscriberId": "customer-17"}, "query": {"subscriber_hash": hash}});
        sqlx::query("update request_logs set request_body = $2, response_body = $3 where id = $1")
            .bind(id)
            .bind(query)
            .bind(&response)
            .execute(&bench.test.app.db)
            .await
            .unwrap();
        let one = bench.get(&format!("/v1/logs/{id}")).await;
        let list = bench.get("/v1/logs?limit=100").await;
        let rows = list["data"].as_array().unwrap();
        let listed = rows.iter().find(|row| row["id"] == json!(id)).unwrap();
        for row in [&one, listed] {
            assert!(!row.to_string().contains(&hash), "{path}: {row}");
            assert_eq!(row["path"], path);
            assert_eq!(row["latency_ms"], 12);
            match marker {
                Some(marker) => {
                    assert_eq!(
                        row["request_body"],
                        json!({"body": marker, "query": marker})
                    );
                    assert_eq!(row["response_body"], marker);
                }
                None => {
                    let request = json!({"body": {"subscriberId": "customer-17"},
                        "query": {"subscriber_hash": "[REDACTED]"}});
                    assert_eq!(row["request_body"], request);
                    assert_eq!(row["response_body"]["subscriberId"], "customer-17");
                    assert!(
                        row["response_body"]["diagnostic"]
                            .as_str()
                            .unwrap()
                            .ends_with("page=2")
                    );
                }
            }
        }
        let kept: Value =
            sqlx::query_scalar("select response_body from request_logs where id = $1")
                .bind(id)
                .fetch_one(&bench.test.app.db)
                .await
                .unwrap();
        assert_eq!(kept, response);
    }
}

#[tokio::test]
async fn metrics_count_messages_and_recipients() {
    let bench = Bench::new(&[]).await;
    let email = bench
        .send(json!({"to": ["ada@gmail.com", "bo@gmail.com"], "tags": [{"name": "kind", "value": "receipt"}]}))
        .await;
    for (kind, to, data) in [
        (EventKind::Sent, "ada@gmail.com", json!({})),
        (EventKind::Sent, "bo@gmail.com", json!({})),
        (EventKind::Delivered, "ada@gmail.com", json!({})),
        (
            EventKind::Bounced,
            "bo@gmail.com",
            json!({"classification": "hard_bounce"}),
        ),
        (EventKind::Opened, "ada@gmail.com", json!({"machine": true})),
        (EventKind::Clicked, "ada@gmail.com", json!({})),
    ] {
        bench.happened(email, kind, to, data).await;
    }
    let report = bench.get("/v1/metrics").await;
    let totals = &report["totals"];
    for (name, count) in [
        ("messages", 1),
        ("sent", 1),
        ("delivered", 1),
        ("sent_recipients", 2),
        ("delivered_recipients", 1),
        ("bounced", 1),
        ("complained", 0),
        ("opened", 0),
        ("clicked", 1),
    ] {
        assert_eq!(totals[name], count, "{name}");
    }
    assert_eq!(report["rates"]["bounce"], 0.5);
    assert_eq!(report["alerts"], json!(["Bounce rate exceeds 4%."]));
    let today = Utc::now().format("%Y-%m-%dT00:00:00.000Z").to_string();
    assert_eq!(report["series"][0]["day"], today);
    let none = json!([]);
    for filter in [
        "tag_name=kind&tag_value=other",
        "channel=in_app",
        "workflow=welcome",
    ] {
        let report = bench.get(&format!("/v1/metrics?{filter}")).await;
        assert_eq!(report["series"], none, "{filter}");
        assert_eq!(report["rates"]["bounce"], Value::Null, "{filter}");
    }
    let tagged = bench
        .get("/v1/metrics?tag_name=kind&tag_value=receipt")
        .await;
    assert_eq!(tagged["totals"]["messages"], 1);
    for bad in [
        "channel=fax",
        "from=2026-01-02T00:00:00Z&to=2026-01-01T00:00:00Z",
        "from=2020-01-01T00:00:00Z",
        "domain_id=x",
    ] {
        let path = format!("/v1/metrics?{bad}");
        bench
            .test
            .call(&bench.api, "GET", &path, None)
            .await
            .expect(400);
    }
}

#[tokio::test]
async fn failed_emails_and_webhooks_restart_once() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    let email = bench.send(json!({})).await;
    bench
        .sql(
            "update message_recipients set status = 'failed', error = 'x';
             update messages set status = 'failed', delivery_finished_at = now(), error = 'x';",
        )
        .await;
    bench.webhook(&receiver.url, &["contact.*"]).await;
    receiver.answer(500);
    bench.emit("contact.created", json!({})).await;
    bench.exhaust().await;
    let page = bench.get("/v1/dead-letters?limit=10").await;
    assert_eq!((&page["page"], &page["limit"]), (&json!(1), &json!(10)));
    let rows = page["data"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows.iter().all(|row| row["redrivable"] == true));
    let hook = rows.iter().find(|row| row["kind"] == "webhook").unwrap();
    assert_eq!(hook["attempts"], 8);

    let restart = format!("/v1/dead-letters/email/{email}/redrive");
    unknown_to_another_tenant(&bench, &[("POST", restart.clone())], 404).await;
    refused_to_others(&bench, &[("POST", restart.clone())]).await;
    let answer = bench.ok("POST", &restart, json!({})).await;
    assert_eq!(
        answer,
        json!({"id": email, "kind": "email", "status": "pending"})
    );
    bench.fails("POST", &restart, json!({}), 409).await;
    let ready = "select count(*) from messages m join message_recipients r on r.message_id = m.id
        where m.status = 'queued' and r.status = 'queued' and m.redrives = 1 and m.delivery_finished_at is null";
    assert_eq!(bench.count(ready).await, 1);

    receiver.answer(200);
    let id = hook["id"].as_str().unwrap();
    bench
        .ok(
            "POST",
            &format!("/v1/dead-letters/webhook/{id}/redrive"),
            json!({}),
        )
        .await;
    bench.deliver().await;
    assert_eq!(bench.get("/v1/dead-letters").await["data"], json!([]));
    let audits = "select count(*) from audit_logs where action like 'dead_letter.%.redriven'";
    assert_eq!(bench.count(audits).await, 2);

    for (path, status) in [
        (format!("/v1/dead-letters/fax/{NOBODY}/redrive"), 400),
        ("/v1/dead-letters/email/x/redrive".into(), 400),
        (format!("/v1/dead-letters/email/{NOBODY}/redrive"), 404),
        (format!("/v1/dead-letters/webhook/{NOBODY}/redrive"), 409),
        (
            format!("/v1/dead-letters/publication/{NOBODY}/redrive"),
            409,
        ),
    ] {
        bench.fails("POST", &path, json!({}), status).await;
    }
}

#[tokio::test]
async fn an_email_is_not_restarted_when_it_may_have_been_accepted() {
    let bench = Bench::new(&[]).await;
    let email = bench.send(json!({})).await;
    bench
        .sql(
            "update message_recipients set status = 'failed';
             update messages set status = 'failed', delivery_finished_at = now(), content_purged_at = now();",
        )
        .await;
    let restart = format!("/v1/dead-letters/email/{email}/redrive");
    bench.fails("POST", &restart, json!({}), 409).await;
    bench
        .sql(
            "update messages set content_purged_at = null;
             insert into transport_attempts(org_id, environment_id, message_id, ordinal, status, provider, recipients)
                select org_id, environment_id, id, 1, 'ambiguous', 'test', '[\"ada@gmail.com\"]' from messages;",
        )
        .await;
    let listed = bench.get("/v1/dead-letters").await;
    assert_eq!(listed["data"][0]["redrivable"], false);
    bench.fails("POST", &restart, json!({}), 409).await;
}

async fn failed_execution(bench: &Bench, days: i32) -> Uuid {
    sqlx::query_scalar(
        "with run as (insert into workflow_runs(org_id, environment_id, workflow_id, transaction_id,
                parent_transaction_id, payload, status)
            values ($1, $2, 'welcome', gen_random_uuid()::text, gen_random_uuid()::text, '{}', 'accepted') returning id),
         failed as (insert into workflow_executions(org_id, environment_id, run_id, workflow_id, subscriber_id,
                status, error, attempts, step_index, finished_at)
            select $1, $2, id, 'welcome', 'ada', 'failed', 'boom', 5, 2, now() - make_interval(days => $3)
            from run returning id),
         step as (insert into workflow_execution_steps(org_id, environment_id, execution_id, step_id, ordinal, type, status)
            select $1, $2, id, 'send', 1, 'email', 'failed' from failed)
         select id from failed",
    )
    .bind(bench.test.org_id)
    .bind(bench.test.development)
    .bind(days)
    .fetch_one(&bench.test.app.db)
    .await
    .unwrap()
}

#[tokio::test]
async fn failed_workflow_runs_restart() {
    let bench = Bench::new(&[]).await;
    let recent = failed_execution(&bench, 1).await;
    let old = failed_execution(&bench, 40).await;
    let rows = bench.get("/v1/dead-letters").await["data"].clone();
    let state = |id: Uuid| {
        let rows = rows.as_array().unwrap();
        let row = rows.iter().find(|row| row["id"] == id.to_string()).unwrap();
        assert_eq!(
            (&row["kind"], &row["attempts"]),
            (&json!("workflow"), &json!(5))
        );
        row["redrivable"].clone()
    };
    assert_eq!((state(recent), state(old)), (json!(true), json!(false)));
    let path = |id: Uuid| format!("/v1/dead-letters/workflow/{id}/redrive");
    bench.ok("POST", &path(recent), json!({})).await;
    bench.fails("POST", &path(recent), json!({}), 409).await;
    bench.fails("POST", &path(old), json!({}), 409).await;
    let requeued = "select count(*) from workflow_executions
        where status = 'queued' and attempts = 0 and step_index = 1 and error is null";
    assert_eq!(bench.count(requeued).await, 1);
}

#[tokio::test]
async fn compatible_calls_are_logged_like_before() {
    let bench = Bench::new(&[]).await;
    let app = bench.test.app.clone();
    let routes: Router<flare_core::App> = Router::new()
        .route(
            "/v1/things/{id}",
            post(async || Json(json!({"id": "1", "token": "private"}))),
        )
        .route(
            "/v1/inbound/{id}",
            get(async || Json(json!({"html": "private"}))),
        );
    let api = bench
        .test
        .authenticated(routes)
        .layer(from_fn_with_state(app, flare_observe::log_requests));
    let parent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    let authorization = format!("Bearer {}", bench.test.key);
    let headers = [
        ("traceparent", parent),
        ("authorization", authorization.as_str()),
    ];
    let body = json!({"subject": "Hello", "password": "private"});
    let answer = bench
        .test
        .call_with(
            &api,
            "POST",
            "/v1/things/private?page=2",
            Some(body),
            &headers,
        )
        .await;
    assert_eq!(answer.headers["traceparent"], parent);
    bench
        .test
        .call(&api, "GET", "/v1/inbound/7", None)
        .await
        .expect(200);
    let headers = [("authorization", "Bearer fl_wrong")];
    let refused = bench
        .test
        .call_with(&api, "GET", "/v1/inbound/7", None, &headers)
        .await;
    assert_eq!(refused.status, 401);
    flare_observe::flush_request_logs(&bench.test.app).await;
    let rows: Vec<Value> = sqlx::query_scalar(
        "select row_to_json(l) from (select * from request_logs order by created_at) l",
    )
    .fetch_all(&bench.test.app.db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 3);
    assert!(!json!(rows).to_string().contains("private"));
    assert_eq!(rows[0]["path"], "/v1/things/:id");
    assert_eq!(rows[0]["trace_id"], "4bf92f3577b34da6a3ce929d0e0e4736");
    assert_eq!(
        rows[0]["request_body"],
        json!({"body": {"subject": "Hello", "password": "[REDACTED]"}, "query": {"page": "2"}})
    );
    assert_eq!(rows[1]["response_body"], "[INBOUND CONTENT REDACTED]");
    assert_eq!(rows[2]["status"], 401);
    assert_eq!(rows[2]["org_id"], Value::Null);
    assert_eq!(rows[2]["actor_id"], Value::Null);
}

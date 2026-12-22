use crate::support::{Bench, Receiver};
use serde_json::{Value, json};

const LETTERS: &str = "/v1/dead-letters";
const CAUSES: &str = "/v1/dead-letters/causes";
const REDRIVE: &str = "/v1/dead-letters/redrive";

async fn failed_emails(bench: &Bench) {
    for (subject, error) in [
        ("One", "550 mailbox ada@gmail.com is full (ref 1234)"),
        ("Two", "550 mailbox bob@gmail.com is full (ref 98)"),
        ("Three", "The provider closed the connection."),
    ] {
        let id = bench.send(json!({"subject": subject})).await;
        sqlx::query("update messages set status = 'failed', delivery_finished_at = now(), error = $2 where id = $1")
            .bind(id)
            .bind(error)
            .execute(&bench.test.app.db)
            .await
            .unwrap();
    }
    bench
        .sql("update message_recipients set status = 'failed'")
        .await;
}

fn count(body: &Value) -> usize {
    body["data"].as_array().unwrap().len()
}

#[tokio::test]
async fn failures_are_grouped_by_cause_and_restarted_together() {
    let bench = Bench::new(&[]).await;
    failed_emails(&bench).await;
    let causes = bench.get(CAUSES).await;
    assert_eq!(count(&causes), 2);
    let full = &causes["data"][0];
    assert_eq!(
        (&full["kind"], &full["count"], &full["redrivable"]),
        (&json!("email"), &json!(2), &json!(2))
    );
    assert!(full["error"].as_str().unwrap().contains("is full"));
    let cause = full["cause"].as_str().unwrap();
    let path = format!("{LETTERS}?kind=email&cause={cause}");
    let rows = bench.get(&path).await;
    assert_eq!(count(&rows), 2);
    assert_eq!(rows["data"][0]["cause"], cause);
    assert!(["One", "Two"].contains(&rows["data"][0]["name"].as_str().unwrap()));
    let id = rows["data"][0]["id"].as_str().unwrap();
    let one = bench.get(&format!("{LETTERS}?id={id}")).await;
    assert_eq!(count(&one), 1);
    assert_eq!(
        count(&bench.get(&format!("{LETTERS}?kind=webhook")).await),
        0
    );

    let (_, key) = bench
        .test
        .create_key(bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    let body = json!({"kind": "email", "cause": cause});
    let foreign = bench
        .test
        .call_with(&bench.api, "POST", REDRIVE, Some(body.clone()), &headers)
        .await
        .expect(200);
    assert_eq!(foreign, json!({"queued": 0, "skipped": 0}));

    let done = bench.ok("POST", REDRIVE, body.clone()).await;
    assert_eq!(done, json!({"queued": 2, "skipped": 0}));
    assert_eq!(count(&bench.get(LETTERS).await), 1);
    let again = bench.ok("POST", REDRIVE, body).await;
    assert_eq!(again, json!({"queued": 0, "skipped": 0}));
    let audits = "select count(*) from audit_logs where action = 'dead_letter.email.redriven'";
    assert_eq!(bench.count(audits).await, 2);
}

#[tokio::test]
async fn answer_codes_are_separate_causes() {
    let bench = Bench::new(&[]).await;
    for error in [
        "The endpoint answered with HTTP 500.",
        "The endpoint answered with HTTP 404.",
        "The endpoint answered with HTTP 404.",
        "Gave up after 12 seconds",
        "Gave up after 9 seconds",
    ] {
        let id = bench.send(json!({"subject": "Hello"})).await;
        sqlx::query("update messages set status = 'failed', delivery_finished_at = now(), error = $2 where id = $1")
            .bind(id)
            .bind(error)
            .execute(&bench.test.app.db)
            .await
            .unwrap();
    }
    let causes = bench.get(CAUSES).await;
    let mut counts: Vec<i64> = causes["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cause| cause["count"].as_i64().unwrap())
        .collect();
    counts.sort_unstable();
    assert_eq!(counts, [1, 2, 2]);
}

#[tokio::test]
async fn chosen_failures_restart_and_the_others_are_counted() {
    let receiver = Receiver::start().await;
    let bench = Bench::with(&[&receiver]).await;
    failed_emails(&bench).await;
    let (endpoint, _) = bench.webhook(&receiver.url, &["contact.*"]).await;
    receiver.answer(500);
    bench.emit("contact.created", json!({})).await;
    bench.exhaust().await;
    let hooks = bench.get(&format!("{LETTERS}?kind=webhook")).await;
    assert_eq!(hooks["data"][0]["name"], "contact.created");
    assert_eq!(hooks["data"][0]["parent_id"], json!(endpoint));
    let hook = json!({"kind": "webhook", "id": hooks["data"][0]["id"]});
    let unknown = json!({"kind": "email", "id": uuid::Uuid::new_v4()});
    let done = bench
        .ok("POST", REDRIVE, json!({"items": [hook, unknown]}))
        .await;
    assert_eq!(done, json!({"queued": 1, "skipped": 1}));
    for body in [
        json!({}),
        json!({"items": []}),
        json!({"kind": "email"}),
        json!({"kind": "fax", "cause": "x"}),
        json!({"kind": "email", "cause": "x", "items": [hook]}),
        json!({"items": vec![hook.clone(); 501]}),
    ] {
        bench.fails("POST", REDRIVE, body, 400).await;
    }
    bench
        .fails("GET", &format!("{LETTERS}?kind=fax"), Value::Null, 400)
        .await;
}

#[tokio::test]
async fn alerts_are_filtered_by_rule_and_kind() {
    let bench = Bench::new(&[]).await;
    let rule = bench
        .ok("POST", "/alerts/rules", json!({"metric": "queue_depth"}))
        .await;
    let rule = rule["id"].as_str().unwrap();
    for (kind, rule) in [("queue_depth", Some(rule)), ("domain_failed", None)] {
        sqlx::query(
            "insert into operation_alerts(org_id, environment_id, kind, message, resource_id, rule_id)
             values ($1, $2, $3, 'Look', gen_random_uuid(), $4::uuid)",
        )
        .bind(bench.test.org_id)
        .bind(bench.test.development)
        .bind(kind)
        .bind(rule)
        .execute(&bench.test.app.db)
        .await
        .unwrap();
    }
    assert_eq!(count(&bench.get("/alerts").await), 2);
    let ruled = bench.get(&format!("/alerts?rule_id={rule}")).await;
    assert_eq!(count(&ruled), 1);
    assert_eq!(ruled["data"][0]["kind"], "queue_depth");
    let kind = bench.get("/alerts?kind=domain_failed").await;
    assert_eq!(count(&kind), 1);
    assert_eq!(kind["data"][0]["rule_id"], Value::Null);
}

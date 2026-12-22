use crate::support::Terminal;
use serde_json::{Value, json};

const LATER: &str = "2100-01-01T00:00:00Z";

async fn workflow(terminal: &Terminal, id: &str, steps: Value) {
    let workflow = json!({"workflowId": id, "name": id, "steps": steps}).to_string();
    let create = ["request", "post", "/v1/workflows", "--file", "-"];
    let created = terminal.json_from(&create, &workflow).await;
    assert_eq!(created["identifier"], id);
}

fn note() -> Value {
    json!({"stepId": "inbox", "name": "Note", "type": "in_app", "controlValues": {"body": "Hello"}})
}

#[tokio::test]
async fn a_workflow_is_triggered_and_followed() {
    let terminal = Terminal::start().await;
    workflow(&terminal, "hello", json!([note()])).await;
    let trigger = [
        "workflows",
        "trigger",
        "hello",
        "--to",
        "ann",
        "--payload",
        "{\"plan\": \"pro\"}",
        "--idempotency-key",
        "first",
    ];
    let accepted = terminal.json(&trigger).await;
    let again = terminal.json(&trigger).await;
    assert_eq!(accepted["transactionId"], again["transactionId"]);
    let id = accepted["ids"][0].as_str().unwrap();

    let runs = ["workflows", "runs", "hello", "--status", "completed"];
    let runs = terminal
        .wait_for(&runs, |runs| runs["data"][0].is_object())
        .await;
    assert_eq!(runs["data"].as_array().unwrap().len(), 1);
    let run = runs["data"][0]["id"].as_str().unwrap();
    let shown = terminal.shown(&["workflows", "run", "hello", run]).await;
    assert!(shown.contains("subscriber   ann"), "{shown}");
    assert!(shown.contains("inbox  in_app  completed"), "{shown}");

    let inspected = terminal.json(&["workflows", "inspect", id]).await;
    assert_eq!(inspected["engine_observation"]["status"], "available");
    let shown = terminal.shown(&["workflows", "inspect", id]).await;
    assert!(shown.contains("engine   available"), "{shown}");
    let problem = terminal.refused(&["workflows", "inspect", "nope"]).await;
    assert!(problem.contains("invalid value"), "{problem}");
    let problem = terminal
        .refused(&["workflows", "retry", "hello", run])
        .await;
    assert!(problem.starts_with("error: "), "{problem}");
    let problem = terminal
        .refused(&["workflows", "trigger", "missing", "--to", "ann"])
        .await;
    assert!(problem.starts_with("error: "), "{problem}");
}

#[tokio::test]
async fn a_waiting_run_can_be_canceled() {
    let terminal = Terminal::start().await;
    let wait = json!({"stepId": "wait", "name": "Wait", "type": "delay", "controlValues": {"amount": 1, "unit": "days"}});
    workflow(&terminal, "slow", json!([wait, note()])).await;
    let request = json!({"name": "slow", "to": "ann"}).to_string();
    let trigger = ["workflows", "trigger", "--file", "-"];
    terminal.json_from(&trigger, &request).await;
    let runs = ["workflows", "runs", "slow"];
    let waiting = |runs: &Value| runs["data"][0]["next_step_at"].is_string();
    let runs = terminal.wait_for(&runs, waiting).await;
    let run = runs["data"][0]["id"].as_str().unwrap();
    let state = terminal.json(&["workflows", "cancel", "slow", run]).await;
    assert_eq!(state["status"], "cancelled");
    let canceled = terminal.json(&["workflows", "run", "slow", run]).await;
    assert_eq!(canceled["status"], "cancelled");
}

#[tokio::test]
async fn reconciling_is_bounded_and_says_when_it_is_incomplete() {
    let terminal = Terminal::start().await;
    workflow(&terminal, "hello", json!([note()])).await;
    for subscriber in ["ann", "bob", "cid"] {
        terminal
            .json(&["workflows", "trigger", "hello", "--to", subscriber])
            .await;
    }
    let reconcile = ["workflows", "reconcile", "--before", LATER];
    let accepted = |report: &Value| report["data"].as_array().unwrap().len() == 3;
    let report = terminal.wait_for(&reconcile, accepted).await;
    assert_eq!(report["complete"], true, "{report}");
    assert_eq!(report["stop_reason"], "complete");
    assert!(report["data"][0]["observation_age_ms"].as_i64().unwrap() >= 0);

    let first = [&reconcile[..], &["--max-runs", "2"]].concat();
    let report = terminal.json(&first).await;
    assert_eq!(report["stop_reason"], "limit");
    assert_eq!(
        (&report["complete"], &report["partial"]),
        (&json!(false), &json!(true))
    );
    let cursor = report["next_cursor"].as_str().unwrap();
    let rest = [&reconcile[..], &["--cursor", cursor]].concat();
    let report = terminal.json(&rest).await;
    assert_eq!(report["data"].as_array().unwrap().len(), 1);
    let shown = terminal.shown(&first).await;
    assert!(shown.contains("the limit was reached"), "{shown}");

    for bad in [
        ["--max-runs", "101"],
        ["--concurrency", "5"],
        ["--deadline-ms", "10"],
    ] {
        terminal.refused(&[&reconcile[..], &bad].concat()).await;
    }
    let problem = terminal
        .refused(&["workflows", "reconcile", "--before", "yesterday"])
        .await;
    assert!(problem.contains("time zone"), "{problem}");
}

#[tokio::test]
async fn development_is_published_only_by_a_key_that_may() {
    let mut terminal = Terminal::start().await;
    let nothing = terminal.shown(&["publication", "diff"]).await;
    assert!(nothing.starts_with("Nothing in development"), "{nothing}");
    workflow(&terminal, "hello", json!([note()])).await;
    let diff = terminal.shown(&["publication", "diff"]).await;
    assert!(diff.contains("workflow  hello  new"), "{diff}");
    let everything = ["publication", "publish", "--all"];
    let planned = terminal
        .shown(&[&everything[..], &["--dry-run"]].concat())
        .await;
    assert!(planned.contains("workflows: hello"), "{planned}");
    let problem = terminal.refused(&everything).await;
    assert!(problem.contains("publication credential"), "{problem}");
    let stale = "0".repeat(64);
    let problem = terminal
        .refused(&[&everything[..], &["--diff-token", &stale]].concat())
        .await;
    assert!(problem.contains("something changed"), "{problem}");
    terminal.refused(&["publication", "publish"]).await;

    terminal.sign_in_as_publisher().await;
    let accepted = terminal.json(&everything).await;
    let id = accepted["id"].as_str().unwrap();
    let status = ["publication", "status", id];
    let done = terminal
        .wait_for(&status, |status| status["status"] != "pending")
        .await;
    assert_eq!(done["status"], "completed", "{done}");
    let shown = terminal.shown(&status).await;
    assert!(shown.contains("workflow  hello"), "{shown}");
    assert_eq!(
        terminal.shown(&everything).await,
        "Production is up to date.\n"
    );
    terminal.refused(&["publication", "retry", id]).await;
}

#[tokio::test]
async fn failed_work_is_listed_and_tried_again() {
    let terminal = Terminal::start().await;
    let nothing = terminal.shown(&["dead-letters", "list"]).await;
    assert_eq!(nothing, "Nothing failed for good.\n");
    let id = terminal.send("ann@example.org", "Hello", &[]).await;
    terminal
        .json(&["test-inbox", "wait", "--to", "ann@example.org"])
        .await;
    terminal
        .database(
            "delete from transport_attempts;
             update message_recipients set status = 'failed', error = 'refused';
             update messages set status = 'failed', error = 'refused'",
        )
        .await;
    let shown = terminal.shown(&["dead-letters", "list"]).await;
    assert!(shown.contains(&id) && shown.contains("refused"), "{shown}");
    let answer = terminal
        .json(&["dead-letters", "redrive", "email", &id])
        .await;
    assert_eq!(answer["id"], id.as_str());
    terminal
        .refused(&["dead-letters", "redrive", "teapot", &id])
        .await;
}

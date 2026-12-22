use crate::support::{Fixture, find, in_app, statuses, step};
use serde_json::json;
use tokio_util::sync::CancellationToken;

const STOPPED_SERVER: &str = "update workflow_executions set claim_id = gen_random_uuid(), attempts = 1, lease_until = now() + interval '2 minutes'";
const LEASE_OVER: &str = "update workflow_executions set lease_until = now() - interval '1 second'";

#[tokio::test]
async fn a_step_left_by_a_stopped_server_runs_when_its_lease_ends() {
    let app = Fixture::new().await;
    app.sender().await;
    app.subscriber("ada").await;
    let mail = step("mail", "email", json!({"subject": "Hi", "body": "Hi"}));
    app.workflow("welcome", vec![mail, in_app("bell", "Hi")])
        .await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    app.sql(STOPPED_SERVER).await;
    app.settle().await;
    assert_eq!(statuses(&app.run("welcome").await), ["pending", "pending"]);
    app.sql(LEASE_OVER).await;
    app.settle().await;
    assert_eq!(app.run("welcome").await["status"], "completed");
    assert_eq!(app.emails().await.len(), 1);
    app.sql("update workflow_executions set status = 'queued', step_index = 0, next_step_at = now(), finished_at = null")
        .await;
    app.settle().await;
    assert_eq!(app.run("welcome").await["status"], "completed");
    assert_eq!(app.emails().await.len(), 1);
    assert_eq!(app.count("select count(*) from inbox_items").await, 1);
}

#[tokio::test]
async fn an_email_that_was_accepted_is_not_sent_again() {
    let app = Fixture::new().await;
    app.sender().await;
    let mail = step("mail", "email", json!({"subject": "Hi", "body": "Hi"}));
    app.once(vec![mail], json!({})).await;
    app.sql("delete from workflow_execution_steps").await;
    app.sql("update workflow_executions set status = 'queued', step_index = 0, next_step_at = now(), finished_at = null")
        .await;
    app.settle().await;
    assert_eq!(app.run("once").await["status"], "completed");
    assert_eq!(app.emails().await.len(), 1);
}

#[tokio::test]
async fn a_message_with_an_unknown_outcome_is_not_sent_again_by_itself() {
    let (app, server) = Fixture::with_server().await;
    let account = json!({"accountSid": "AC1", "token": "secret", "from": "+1"});
    app.integration("sms", "twilio", account).await;
    app.subscriber("ada").await;
    let sms = step("sms", "sms", json!({"body": "Hi"}));
    app.workflow("code", vec![sms, in_app("bell", "Hi")]).await;
    app.trigger("code", json!("ada"), json!({})).await;
    app.sql(STOPPED_SERVER).await;
    app.sql(
        "insert into workflow_execution_steps(org_id, environment_id, execution_id, step_id, ordinal, type, status)
         select org_id, environment_id, id, 'sms', 0, 'sms', 'running' from workflow_executions",
    )
    .await;
    app.sql(LEASE_OVER).await;
    app.settle().await;
    let run = app.run("code").await;
    assert_eq!(run["status"], "failed");
    assert_eq!(statuses(&run), ["failed", "completed"]);
    assert_eq!(find(&run, "sms")["error"]["code"], "outcome_unknown");
    assert!(server.calls().is_empty());
}

#[tokio::test]
async fn a_step_that_stops_the_server_each_time_is_given_up() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow(
        "welcome",
        vec![step(
            "wait",
            "delay",
            json!({"amount": 0, "unit": "seconds"}),
        )],
    )
    .await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    app.sql("update workflow_executions set attempts = 5").await;
    app.settle().await;
    let run = app.run("welcome").await;
    assert_eq!(run["status"], "failed");
    assert_eq!(run["status_reason"], "internal_error");
}

#[tokio::test]
async fn many_servers_share_the_work_without_repeating_it() {
    let app = Fixture::new().await;
    let to: Vec<String> = (0..60).map(|n| format!("user-{n}")).collect();
    app.workflow("welcome", vec![in_app("one", "1"), in_app("two", "2")])
        .await;
    app.trigger("welcome", json!(to), json!({})).await;
    let jobs = || flare_notify::jobs(&app.app);
    let (a, b, c) = (jobs(), jobs(), jobs());
    let done = tokio::join!(
        a[0].run_once(&app.app),
        b[0].run_once(&app.app),
        c[0].run_once(&app.app)
    );
    let total = done.0.unwrap() + done.1.unwrap() + done.2.unwrap();
    app.settle().await;
    assert_eq!(total, 60);
    assert_eq!(app.count("select count(*) from inbox_items").await, 120);
    let open = app.count("select count(*) from workflow_executions where status <> 'completed'");
    assert_eq!(open.await, 0);
}

#[tokio::test]
async fn the_running_server_picks_up_new_work_by_itself() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    let stop = CancellationToken::new();
    let server = tokio::spawn(flare_core::jobs::run(
        app.app.clone(),
        flare_notify::jobs(&app.app),
        stop.clone(),
    ));
    app.trigger("welcome", json!("ada"), json!({})).await;
    let done = async {
        while app.run("welcome").await["status"] != "completed" {
            tokio::task::yield_now().await;
        }
    };
    tokio::time::timeout(std::time::Duration::from_secs(20), done)
        .await
        .unwrap();
    stop.cancel();
    server.await.unwrap();
}

#[tokio::test]
async fn a_deleted_subscriber_gets_nothing() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("welcome", vec![in_app("hello", "Hi")]).await;
    app.trigger("welcome", json!("ada"), json!({})).await;
    app.sql("delete from subscribers").await;
    app.settle().await;
    let run = app.run("welcome").await;
    assert_eq!(
        find(&run, "hello")["output"]["reason"],
        "subscriber_deleted"
    );
}

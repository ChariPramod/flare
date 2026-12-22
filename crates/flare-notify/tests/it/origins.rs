use crate::support::{Fixture, in_app, step};
use serde_json::{Value, json};

async fn found(app: &Fixture, query: &str) -> usize {
    let list = app.get(&format!("/workflows/runs?{query}")).await;
    list["data"].as_array().unwrap().len()
}

async fn integration(app: &Fixture, channel: &str) -> Value {
    let list = app.get("/v1/integrations").await;
    let rows = list["data"].as_array().unwrap().clone();
    rows.into_iter()
        .find(|row| row["channel"] == channel)
        .unwrap()
}

#[tokio::test]
async fn a_run_keeps_the_topic_it_was_sent_to() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("news", vec![in_app("inbox", "Hi")]).await;
    app.post("/v1/topics", json!({"key": "releases", "name": "Releases"}))
        .await;
    app.post(
        "/v1/topics/releases/subscriptions",
        json!({"subscribers": ["ada"]}),
    )
    .await;
    let topic = json!({"type": "Topic", "topicKey": "releases"});
    app.trigger("news", json!([topic, topic]), json!({})).await;
    app.trigger("news", json!("ada"), json!({})).await;
    app.settle().await;
    assert_eq!(found(&app, "topic=releases").await, 1);
    assert_eq!(found(&app, "topic=other").await, 0);
    assert_eq!(found(&app, "workflow_id=news").await, 2);
    let run = app.get("/workflows/runs?topic=releases").await["data"][0].clone();
    let run = app
        .get(&format!(
            "/workflows/news/runs/{}",
            run["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(run["log_id"], Value::Null);
    let trigger = run["trigger_id"].as_str().unwrap();
    let path = format!("/v1/activity/{trigger}");
    let activity = app.get(&path).await;
    assert_eq!(activity["topics"], json!(["releases"]));
    assert_eq!(activity["log_id"], Value::Null);

    let log = uuid::Uuid::new_v4();
    sqlx::query(
        "insert into request_logs(id, org_id, environment_id, actor_id, method, path, status, latency_ms)
         values ($1, $2, $3, 'test', 'POST', '/v1/events/trigger', 201, 4)",
    )
    .bind(log)
    .bind(app.org_id)
    .bind(app.development)
    .execute(&app.app.db)
    .await
    .unwrap();
    sqlx::query("update workflow_runs set request_id = $1")
        .bind(log.to_string())
        .execute(&app.app.db)
        .await
        .unwrap();
    assert_eq!(app.get(&path).await["log_id"], json!(log));
}

#[tokio::test]
async fn an_integration_shows_its_last_result() {
    let (app, server) = Fixture::with_server().await;
    let credentials = json!({"accountSid": "AC1", "token": "secret", "from": "+15550009"});
    app.integration("sms", "twilio", credentials).await;
    let unused = integration(&app, "sms").await;
    assert_eq!(unused["last_used_at"], Value::Null);
    assert_eq!(unused["sent_30d"], 0);
    let identifier = unused["identifier"].as_str().unwrap();
    app.subscriber("ada").await;
    app.workflow("code", vec![step("sms", "sms", json!({"body": "Hi"}))])
        .await;
    server.answers(201, json!({"sid": "SM1"}));
    app.trigger("code", json!("ada"), json!({})).await;
    app.settle().await;
    let used = integration(&app, "sms").await;
    assert_eq!(
        (&used["sent_30d"], &used["failed_30d"]),
        (&json!(1), &json!(0))
    );
    assert_eq!(used["last_error"], Value::Null);
    assert_eq!(used["last_workflow_id"], "code");
    server.answers(400, json!({"message": "Invalid number"}));
    app.trigger("code", json!("ada"), json!({})).await;
    app.settle().await;
    let failed = integration(&app, "sms").await;
    assert_eq!(
        (&failed["sent_30d"], &failed["failed_30d"]),
        (&json!(1), &json!(1))
    );
    let error = failed["last_error"].as_str().unwrap();
    assert!(error.contains("status 400"), "{error}");
    assert_eq!(found(&app, &format!("integration={identifier}")).await, 2);
    let query = format!("integration={identifier}&status=failed");
    assert_eq!(found(&app, &query).await, 1);
    assert_eq!(found(&app, "integration=none").await, 0);
}

#[tokio::test]
async fn an_email_integration_is_noted_only_when_it_gave_the_sender() {
    let app = Fixture::new().await;
    app.integration("email", "smtp", json!({"from": "team@unverified.example"}))
        .await;
    app.subscriber("ada").await;
    let email = |controls: Value| step("email", "email", controls);
    let content = json!({"subject": "Hi", "body": "<p>Hi</p>"});
    app.workflow("mail", vec![email(content)]).await;
    app.trigger("mail", json!("ada"), json!({})).await;
    app.settle().await;
    let row = integration(&app, "email").await;
    assert_eq!(row["sent_30d"], 1, "{row}");
    assert_eq!(row["last_workflow_id"], "mail");
    let own = json!({"subject": "Hi", "body": "<p>Hi</p>", "from": "me@unverified.example"});
    app.workflow("own", vec![email(own)]).await;
    app.trigger("own", json!("ada"), json!({})).await;
    app.settle().await;
    assert_eq!(integration(&app, "email").await["sent_30d"], 1);
    app.sql("insert into environment_settings(org_id, environment_id, delivery_mode) select org_id, id, 'live' from environments")
        .await;
    app.trigger("mail", json!("ada"), json!({})).await;
    app.settle().await;
    let row = integration(&app, "email").await;
    assert_eq!(row["failed_30d"], 1, "{row}");
    assert!(row["last_error"].as_str().unwrap().contains("not verified"));
}

#[tokio::test]
async fn the_health_of_workflows_counts_recent_runs() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("fine", vec![in_app("inbox", "Hi")]).await;
    let sms = step("sms", "sms", json!({"body": "Hi"}));
    app.workflow("broken", vec![sms]).await;
    for name in ["fine", "fine", "broken"] {
        app.trigger(name, json!("ada"), json!({})).await;
    }
    app.settle().await;
    let health = app.get("/workflows/health").await;
    assert_eq!(health["days"], 7);
    let rows = health["data"].as_array().unwrap();
    let counts = |row: &Value| {
        ["runs", "completed", "failed", "running"].map(|name| row[name].as_i64().unwrap())
    };
    assert_eq!(rows[0]["workflow_id"], "broken");
    assert_eq!(counts(&rows[0]), [1, 0, 1, 0]);
    assert_eq!(counts(&rows[1]), [2, 2, 0, 0]);
    app.sql("update workflow_executions set created_at = now() - interval '10 days'")
        .await;
    assert_eq!(app.get("/workflows/health").await["data"], json!([]));
    let longer = app.get("/workflows/health?days=30").await;
    assert_eq!(longer["data"].as_array().unwrap().len(), 2);
    for days in [0, 91] {
        let path = format!("/workflows/health?days={days}");
        assert_eq!(app.request("GET", &path, Value::Null).await.status, 422);
    }
}

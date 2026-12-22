use crate::support::{Fixture, delay, text, workflow};
use serde_json::{Value, json};
use uuid::Uuid;

struct Call {
    method: &'static str,
    path: String,
    body: Value,
}

async fn calls(app: &Fixture) -> Vec<Call> {
    app.subscriber("ada").await;
    app.workflow("welcome", vec![delay("wait", 5)]).await;
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    let credentials = json!({"accountSid": "AC1", "token": "secret", "from": "+1"});
    let integration = app.integration("sms", "twilio", credentials.clone()).await;
    let integration = text(&integration, "id");
    let started = app.trigger("welcome", json!("ada"), json!({})).await;
    app.settle().await;
    let activity = started["ids"][0].as_str().unwrap();
    let run = app.runs("welcome").await;
    let run = text(&run[0], "id");
    let publication = Uuid::new_v4();
    let call = |method, path: &str, body| Call {
        method,
        path: path.to_owned(),
        body,
    };
    let trigger = json!({"name": "welcome", "to": "ada"});
    let twilio = json!({"identifier": "two", "name": "Two", "provider": "twilio", "channel": "sms", "credentials": credentials});
    let rename = json!({"name": "Renamed"});
    let row = json!({"subscribers": [{"subscriber_id": "ada"}]});
    vec![
        call("GET", "/subscribers/ada", Value::Null),
        call("PATCH", "/subscribers/ada", json!({"first_name": "Eve"})),
        call("DELETE", "/subscribers/ada", Value::Null),
        call("GET", "/subscribers/ada/runs", Value::Null),
        call("GET", "/subscribers/ada/topics", Value::Null),
        call("GET", "/topics/news/subscribers", Value::Null),
        call("POST", "/topics/news/subscribers/batch", row),
        call("PATCH", "/workflow-topics/news", rename.clone()),
        call("DELETE", "/workflow-topics/news", Value::Null),
        call("PATCH", &format!("/integrations/{integration}"), rename),
        call(
            "POST",
            &format!("/integrations/{integration}/test"),
            json!({"to": "+15550001"}),
        ),
        call("GET", "/v1/workflows/welcome", Value::Null),
        call("PUT", "/v1/workflows/welcome", workflow("welcome", vec![])),
        call("DELETE", "/v1/workflows/welcome", Value::Null),
        call("GET", &format!("/v1/activity/{activity}"), Value::Null),
        call(
            "GET",
            &format!("/v1/activity/{activity}/inspection"),
            Value::Null,
        ),
        call("GET", "/v1/subscribers/ada", Value::Null),
        call("GET", "/v1/subscribers/ada/preferences", Value::Null),
        call(
            "PUT",
            "/v1/subscribers/ada/preferences",
            json!({"channels": {}}),
        ),
        call("GET", "/v1/subscribers/ada/inbox-token", Value::Null),
        call(
            "PUT",
            &format!("/v1/integrations/{integration}"),
            json!({"active": false}),
        ),
        call(
            "DELETE",
            &format!("/v1/integrations/{integration}"),
            Value::Null,
        ),
        call(
            "GET",
            &format!("/v1/publications/{publication}"),
            Value::Null,
        ),
        call(
            "POST",
            &format!("/v1/publications/{publication}/retry"),
            Value::Null,
        ),
        call("GET", "/workflows/welcome/runs", Value::Null),
        call(
            "GET",
            &format!("/workflows/welcome/runs/{run}"),
            Value::Null,
        ),
        call(
            "POST",
            &format!("/workflows/welcome/runs/{run}/cancel"),
            Value::Null,
        ),
        call(
            "POST",
            &format!("/workflows/welcome/runs/{run}/retry"),
            Value::Null,
        ),
        call(
            "POST",
            "/workflows/welcome/simulate",
            json!({"subscriber_id": "ada"}),
        ),
        call("POST", "/v1/events/trigger", trigger.clone()),
        call(
            "POST",
            "/v1/topics/news/subscriptions",
            json!({"subscribers": ["ada"]}),
        ),
        call("POST", "/v1/events/trigger/bulk", json!([trigger])),
        call(
            "DELETE",
            &format!("/v1/events/trigger/{}", text(&started, "transactionId")),
            Value::Null,
        ),
        call(
            "DELETE",
            "/v1/topics/news/subscriptions",
            json!({"subscribers": ["ada"]}),
        ),
        call("POST", "/v1/workflows", workflow("other", vec![])),
        call("POST", "/v1/subscribers", json!({"subscriberId": "grace"})),
        call(
            "POST",
            "/subscribers/batch",
            json!({"subscribers": [{"subscriber_id": "grace"}]}),
        ),
        call(
            "POST",
            "/v1/topics",
            json!({"key": "other", "name": "Other"}),
        ),
        call("POST", "/v1/integrations", twilio),
        call("POST", "/v1/publish", json!({"workflows": ["welcome"]})),
        call("GET", "/subscribers", Value::Null),
        call("GET", "/workflow-topics", Value::Null),
        call("GET", "/v1/workflows", Value::Null),
        call("GET", "/v1/activity", Value::Null),
        call(
            "GET",
            "/v1/activity/reconciliation?before=2030-01-01T00:00:00Z",
            Value::Null,
        ),
        call("GET", "/v1/subscribers", Value::Null),
        call("GET", "/v1/topics", Value::Null),
        call("GET", "/v1/integrations", Value::Null),
        call("GET", "/v1/integrations/catalog", Value::Null),
        call("GET", "/v1/publish/diff", Value::Null),
        call("GET", "/v1/publications", Value::Null),
        call("GET", "/workflows/signing-secret", Value::Null),
    ]
}

const STATE: &str = "select jsonb_build_object(
    'workflows', (select jsonb_agg(to_jsonb(w) order by id) from workflows w),
    'runs', (select jsonb_agg(to_jsonb(r) order by id) from workflow_runs r),
    'executions', (select jsonb_agg(to_jsonb(e) order by id) from workflow_executions e),
    'subscribers', (select jsonb_agg(to_jsonb(s) order by id) from subscribers s),
    'topics', (select jsonb_agg(to_jsonb(t) order by id) from topics t),
    'members', (select jsonb_agg(to_jsonb(m)) from topic_subscriptions m),
    'integrations', (select jsonb_agg(to_jsonb(i) order by id) from integrations i),
    'usage', (select jsonb_agg(to_jsonb(u)) from sending_usage u),
    'publications', (select jsonb_agg(to_jsonb(p) order by id) from publication_operations p))";

#[tokio::test]
async fn weak_credentials_are_refused_and_change_nothing() {
    let app = Fixture::new().await;
    let calls = calls(&app).await;
    let before = app.values(STATE).await;
    let (_, sending) = app.create_key(app.tenant(), "sending_access", None).await;
    let reading = app.read_only_key().await;
    app.set_role("viewer").await;
    for Call { method, path, body } in calls {
        let nobody = app.as_key("fl_wrong", method, &path, body.clone()).await;
        assert_eq!(nobody.status, 401, "{method} {path}");
        let sender = app.as_key(&sending, method, &path, body.clone()).await;
        assert!(
            matches!(sender.status.as_u16(), 401 | 403),
            "{method} {path}: {}",
            sender.status
        );
        let viewer = app.as_owner(method, &path, body.clone()).await.status;
        let reader = app.as_key(&reading, method, &path, body).await.status;
        let secret = path == "/workflows/signing-secret";
        let expected = match method == "GET" && !secret {
            true if path.contains("/publications/") => 404,
            true => 200,
            false => 403,
        };
        assert_eq!(viewer, expected, "viewer: {method} {path}");
        assert_eq!(reader, expected, "read-only key: {method} {path}");
    }
    assert_eq!(app.values(STATE).await, before);
}

#[tokio::test]
async fn another_organization_sees_and_changes_nothing() {
    let app = Fixture::new().await;
    let foreign = app.foreign_key().await;
    outsiders_change_nothing(&app, &foreign).await;
}

#[tokio::test]
async fn another_environment_sees_and_changes_nothing() {
    let app = Fixture::new().await;
    let production = app.production_key().await;
    outsiders_change_nothing(&app, &production).await;
}

async fn outsiders_change_nothing(app: &Fixture, foreign: &str) {
    let calls = calls(app).await;
    let before = app.values(STATE).await;
    for Call { method, path, body } in calls.into_iter().take(31) {
        let answer = app.as_key(foreign, method, &path, body).await;
        let retry = path.ends_with("/retry") && path.starts_with("/v1/publications");
        let locked = answer.json["name"] == "production_read_only";
        let expected = if retry || locked { 403 } else { 404 };
        assert_eq!(answer.status, expected, "{method} {path}: {}", answer.json);
    }
    let started = &before[0]["runs"][0]["parent_transaction_id"];
    let cancel = format!("/v1/events/trigger/{}", started.as_str().unwrap());
    let canceled = app.as_key(foreign, "DELETE", &cancel, Value::Null).await;
    assert_eq!(canceled.expect(200)["canceled"], 0);
    for path in [
        "/subscribers",
        "/workflow-topics",
        "/v1/workflows",
        "/v1/activity",
        "/v1/subscribers",
        "/v1/topics",
        "/v1/integrations",
    ] {
        let list = app
            .as_key(foreign, "GET", path, Value::Null)
            .await
            .expect(200);
        assert_eq!(list["data"], json!([]), "{path}");
    }
    assert_eq!(app.values(STATE).await, before);
}

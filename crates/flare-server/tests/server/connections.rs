use axum::Router;
use flare_core::testing::TestApp;
use flare_server::router::router;
use serde_json::Value;
use tokio_util::sync::CancellationToken;

const WORLD: &str = include_str!("../../../flare-observe/tests/observe/connections/world.sql");
const OBJECTS: [(&str, &str); 19] = [
    ("email", "22"),
    ("contact", "ada@example.net"),
    ("domain", ""),
    ("api-key", "1"),
    ("webhook", "30"),
    ("template", "welcome"),
    ("broadcast", "11"),
    ("automation", "13"),
    ("workflow", "order-shipped"),
    ("subscriber", "user-1"),
    ("topic", "orders"),
    ("inbox", "36"),
    ("inbound", "35"),
    ("suppression", "ada@example.net"),
    ("segment", "5"),
    ("list", "4"),
    ("audience-topic", "7"),
    ("log", "20"),
    ("image", "9"),
];

fn list_of(item: &Value) -> Option<String> {
    let parent = item["parent_id"].as_str().unwrap_or_default();
    let mut query = String::new();
    for (name, value) in item["filter"].as_object().unwrap() {
        let name = match (item["kind"].as_str().unwrap(), name.as_str()) {
            ("workflow-run", "view") => continue,
            ("workflow-run", "workflow") => "workflow_id",
            ("workflow-run", "subscriber") => "subscriber_id",
            (_, name) => name,
        };
        query.push_str(&format!("{name}={}&", value.as_str().unwrap()));
    }
    query.push_str("limit=100");
    Some(match item["kind"].as_str().unwrap() {
        "email" => format!("/emails?{query}"),
        "contact" => format!("/v1/contacts?{query}"),
        "log" => format!("/v1/logs?{query}"),
        "inbound" => format!("/v1/inbound?{query}"),
        "subscriber" => format!("/subscribers?{query}"),
        "workflow-run" => format!("/workflows/runs?{query}"),
        "automation-run" => format!("/automations/{parent}/runs?{query}"),
        "inbox-thread" => format!("/inboxes/{parent}/threads?{query}"),
        "webhook-delivery" if parent.is_empty() => format!("/v1/webhook-deliveries?{query}"),
        "webhook-delivery" => format!("/v1/webhook-deliveries?endpoint_id={parent}&{query}"),
        _ => return None,
    })
}

async fn start() -> (TestApp, Router) {
    let test = TestApp::new().await;
    sqlx::raw_sql(WORLD).execute(&test.app.db).await.unwrap();
    let api = router(test.app.clone(), CancellationToken::new()).unwrap();
    (test, api)
}

#[tokio::test]
async fn a_counted_connection_opens_a_list_of_that_length() {
    let (test, api) = start().await;
    let mut followed = 0;
    for (kind, reference) in OBJECTS {
        let reference = match reference.parse::<u32>() {
            Ok(number) => format!("00000000-0000-4000-8000-{number:012}"),
            Err(_) if reference.is_empty() => test.domain_id.to_string(),
            Err(_) => reference.to_owned(),
        };
        let path = format!("/v1/connections/{kind}/{reference}");
        let found = test.call(&api, "GET", &path, None).await.expect(200);
        for item in found["data"].as_array().unwrap() {
            let Some(count) = item["count"].as_u64().filter(|count| *count > 0) else {
                continue;
            };
            if item["kind"] == "dmarc-report" {
                continue;
            }
            let list = list_of(item).unwrap_or_else(|| panic!("no list for {item}"));
            let listed = test.call(&api, "GET", &list, None).await.expect(200);
            let rows = listed["data"].as_array().unwrap().len() as u64;
            assert_eq!(rows, count, "{path} -> {list}");
            followed += 1;
        }
    }
    assert!(followed >= 20, "only {followed} lists were opened");
}

#[tokio::test]
async fn lists_answer_only_what_uses_an_object() {
    let (test, api) = start().await;
    let id = |number: u32| format!("00000000-0000-4000-8000-{number:012}");
    let nobody = id(999);
    for (list, name, known, expected) in [
        ("/broadcasts", "template_id", id(10), 2),
        ("/broadcasts", "list_id", id(4), 1),
        ("/broadcasts", "topic_id", id(7), 1),
        ("/broadcasts", "contact_id", id(2), 1),
        ("/automations", "template_id", id(10), 1),
        ("/automations", "list_id", id(4), 1),
        ("/automations", "topic_id", id(7), 1),
        ("/contacts", "broadcast_id", id(11), 1),
        ("/emails", "log_id", id(20), 1),
        ("/emails", "contact_id", id(3), 1),
        (
            "/emails/receiving",
            "domain_id",
            test.domain_id.to_string(),
            1,
        ),
        ("/v1/inbound", "inbox_id", id(36), 1),
        ("/v1/webhook-deliveries", "event_id", id(101), 1),
    ] {
        for (value, expected) in [(&known, expected), (&nobody, 0)] {
            let path = format!("{list}?{name}={value}");
            let found = test.call(&api, "GET", &path, None).await.expect(200);
            assert_eq!(found["data"].as_array().unwrap().len(), expected, "{path}");
        }
        let path = format!("{list}?{name}=nonsense");
        let refused = test.call(&api, "GET", &path, None).await;
        assert!(refused.status.is_client_error(), "{path}");
    }
}

#[tokio::test]
async fn emails_runs_and_requests_are_narrowed_by_what_happened() {
    let (test, api) = start().await;
    test.call(&api, "GET", "/v1/logs", None).await.expect(200);
    for (path, expected) in [
        ("/emails?status=opened,failed", 2),
        ("/emails?status=failed", 1),
        ("/emails?reached=opened", 0),
        ("/workflows/runs", 2),
        ("/workflows/runs?channel=email", 0),
        ("/workflows/runs?status=failed", 1),
        ("/workflows/runs?subscriber_id=nobody", 0),
        ("/v1/activity?subscriber=user-1&workflow=order-shipped", 2),
        ("/v1/activity?subscriber=nobody", 0),
        ("/v1/webhook-deliveries?type=email.received", 1),
        ("/v1/webhook-deliveries?type=email.*", 8),
        ("/v1/webhook-deliveries?type=contact.*", 0),
        ("/v1/webhook-deliveries?to=2001-01-01T00:00:00Z", 0),
        ("/v1/inbound?q=question", 1),
        ("/v1/inbound?q=nothing", 0),
        ("/v1/logs?source=dashboard&path=/templates/welcome", 1),
        ("/v1/logs?source=key&path=/webhooks/*", 1),
        ("/v1/logs?source=key&path=/webhooks/", 0),
    ] {
        let found = test.call(&api, "GET", path, None).await;
        assert_eq!(found.status, 200, "{path}");
        let found = found.expect(200);
        assert_eq!(found["data"].as_array().unwrap().len(), expected, "{path}");
    }
    let bulk = serde_json::json!({"filter": {"automation": "typo"}, "dry_run": true});
    let refused = test.call(&api, "POST", "/emails/cancel", Some(bulk)).await;
    assert_eq!(refused.status, 422);
    let bulk = serde_json::json!({"filter": {"template_id": "00000000-0000-4000-8000-000000000010"}, "dry_run": true});
    test.call(&api, "POST", "/emails/cancel", Some(bulk))
        .await
        .expect(200);
}

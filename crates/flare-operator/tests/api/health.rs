use crate::shared::Api;
use serde_json::{Value, json};
use uuid::Uuid;

const HEALTH: &str = "/v1/operator/health";

#[tokio::test]
async fn an_idle_platform_has_no_numbers() {
    let api = Api::new().await;
    let health = api.get(HEALTH).await.expect(200);
    assert_eq!(health["engine"], Value::Null);
    assert_eq!(
        health["mail"],
        json!({"waiting": 0, "oldest_seconds": 0.0, "held": 0, "scheduled": 0, "in_progress": 0,
            "failed_last_hour": 0})
    );
    assert_eq!(health["webhooks"]["pending"], 0);
    assert_eq!(health["received"]["waiting"], 0);
    assert_eq!(health["alerts"], json!({"open": 0, "latest": []}));
    let states: Vec<&Value> = health["transports"].as_array().unwrap().iter().collect();
    assert_eq!(states.len(), 3);
    assert!(states.iter().all(|one| one["state"] == "idle"));
}

#[tokio::test]
async fn the_platform_reports_queues_transports_and_alerts() {
    let api = Api::new().await;
    let own = api.test.tenant();
    let waiting = api.message(own, "queued", None).await;
    api.execute(&format!(
        "update messages set scheduled_at = now() - interval '2 minutes',
            next_attempt_at = now() - interval '2 minutes' where id = '{waiting}'"
    ))
    .await;
    api.message(own, "held", None).await;
    let failed = api.message(own, "failed", None).await;
    let (org, environment) = (own.org_id, own.environment_id);
    let alert = Uuid::new_v4();
    api.execute(&format!(
        "update messages set delivery_finished_at = now() where id = '{failed}';
         insert into transport_attempts(org_id, environment_id, message_id, provider, instance_id, ordinal, status, recipients, error)
            values ('{org}', '{environment}', '{failed}', 'smtp', 'relay', 1, 'permanent_failure', '[]', 'Refused');
         insert into mail_engine(id, engine, renewed_at) values (1, 'rust', now() - interval '1 minute');
         insert into operation_alerts(org_id, environment_id, kind, resource_id, message)
            values ('{org}', '{environment}', 'queue_depth', '{alert}', 'The queue is long')"
    ))
    .await;
    let route = api.route("marketing", "relay-news", "9.9.9.9").await;
    api.execute("update mail_routes set transport_instances = '[\"relay-news\", \"gone\"]'")
        .await;
    let health = api.get(HEALTH).await.expect(200);
    assert_eq!(health["engine"]["active"], false);
    assert_eq!(health["mail"]["waiting"], 1);
    assert_eq!(health["mail"]["held"], 1);
    assert_eq!(health["mail"]["failed_last_hour"], 1);
    assert!(health["mail"]["oldest_seconds"].as_f64().unwrap() > 110.0);
    assert_eq!(health["alerts"]["open"], 1);
    assert_eq!(health["alerts"]["latest"][0]["organization"], "Acme");
    let transport = |id: &str| {
        let all = health["transports"].as_array().unwrap();
        all.iter().find(|one| one["id"] == id).unwrap().clone()
    };
    assert_eq!(transport("gone")["state"], "missing");
    assert_eq!(
        transport("gone")["routes"],
        json!([format!("{} (revision 1)", route["name"].as_str().unwrap())])
    );
    assert_eq!(transport("relay")["state"], "failing");
    assert_eq!(transport("relay")["last_error"], "Refused");
    assert_eq!(transport("relay-news")["state"], "idle");
    assert_eq!(transport("ses-main")["kind"], "ses");
}

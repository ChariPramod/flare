use crate::shared::Api;
use serde_json::{Value, json};

const COMPARISON: &str = "/v1/environments/comparison";

fn row<'a>(body: &'a Value, kind: &str, name: &str) -> Option<&'a Value> {
    body["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["kind"] == kind && row["name"] == name)
}

#[tokio::test]
async fn environments_are_compared_by_name() {
    let api = Api::new().await;
    let (org, development, production) =
        (api.test.org_id, api.test.development, api.test.production);
    for (environment, key) in [
        (development, "news"),
        (production, "news"),
        (development, "beta"),
    ] {
        api.execute(&format!(
            "insert into topics(org_id, environment_id, key, name) values ('{org}', '{environment}', '{key}', '{key}')"
        ))
        .await;
    }
    api.execute(&format!(
        "insert into email_templates(org_id, environment_id, identifier, name, draft, current_version)
         values ('{org}', '{development}', 'welcome', 'Welcome', '{{}}', 0),
            ('{org}', '{development}', 'campaign-' || gen_random_uuid(), 'Hidden', '{{}}', 0)"
    ))
    .await;
    let body = api
        .call_as_session("GET", COMPARISON, None)
        .await
        .expect(200);
    assert_eq!(
        body["environments"],
        json!([
            {"id": development, "name": "Development", "production": false},
            {"id": production, "name": "Production", "production": true},
        ])
    );
    let both = &row(&body, "topic", "news").unwrap()["in"];
    assert_eq!(both.as_object().unwrap().len(), 2);
    assert_eq!(both[production.to_string()]["id"], "news");
    let one = &row(&body, "topic", "beta").unwrap()["in"];
    assert_eq!(one.as_object().unwrap().len(), 1);
    let domain = &row(&body, "domain", "example.com").unwrap()["in"][development.to_string()];
    assert_eq!(domain["id"], json!(api.test.domain_id));
    assert_eq!(domain["status"], "verified");
    let template = row(&body, "template", "welcome").unwrap();
    assert_eq!(template["in"][development.to_string()]["status"], "draft");
    assert!(row(&body, "template", "Hidden").is_none());
    assert_eq!(body["truncated"], json!([]));

    api.call("GET", COMPARISON, None).await.expect(403);
    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "GET", COMPARISON, None, &[])
        .await
        .expect(200);
}

#[tokio::test]
async fn a_comparison_stays_in_its_organization_and_stops_at_200_names() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    api.execute(&format!(
        "insert into topics(org_id, environment_id, key, name)
         select '{}', '{}', 'topic-' || lpad(n::text, 3, '0'), 'T' from generate_series(1, 201) n",
        api.test.org_id, api.test.development
    ))
    .await;
    api.execute(&format!(
        "insert into topics(org_id, environment_id, key, name)
         select org_id, environment_id, 'foreign', 'Foreign' from api_keys where org_id = '{}' limit 1",
        stranger.tenant.org_id
    ))
    .await;
    let body = api
        .call_as_session("GET", COMPARISON, None)
        .await
        .expect(200);
    let topics = body["data"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|row| row["kind"] == "topic");
    assert_eq!(topics.count(), 200);
    assert_eq!(body["truncated"], json!(["topic"]));
    assert!(row(&body, "topic", "foreign").is_none());
}

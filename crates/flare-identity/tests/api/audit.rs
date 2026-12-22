use crate::shared::Api;
use serde_json::{Value, json};

async fn filled() -> Api {
    let api = Api::new().await;
    for (minutes, actor, action, resource) in [
        (5, api.test.user_id, "member.invited", "a"),
        (4, api.test.key_id, "domain.created", "b"),
        (3, api.test.key_id, "domain.deleted", "=b"),
        (2, api.test.org_id, "operator.approved", "c"),
        (1, api.test.org_id, "retention.ran", "c"),
    ] {
        api.execute(&format!(
            "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id, created_at)
             values ('{}', '{}', '{actor}', '{action}', '{resource}', now() - interval '{minutes} minutes')",
            api.test.org_id, api.test.development
        ))
        .await;
    }
    api
}

fn actions(listing: &Value) -> Vec<&str> {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["action"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn entries_are_filtered_and_paged() {
    let api = filled().await;
    let get = async |query: &str| {
        api.call("GET", &format!("/audit-logs{query}"), None)
            .await
            .expect(200)
    };
    let all = get("").await;
    assert_eq!(
        actions(&all),
        [
            "retention.ran",
            "domain.deleted",
            "domain.created",
            "member.invited"
        ]
    );
    let actors: Vec<(&Value, &Value)> = all["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (&row["actor"]["type"], &row["actor"]["name"]))
        .collect();
    assert_eq!(actors[0], (&json!("system"), &Value::Null));
    assert_eq!(actors[1], (&json!("api_key"), &json!("test")));
    assert_eq!(actors[3], (&json!("person"), &json!("Owner")));
    assert_eq!(
        actions(&get("?action=domain.*").await),
        ["domain.deleted", "domain.created"]
    );
    assert_eq!(
        actions(&get("?action=member.invited").await),
        ["member.invited"]
    );
    assert!(actions(&get("?action=operator.*").await).is_empty());
    assert_eq!(
        actions(&get(&format!("?actor_id={}&resource_id=b", api.test.key_id)).await),
        ["domain.created"]
    );
    assert!(actions(&get("?from=2020-01-01&to=2020-02-01").await).is_empty());
    let first = get("?limit=3").await;
    assert_eq!(first["has_more"], true);
    let cursor = first["data"][2]["id"].as_str().unwrap();
    assert_eq!(
        actions(&get(&format!("?limit=3&after={cursor}")).await),
        ["member.invited"]
    );
    for invalid in ["?limit=0", "?from=never", "?from=2026-02-01&to=2026-01-01"] {
        api.call("GET", &format!("/audit-logs{invalid}"), None)
            .await
            .expect(422);
    }
}

#[tokio::test]
async fn the_export_is_safe_to_open_in_a_spreadsheet() {
    let api = filled().await;
    let file = api
        .call("GET", "/audit-logs/export?action=domain.*", None)
        .await;
    assert_eq!(
        file.headers["content-disposition"],
        "attachment; filename=\"audit-logs.csv\""
    );
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 3);
    assert!(lines[0].starts_with("id,created_at,action,actor_type"));
    assert!(lines[1].contains(",'=b,"));
}

#[tokio::test]
async fn both_routes_stay_inside_the_environment() {
    let api = filled().await;
    let old = api
        .call_as_session("GET", "/v1/audit-logs", None)
        .await
        .expect(200);
    assert_eq!(old.as_array().unwrap().len(), 4);
    assert_eq!(old[0]["org_id"], json!(api.test.org_id));
    let viewer = api.as_role("viewer").await;
    for path in ["/v1/audit-logs", "/audit-logs"] {
        api.call_in(&viewer, "GET", path, None, &[])
            .await
            .expect(200);
    }
    let stranger = api.stranger().await;
    let foreign = api
        .call_as(&stranger.key, "GET", "/audit-logs", None)
        .await
        .expect(200);
    assert!(actions(&foreign).is_empty());
    let (_, sending) = api
        .test
        .create_key(api.test.tenant(), "sending_access", None)
        .await;
    api.call_as(&sending, "GET", "/v1/audit-logs", None)
        .await
        .expect(403);
    api.call_as(&sending, "GET", "/audit-logs", None)
        .await
        .expect(401);
}

#[tokio::test]
async fn entries_name_the_people_and_the_items() {
    let api = Api::new().await;
    let invited = api
        .invite("ada@example.org", "viewer", &"a".repeat(40))
        .await;
    let stranger = api.stranger().await;
    for (minutes, action, resource, metadata) in [
        (6, "domain.created", api.test.domain_id, json!({})),
        (5, "api_key.revoked", api.test.key_id, json!({})),
        (4, "member.role_changed", api.test.user_id, json!({})),
        (3, "member.invited", invited, json!({})),
        (
            2,
            "template.deleted",
            uuid::Uuid::new_v4(),
            json!({"name": "Welcome"}),
        ),
        (1, "domain.deleted", stranger.domain_id, json!({})),
    ] {
        api.execute(&format!(
            "insert into audit_logs(org_id, environment_id, actor_id, action, resource_id, metadata, created_at)
             values ('{}', '{}', '{}', '{action}', '{resource}', '{metadata}', now() - interval '{minutes} minutes')",
            api.test.org_id, api.test.development, api.test.user_id
        ))
        .await;
    }
    let listed = api.call("GET", "/audit-logs", None).await.expect(200);
    let resources: Vec<(&str, &Value)> = listed["data"]
        .as_array()
        .unwrap()
        .iter()
        .rev()
        .map(|row| {
            (
                row["resource"]["type"].as_str().unwrap(),
                &row["resource"]["name"],
            )
        })
        .collect();
    assert_eq!(
        resources,
        [
            ("domain", &json!("example.com")),
            ("api_key", &json!("test")),
            ("member", &json!("Owner")),
            ("invitation", &json!("ada@example.org")),
            ("template", &json!("Welcome")),
            ("domain", &Value::Null),
        ]
    );
    let file = api.call("GET", "/audit-logs/export", None).await;
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    assert!(text.contains(",domain,") && text.contains(",example.com,"));
}

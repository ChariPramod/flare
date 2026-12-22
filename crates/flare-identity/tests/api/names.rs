use crate::shared::Api;
use serde_json::json;

const ORGANIZATION: &str = "/v1/organization";

#[tokio::test]
async fn owners_and_admins_rename_the_organization() {
    let api = Api::new().await;
    let name = Some(json!({"name": "  Acme Payments "}));
    for role in ["viewer", "developer"] {
        let session = api.as_role(role).await;
        api.call_in(&session, "PATCH", ORGANIZATION, name.clone(), &[])
            .await
            .expect(403);
    }
    api.call("PATCH", ORGANIZATION, name.clone())
        .await
        .expect(403);
    let admin = api.as_role("admin").await;
    let renamed = api
        .call_in(&admin, "PATCH", ORGANIZATION, name.clone(), &[])
        .await
        .expect(200);
    assert_eq!(
        renamed,
        json!({"id": api.test.org_id, "name": "Acme Payments"})
    );
    let same = json!({"name": "Acme Payments"});
    api.call_as_session("PATCH", ORGANIZATION, Some(same))
        .await
        .expect(200);
    let me = api.call_as_session("GET", "/me", None).await.expect(200);
    assert_eq!(me["organization"]["name"], "Acme Payments");
    let written = api.actions().await;
    let renames = written
        .iter()
        .filter(|action| *action == "organization.renamed");
    assert_eq!(renames.count(), 1);
    for body in [
        json!({}),
        json!({"name": " "}),
        json!({"name": "a\nb"}),
        json!({"name": "x".repeat(121)}),
        json!({"name": "Acme", "slug": "acme"}),
    ] {
        api.call_as_session("PATCH", ORGANIZATION, Some(body))
            .await
            .expect(400);
    }
}

#[tokio::test]
async fn an_environment_gets_another_name_but_production_keeps_its_own() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let path = |id: uuid::Uuid| format!("/v1/environments/{id}");
    let development = path(api.test.development);
    let name = |name: &str| Some(json!({"name": name}));

    let developer = api.as_role("developer").await;
    api.call_in(&developer, "PATCH", &development, name("Staging"), &[])
        .await
        .expect(403);
    let renamed = api
        .call_as_session("PATCH", &development, name("Staging"))
        .await
        .expect(200);
    assert_eq!(
        renamed,
        json!({"id": api.test.development, "name": "Staging", "production": false})
    );
    let refused = api
        .call_as_session("PATCH", &path(api.test.production), name("Live"))
        .await
        .expect(400);
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .starts_with("Production cannot be renamed.")
    );
    api.call_as_session("PATCH", &development, name("production"))
        .await
        .expect(409);
    for other in [stranger.tenant.environment_id, uuid::Uuid::new_v4()] {
        api.call_as_session("PATCH", &path(other), name("Mine"))
            .await
            .expect(404);
    }

    let listed = api
        .call_as_session("GET", "/v1/environments", None)
        .await
        .expect(200);
    assert_eq!(listed[0]["name"], "Staging");
    assert_eq!(listed[0]["production"], false);
    assert_eq!(listed[1]["name"], "Production");
    assert_eq!(listed[1]["production"], true);
    let me = api.call_as_session("GET", "/me", None).await.expect(200);
    assert_eq!(me["environment"]["name"], "Staging");
    let session = api
        .call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
    assert!(session.to_string().contains("Staging"));

    api.call_as_session("PATCH", &development, name("Development"))
        .await
        .expect(200);
    let stored: Option<String> = api
        .value(&format!(
            "select label from environments where id = '{}'",
            api.test.development
        ))
        .await;
    assert_eq!(stored, None);
    let written = api.actions().await;
    let renames = written
        .iter()
        .filter(|action| *action == "environment.renamed");
    assert_eq!(renames.count(), 2);
}

use crate::shared::Api;
use serde_json::json;

const ROUTE: &str = "/v1/environments";

#[tokio::test]
async fn both_environments_are_listed_by_name() {
    let api = Api::new().await;
    let expected = json!([
        {"id": api.test.development, "name": "Development"},
        {"id": api.test.production, "name": "Production"},
    ]);
    let listed = api.call_as_session("GET", ROUTE, None).await.expect(200);
    assert_eq!(listed, expected);
    assert_eq!(api.call("GET", ROUTE, None).await.expect(200), expected);
    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "GET", ROUTE, None, &[])
        .await
        .expect(200);
    let (_, sending) = api
        .test
        .create_key(api.test.tenant(), "sending_access", None)
        .await;
    api.call_as(&sending, "GET", ROUTE, None).await.expect(403);
}

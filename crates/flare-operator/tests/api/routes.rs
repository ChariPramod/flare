use crate::shared::{Api, REASON, new_route};
use serde_json::{Value, json};

const ROUTES: &str = "/v1/operator/mail-routes";

fn with(mut body: Value, change: Value) -> Value {
    let change = change.as_object().unwrap().clone();
    body.as_object_mut().unwrap().extend(change);
    body
}

fn base() -> Value {
    new_route("transactional", "relay", "8.8.8.8")
}

async fn refused(api: &Api, body: Value, status: u16, code: &str) {
    let answer = api.post(ROUTES, body).await;
    assert_eq!(answer.status, status, "{code}: {:?}", answer.json);
    assert_eq!(answer.json["code"], code);
}

#[tokio::test]
async fn a_route_is_registered_revised_and_disabled() {
    let api = Api::new().await;
    let first = api.post(ROUTES, base()).await.expect(201);
    assert_eq!(first["revision"], 1);
    assert_eq!(first["transport_instances"], json!(["relay"]));
    assert_eq!(first["instance_snapshot"][0]["pool_id"], "main");
    assert_eq!(first["created_by"], json!(api.staff));
    assert!(first["verified_at"].is_string());
    let revise =
        json!({"id": first["id"], "expected_revision": 1, "physical_ips": ["2606:4700:0::1111"]});
    let second = api.post(ROUTES, with(base(), revise)).await.expect(201);
    assert_eq!(second["revision"], 2);
    assert_eq!(second["physical_ips"], json!(["2606:4700::1111"]));
    let path = format!("{ROUTES}/{}/1/disable", first["id"].as_str().unwrap());
    let disabled = api.post(&path, json!({"reason": REASON})).await.expect(201);
    let again = api.post(&path, json!({"reason": REASON})).await.expect(201);
    assert_eq!(disabled["disabled_at"], again["disabled_at"]);
    let listed = api.get(ROUTES).await.expect(200);
    assert_eq!(listed.as_array().unwrap().len(), 2);
    let records: Value = api
        .value("select jsonb_agg(jsonb_build_array(action, route_revision, metadata->>'reason', session_id) order by created_at) from mail_route_audit")
        .await;
    let entry = |action: &str, revision: i32| json!([action, revision, REASON, api.session]);
    assert_eq!(
        records,
        json!([
            entry("operator.mail_route.created", 1),
            entry("operator.mail_route.created", 2),
            entry("operator.mail_route.disabled", 1),
            entry("operator.mail_route.disabled", 1),
        ])
    );
    for wrong in ["0", "-1", "x", "99999999999"] {
        let path = format!("{ROUTES}/{}/{wrong}/disable", first["id"].as_str().unwrap());
        assert_eq!(api.post(&path, json!({"reason": REASON})).await.status, 400);
    }
    let unknown = format!("{ROUTES}/{}/3/disable", first["id"].as_str().unwrap());
    let answer = api.post(&unknown, json!({"reason": REASON})).await;
    assert_eq!(
        (answer.status.as_u16(), &answer.json["code"]),
        (404, &json!("route_not_found"))
    );
}

#[tokio::test]
async fn a_route_needs_real_transports_and_evidence() {
    let api = Api::new().await;
    for (change, status, code) in [
        (json!({"critical": true}), 403, "route_invalid_purpose"),
        (
            json!({"transport_instances": ["relay", "relay"]}),
            403,
            "route_duplicate_transport",
        ),
        (
            json!({"transport_instances": ["gone"]}),
            403,
            "route_transport_unavailable",
        ),
        (
            json!({"physical_ips": ["10.0.0.1"]}),
            422,
            "route_invalid_ip",
        ),
        (json!({"physical_ips": []}), 403, "route_evidence_required"),
    ] {
        refused(&api, with(base(), change), status, code).await;
    }
    let mut unproven = base();
    unproven.as_object_mut().unwrap().remove("proof_reference");
    refused(&api, unproven.clone(), 403, "route_evidence_required").await;
    let draft = with(unproven, json!({"verified": false, "physical_ips": []}));
    let draft = api.post(ROUTES, draft).await.expect(201);
    assert_eq!(draft["verified_at"], Value::Null);
    for change in [
        json!({"transport_instances": []}),
        json!({"transport_instances": ["a b"]}),
        json!({"name": "  "}),
        json!({"proof_reference": "short"}),
        json!({"id": "x"}),
        json!({"id": null}),
        json!({"traffic_class": "other"}),
    ] {
        let answer = api.post(ROUTES, with(base(), change.clone())).await;
        assert_eq!(answer.status, 400, "{change}");
    }
}

#[tokio::test]
async fn pools_and_addresses_never_cross_a_boundary() {
    let api = Api::new().await;
    let first = api.post(ROUTES, base()).await.expect(201);
    let path = format!("{ROUTES}/{}/1/disable", first["id"].as_str().unwrap());
    api.post(&path, json!({"reason": REASON})).await.expect(201);
    let marketing = json!({"traffic_class": "marketing"});
    let trusted = json!({"trust_tier": "pareto"});
    let critical = json!({"trust_tier": "pareto", "critical": true});
    for purpose in [marketing, trusted, critical] {
        let pool = json!({"physical_ips": ["1.1.1.1"]});
        refused(
            &api,
            with(with(base(), purpose.clone()), pool),
            403,
            "route_pool_overlap",
        )
        .await;
        let address =
            json!({"transport_instances": ["relay-news"], "physical_ips": ["::ffff:8.8.8.8"]});
        refused(
            &api,
            with(with(base(), purpose), address),
            403,
            "route_pool_overlap",
        )
        .await;
    }
    let same = json!({"id": first["id"], "expected_revision": 1, "traffic_class": "marketing"});
    refused(&api, with(base(), same), 403, "route_purpose_immutable").await;
    let apart = new_route("marketing", "relay-news", "9.9.9.9");
    api.post(ROUTES, apart).await.expect(201);
}

#[tokio::test]
async fn two_operators_cannot_add_the_same_revision() {
    let api = Api::new().await;
    let route = api.post(ROUTES, base()).await.expect(201);
    let body = with(base(), json!({"id": route["id"], "expected_revision": 1}));
    let (first, second) = tokio::join!(api.post(ROUTES, body.clone()), api.post(ROUTES, body));
    let mut statuses = [first.status.as_u16(), second.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
}

#[tokio::test]
async fn unreadable_transports_close_the_registry() {
    let api = Api::with_env(&[("SES_ID", "")]).await;
    let answer = api.post(ROUTES, base()).await;
    assert_eq!(answer.status, 503, "{:?}", answer.json);
    assert!(!answer.json.to_string().contains("SES_ID"));
    let listed = api.get(ROUTES).await.expect(200);
    assert_eq!(listed, json!([]));
}

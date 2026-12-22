use crate::shared::{Api, REASON};
use serde_json::{Value, json};

fn policy(api: &Api) -> String {
    format!("/v1/operator/sending-policies/{}", api.org())
}

fn update(revision: i32, change: Value) -> Value {
    let mut body = json!({"reason": REASON, "expected_revision": revision});
    let change = change.as_object().unwrap().clone();
    body.as_object_mut().unwrap().extend(change);
    body
}

#[tokio::test]
async fn a_policy_change_keeps_the_rest_and_is_recorded() {
    let api = Api::new().await;
    let held = api.message(api.test.tenant(), "held", None).await;
    let queued = api.message(api.test.tenant(), "queued", None).await;
    let change =
        json!({"daily_limit": 500, "hard_bounce_rate": 0.1, "default_traffic_class": null});
    let changed = api
        .patch(&policy(&api), update(0, change))
        .await
        .expect(200);
    assert_eq!(changed["revision"], 1);
    assert_eq!(changed["daily_limit"], 500);
    assert_eq!(changed["hard_bounce_rate"], 0.1);
    assert_eq!(changed["default_traffic_class"], Value::Null);
    assert_eq!(changed["per_minute_limit"], 10000);
    assert_eq!(changed["marketing_enabled"], true);
    assert_eq!(changed["state"], "approved");
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.sending_policy.updated");
    assert_eq!(metadata["reason"], REASON);
    assert_eq!(metadata["before"]["daily_limit"], 1_000_000);
    assert_eq!(metadata["after"]["daily_limit"], 500);
    assert_eq!(metadata["session_id"], json!(api.session));
    let due: Value = api
        .value("select jsonb_agg(id) from messages where next_attempt_at <= now()")
        .await;
    assert_eq!(due, json!([held]), "{queued} keeps its time");
    let audit = api
        .get(&format!("{}/audit", policy(&api)))
        .await
        .expect(200);
    assert_eq!(audit[0]["actor_email"], "staff@example.com");
    assert_eq!(audit[0]["actor_id"], json!(api.staff));
    assert_eq!(audit.as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn limits_outside_the_range_are_refused() {
    let api = Api::new().await;
    for change in [
        json!({"daily_limit": 0}),
        json!({"daily_limit": 1_000_001}),
        json!({"daily_limit": null}),
        json!({"per_minute_limit": 10_001}),
        json!({"complaint_threshold": 101}),
        json!({"hard_bounce_rate": 1.1}),
        json!({"hard_bounce_rate": -0.1}),
        json!({"hard_bounce_min": 0}),
        json!({"state": "open"}),
        json!({"state": null}),
        json!({"trust_tier": "staff"}),
        json!({"route_bindings": {"other": null}}),
        json!({"expected_revision": -1}),
    ] {
        let answer = api.patch(&policy(&api), update(0, change.clone())).await;
        assert_eq!(answer.status, 400, "{change}");
    }
    assert_eq!(api.revision().await, 0);
}

#[tokio::test]
async fn an_operator_change_stays_inside_its_organization() {
    let api = Api::new().await;
    let other = api.stranger().await;
    let held = api.message(other, "held", None).await;
    let (foreign_key, _) = api.test.create_key(other, "full_access", None).await;
    api.execute("insert into suppressions(org_id, address, reason) select id, 'a@example.org', 'manual' from organizations")
        .await;
    api.patch(&policy(&api), update(0, json!({"state": "suspended"})))
        .await
        .expect(200);
    let key = format!(
        "/v1/operator/organizations/{}/credentials/{foreign_key}",
        api.org()
    );
    let body = update(1, json!({"traffic_class": null, "critical_sending": false}));
    assert_eq!(api.patch(&key, body).await.status, 404);
    let restore = format!("{}/restore-suppression", policy(&api));
    api.post(&restore, update(1, json!({"email": "A@Example.org"})))
        .await
        .expect(201);
    let untouched: Value = api
        .value(&format!(
            "select jsonb_build_array(
                (select revision from sending_policies where org_id = '{0}'),
                (select state from sending_policies where org_id = '{0}'),
                (select count(*) from suppressions where org_id = '{0}'),
                (select next_attempt_at > now() from messages where id = '{held}'),
                (select count(*) from audit_logs where org_id = '{0}'))",
            other.org_id
        ))
        .await;
    assert_eq!(untouched, json!([0, "pending_review", 1, true, 0]));
}

#[tokio::test]
async fn a_suspension_keeps_its_reason_until_it_ends() {
    let api = Api::new().await;
    let own = api.test.tenant();
    let bounced = api.sent(own, "1 hour").await;
    api.event(own, bounced, "bounced", "hard_bounce", "smtp")
        .await;
    let complained = api.sent(own, "1 hour").await;
    api.event(own, complained, "complained", "complaint", "smtp")
        .await;
    let stopped = api
        .patch(&policy(&api), update(0, json!({"state": "suspended"})))
        .await
        .expect(200);
    assert_eq!(stopped["suspension_reason"], REASON);
    let mut body = update(1, json!({"daily_limit": 10}));
    body["reason"] = "A lower limit while suspended".into();
    let lowered = api.patch(&policy(&api), body).await.expect(200);
    assert_eq!(lowered["suspension_reason"], REASON);
    assert_eq!(lowered["feedback"]["unreviewed_hard_bounces"], 1);
    assert_eq!(lowered["feedback"]["unreviewed_complaints"], 1);
    let resumed = api
        .patch(&policy(&api), update(2, json!({"state": "approved"})))
        .await
        .expect(200);
    assert_eq!(resumed["suspension_reason"], Value::Null);
    assert_eq!(resumed["feedback"]["hard_bounces"], 1);
    assert_eq!(resumed["feedback"]["unreviewed_hard_bounces"], 0);
    assert_eq!(resumed["feedback"]["unreviewed_complaints"], 0);
    let (_, metadata) = api.last_record().await;
    assert_eq!(metadata["reviewed_feedback"]["hard_bounces"], 1);
    assert_eq!(metadata["reviewed_feedback"]["complaints"], 1);
}

#[tokio::test]
async fn marketing_and_critical_sending_need_approval() {
    let api = Api::new().await;
    let refused = async |body: Value, name: &str| {
        let answer = api.patch(&policy(&api), body).await;
        assert_eq!(answer.status, 422);
        assert_eq!(answer.json["name"], name);
    };
    let marketing = json!({"marketing_enabled": false, "default_traffic_class": "marketing"});
    refused(update(0, marketing), "marketing_not_approved").await;
    let route = api.route("transactional", "relay", "8.8.8.8").await;
    let bind = |purpose: &str, revision: i32| {
        let mut bindings = json!({});
        bindings[purpose] = json!({"id": route["id"], "revision": revision});
        update(0, json!({"route_bindings": bindings}))
    };
    refused(bind("critical", 1), "critical_not_authorized").await;
    refused(bind("marketing", 1), "route_binding_invalid").await;
    refused(bind("transactional", 2), "route_binding_invalid").await;
    let bound = api
        .patch(&policy(&api), bind("transactional", 1))
        .await
        .expect(200);
    assert_eq!(bound["route_bindings"]["transactional"]["id"], route["id"]);
    let tier = update(1, json!({"trust_tier": "pareto"}));
    refused(tier, "route_binding_invalid").await;
    assert_eq!(api.revision().await, 1);
}

#[tokio::test]
async fn a_key_gets_its_purpose_from_staff_only() {
    let api = Api::new().await;
    let path = format!(
        "/v1/operator/organizations/{}/credentials/{}",
        api.org(),
        api.test.key_id
    );
    let body = |revision, class: Value, critical| {
        update(
            revision,
            json!({"traffic_class": class, "critical_sending": critical}),
        )
    };
    let answer = api
        .patch(&path, body(0, "transactional".into(), true))
        .await;
    assert_eq!(answer.json["name"], "critical_not_authorized");
    let changed = api
        .patch(&path, body(0, "marketing".into(), false))
        .await
        .expect(200);
    assert_eq!(changed["revision"], 1);
    let stored: String = api
        .value("select mail_traffic_class from api_keys where mail_traffic_class is not null")
        .await;
    assert_eq!(stored, "marketing");
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.credential.updated");
    assert_eq!(metadata["before"]["mail_traffic_class"], Value::Null);
    assert!(!metadata.to_string().contains("token_hash"));
    let missing = update(1, json!({"critical_sending": false}));
    assert_eq!(api.patch(&path, missing).await.status, 400);
    api.execute("update api_keys set revoked_at = now()").await;
    let revoked = api.patch(&path, body(1, Value::Null, false)).await;
    assert_eq!(revoked.status, 404);
}

#[tokio::test]
async fn a_suppression_is_restored_once() {
    let api = Api::new().await;
    api.execute("insert into suppressions(org_id, address, reason, protected) select id, 'a@example.org', 'complaint', true from organizations")
        .await;
    let path = format!("{}/restore-suppression", policy(&api));
    let body = |revision, email: &str| update(revision, json!({"email": email}));
    assert_eq!(api.post(&path, body(0, "b@example.org")).await.status, 404);
    assert_eq!(api.post(&path, body(0, "not an address")).await.status, 400);
    let restored = api.post(&path, body(0, "A@example.org")).await.expect(201);
    assert_eq!(
        restored,
        json!({"email": "a@example.org", "restored": true})
    );
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.suppression.restored");
    assert_eq!(metadata["previous"]["reason"], "complaint");
    assert_eq!(api.post(&path, body(1, "a@example.org")).await.status, 404);
    assert_eq!(api.records().await, 1);
}

#[tokio::test]
async fn two_operators_cannot_change_the_same_revision() {
    let api = Api::new().await;
    let path = policy(&api);
    let change = |limit: i32| api.patch(&path, update(0, json!({"daily_limit": limit})));
    let (first, second) = tokio::join!(change(10), change(20));
    let mut statuses = [first.status.as_u16(), second.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    assert_eq!(api.records().await, 1);
}

#[tokio::test]
async fn every_policy_is_listed_with_its_use() {
    let api = Api::new().await;
    let other = api.stranger().await;
    let sent = api.sent(other, "1 hour").await;
    api.event(other, sent, "bounced", "unknown", "smtp").await;
    let policies = api.get("/v1/operator/sending-policies").await.expect(200);
    let rows = policies.as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let globex = rows.iter().find(|row| row["name"] == "Globex").unwrap();
    assert_eq!(globex["usage"], json!({"reserved": 0, "sent_24h": 1}));
    assert_eq!(globex["feedback"]["unknown"], 1);
    let acme = rows.iter().find(|row| row["name"] == "Acme").unwrap();
    assert_eq!(acme["feedback"]["recipients_24h"], 0);
}

use crate::shared::{Api, NONE, REASON, evidence, seconds_ago};
use serde_json::{Value, json};

fn path(api: &Api) -> String {
    let (org, domain) = (api.org(), api.test.domain_id);
    format!("/v1/operator/organizations/{org}/domains/{domain}/evidence")
}

fn body(revision: i32, evidence: Value) -> Value {
    json!({"reason": REASON, "expected_revision": revision, "evidence": evidence})
}

fn of<'a>(listing: &'a Value, transport: &str) -> &'a Value {
    let all = listing["evidence"].as_array().unwrap();
    all.iter()
        .find(|one| one["transport_instance"] == transport)
        .unwrap()
}

async fn prove_dns(api: &Api) {
    api.execute(&format!(
        "update domains set checked_at = now(), records = '[{{\"purpose\": \"dkim\", \"status\": \"verified\"}}]',
            dmarc_evidence = jsonb_build_object('status', 'verified', 'record_domain', 'example.com',
                'checked_at', now(), 'policy', 'reject', 'adkim', 'r', 'aspf', 'r', 'inherited', false)
         where id = '{}'",
        api.test.domain_id
    ))
    .await;
}

#[tokio::test]
async fn evidence_makes_a_domain_ready_and_wakes_only_its_mail() {
    let api = Api::new().await;
    prove_dns(&api).await;
    let own = api.test.tenant();
    let second = api.test.create_domain(own, "second.example").await;
    let held = api.message(own, "held", Some(api.test.domain_id)).await;
    api.message(own, "held", Some(second)).await;
    let before = api.get(&path(&api)).await.expect(200);
    assert_eq!(before["domain"]["name"], "example.com");
    assert_eq!(before["domain"]["environment"], "Development");
    assert_eq!(
        of(&before, "relay")["readiness"]["blockers"],
        json!(["transport_evidence_missing"])
    );
    let after = api
        .post(&path(&api), body(0, evidence("relay", "example.com")))
        .await
        .expect(201);
    assert_eq!(after["policy_revision"], 1);
    let relay = of(&after, "relay");
    assert_eq!(relay["readiness"]["ready"], true, "{relay}");
    assert_eq!(relay["evidence"]["proof_reference"], "mailbox/1");
    assert!(relay["evidence"].get("ses").is_none());
    let due: Value = api
        .value("select jsonb_agg(id) from messages where next_attempt_at <= now()")
        .await;
    assert_eq!(due, json!([held]));
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.domain_readiness.updated");
    assert_eq!(metadata["before"], Value::Null);
    assert_eq!(metadata["after"]["transport_instance"], "relay");
    let revoke = format!("{}/relay/revoke", path(&api));
    let revoked = api
        .post(&revoke, json!({"reason": REASON, "expected_revision": 1}))
        .await
        .expect(201);
    let blockers = &of(&revoked, "relay")["readiness"]["blockers"];
    assert_eq!(blockers, &json!(["transport_evidence_revoked"]));
    assert_eq!(
        api.last_record().await.0,
        "operator.domain_readiness.revoked"
    );
}

#[tokio::test]
async fn evidence_is_checked_before_anything_is_stored() {
    let api = Api::new().await;
    for (field, value, status, code) in [
        ("ses", json!({}), 422, "provider_probe_required"),
        (
            "checked_at",
            json!(seconds_ago(24 * 3600 + 1)),
            422,
            "evidence_stale",
        ),
        ("checked_at", json!(seconds_ago(-60)), 422, "evidence_stale"),
        (
            "transport_instance",
            json!("gone"),
            422,
            "transport_unavailable",
        ),
        (
            "header_from_domain",
            json!("other.example"),
            422,
            "sender_evidence_mismatch",
        ),
        (
            "header_from_domain",
            json!("mail.example.com"),
            422,
            "sender_evidence_mismatch",
        ),
    ] {
        let mut wrong = evidence("relay", "example.com");
        wrong[field] = value;
        let answer = api.post(&path(&api), body(0, wrong)).await;
        assert_eq!(answer.status, status, "{code}");
        assert_eq!(answer.json["code"], code);
    }
    for (field, value) in [
        ("kind", json!("other")),
        ("provenance", json!("customer")),
        ("proof_reference", json!("a\r\nb")),
        ("proof_reference", json!("")),
        ("checked_at", json!("2026-01-31")),
        ("checked_at", json!("2026-01-31T09:30:00+01:00")),
        ("dkim_domain", json!("not a domain")),
        ("dkim_pass", json!("true")),
        ("extra", json!(1)),
    ] {
        let mut wrong = evidence("relay", "example.com");
        wrong[field] = value.clone();
        let answer = api.post(&path(&api), body(0, wrong)).await;
        assert_eq!(answer.status, 400, "{field} {value}");
    }
    let stored: i64 = api
        .value("select count(*) from domain_transport_readiness")
        .await;
    assert_eq!(
        (stored, api.records().await, api.revision().await),
        (0, 0, 0)
    );
}

#[tokio::test]
async fn a_domain_belongs_to_its_organization() {
    let api = Api::new().await;
    let other = api.stranger().await;
    let foreign: uuid::Uuid = api
        .value(&format!(
            "select id from domains where org_id = '{}'",
            other.org_id
        ))
        .await;
    for domain in [foreign.to_string(), NONE.to_owned()] {
        let path = path(&api).replace(&api.test.domain_id.to_string(), &domain);
        let answers = [
            api.get(&path).await,
            api.post(&path, body(0, evidence("relay", "globex.com")))
                .await,
            api.post(
                &format!("{path}/relay/revoke"),
                json!({"reason": REASON, "expected_revision": 0}),
            )
            .await,
        ];
        for answer in answers {
            assert_eq!(answer.status, 404);
            assert_eq!(answer.json["code"], "domain_not_found");
        }
    }
    let nothing = api
        .post(
            &format!("{}/relay/revoke", path(&api)),
            json!({"reason": REASON, "expected_revision": 0}),
        )
        .await;
    assert_eq!(nothing.json["code"], "evidence_not_found");
}

#[tokio::test]
async fn evidence_for_a_removed_transport_can_still_be_revoked() {
    let api = Api::new().await;
    prove_dns(&api).await;
    api.post(&path(&api), body(0, evidence("relay", "example.com")))
        .await
        .expect(201);
    api.execute("update domain_transport_readiness set transport_instance = 'gone', evidence = jsonb_set(evidence, '{transport_instance}', '\"gone\"')")
        .await;
    let listed = api.get(&path(&api)).await.expect(200);
    let gone = of(&listed, "gone");
    assert_eq!(gone["instance"], Value::Null);
    assert_eq!(gone["readiness"]["ready"], false);
    assert_eq!(
        gone["readiness"]["blockers"],
        json!(["transport_unsupported", "transport_unavailable"])
    );
    let revoked = api
        .post(
            &format!("{}/gone/revoke", path(&api)),
            json!({"reason": REASON, "expected_revision": 1}),
        )
        .await
        .expect(201);
    assert!(of(&revoked, "gone")["revoked_at"].is_string());
}

#[tokio::test]
async fn evidence_for_another_configuration_is_not_ready() {
    let api = Api::new().await;
    prove_dns(&api).await;
    api.post(&path(&api), body(0, evidence("relay", "example.com")))
        .await
        .expect(201);
    api.execute("update domain_transport_readiness set config_fingerprint = 'old'")
        .await;
    let listed = api.get(&path(&api)).await.expect(200);
    assert_eq!(
        of(&listed, "relay")["readiness"]["blockers"],
        json!(["transport_configuration_changed"])
    );
}

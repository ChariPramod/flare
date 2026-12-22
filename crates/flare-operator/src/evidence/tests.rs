use super::*;
use flare_core::testing::TestApp;
use sqlx::AssertSqlSafe;
use std::sync::atomic::{AtomicUsize, Ordering};

const TRANSPORTS: &str = r#"[{"id": "ses-main", "kind": "ses", "server_id": "aws", "pool_id": "ses",
    "credential_version": "v1", "region": "eu-west-1", "configuration_set": "flare",
    "access_key_id_env": "SES_ID", "secret_access_key_env": "SES_SECRET",
    "sns_topic_arn": "arn:aws:sns:eu-west-1:1:flare"}]"#;

struct Fake {
    answer: Result<Option<Value>, &'static str>,
    calls: AtomicUsize,
}

impl Fake {
    fn new(answer: Result<Option<Value>, &'static str>) -> Self {
        Self {
            answer,
            calls: AtomicUsize::new(0),
        }
    }
}

impl Provider for Fake {
    async fn identity(&self, _: &Instance, name: &str) -> anyhow::Result<Option<Value>> {
        assert_eq!(name, "example.com");
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.answer.clone().map_err(anyhow::Error::msg)
    }
}

struct Staffed {
    test: TestApp,
    operator: Operator,
}

impl Staffed {
    async fn new() -> Self {
        let actor_id = Uuid::new_v4();
        let allowed = actor_id.to_string();
        let test = TestApp::with_env(&[
            ("FLARE_OPERATOR_USER_IDS", &allowed),
            ("MAIL_TRANSPORTS", TRANSPORTS),
            ("SES_ID", "AKID"),
            ("SES_SECRET", "secret"),
        ])
        .await;
        sqlx::query(
            "insert into users(id, email, name, mfa_secret) values ($1, 'staff@example.com', 'Staff', 'x')",
        )
        .bind(actor_id)
        .execute(&test.app.db)
        .await
        .unwrap();
        let session_id = sqlx::query_scalar(
            "insert into sessions(user_id, expires_at, operator_mfa_at)
             values ($1, now() + interval '1 day', now()) returning id",
        )
        .bind(actor_id)
        .fetch_one(&test.app.db)
        .await
        .unwrap();
        let operator = Operator {
            actor_id,
            session_id,
            name: "Staff".into(),
            email: "staff@example.com".into(),
            verified_until: None,
        };
        Self { test, operator }
    }

    async fn save(&self, revision: i32, provider: &Fake) -> Result<()> {
        let input = serde_json::from_value(json!({
            "expected_revision": revision,
            "reason": "Checked with the customer",
            "evidence": {
                "kind": "received_headers", "provenance": "operator_attested_receiver_headers",
                "transport_instance": "ses-main", "proof_reference": "mailbox/1",
                "checked_at": Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string(),
                "header_from_domain": "example.com", "dkim_domain": "example.com", "dkim_pass": true,
                "mail_from_domain": "bounce.example.com", "spf_pass": true, "dmarc_pass": true,
            },
        }))
        .unwrap();
        let place = (self.test.org_id, self.test.domain_id);
        save(&self.test.app, &self.operator, place, input, provider)
            .await
            .map(|_| ())
    }

    async fn execute(&self, sql: &str) {
        sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
            .execute(&self.test.app.db)
            .await
            .unwrap();
    }

    async fn stored(&self) -> Vec<Option<Value>> {
        sqlx::query_scalar("select evidence->'ses' from domain_transport_readiness")
            .fetch_all(&self.test.app.db)
            .await
            .unwrap()
    }

    async fn records(&self) -> i64 {
        sqlx::query_scalar("select count(*) from audit_logs where action like 'operator.%'")
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }
}

fn identity(verified: bool) -> Value {
    json!({"identity_verified": verified, "mail_from_domain": "bounce.example.com",
        "status": "SUCCESS", "behavior_on_mx_failure": "REJECT_MESSAGE", "checked_at": Utc::now()})
}

#[tokio::test]
async fn an_ses_identity_is_stored_as_ses_reports_it() {
    let staffed = Staffed::new().await;
    let (good, bad) = (identity(true), identity(false));
    staffed
        .save(0, &Fake::new(Ok(Some(good.clone()))))
        .await
        .unwrap();
    assert_eq!(staffed.stored().await, [Some(good)]);
    staffed
        .save(1, &Fake::new(Ok(Some(bad.clone()))))
        .await
        .unwrap();
    assert_eq!(staffed.stored().await, [Some(bad)]);
    staffed.save(2, &Fake::new(Ok(None))).await.unwrap();
    assert_eq!(staffed.stored().await, [None]);
    assert_eq!(staffed.records().await, 3);
}

#[tokio::test]
async fn an_ses_failure_changes_nothing_and_hides_its_cause() {
    let staffed = Staffed::new().await;
    let error = staffed
        .save(0, &Fake::new(Err("AKID was refused")))
        .await
        .unwrap_err();
    assert_eq!(error.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code, Some("provider_probe_unavailable"));
    assert!(!error.message.contains("AKID"));
    assert!(staffed.stored().await.is_empty());
    assert_eq!(staffed.records().await, 0);
}

#[tokio::test]
async fn a_stale_revision_never_asks_ses() {
    let staffed = Staffed::new().await;
    let provider = Fake::new(Ok(None));
    let error = staffed.save(4, &provider).await.unwrap_err();
    assert_eq!(error.status, StatusCode::CONFLICT);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn ses_identities_are_checked_again_every_hour() {
    let staffed = Staffed::new().await;
    let app = &staffed.test.app;
    staffed
        .save(0, &Fake::new(Ok(Some(identity(true)))))
        .await
        .unwrap();
    let now = identity(false);
    let provider = Fake::new(Ok(Some(now.clone())));
    assert_eq!(refresh_with(app, &provider).await.unwrap(), 1);
    assert_eq!(staffed.stored().await, [Some(now)]);
    assert_eq!(refresh_with(app, &provider).await.unwrap(), 0);
    let minutes: f64 = sqlx::query_scalar(
        "select extract(epoch from provider_check_after - now())::float8 / 60 from domain_transport_readiness
         where provider_checked_at is not null",
    )
    .fetch_one(&app.db)
    .await
    .unwrap();
    assert!((59.0..=60.0).contains(&minutes));
    let due = "update domain_transport_readiness set provider_check_after = now()";
    staffed.execute(due).await;
    assert_eq!(
        refresh_with(app, &Fake::new(Err("offline"))).await.unwrap(),
        1
    );
    assert_eq!(staffed.stored().await, [None]);
}

#[tokio::test]
async fn a_check_skips_revoked_rows_and_other_configurations() {
    let staffed = Staffed::new().await;
    let app = &staffed.test.app;
    staffed
        .save(0, &Fake::new(Ok(Some(identity(true)))))
        .await
        .unwrap();
    let provider = Fake::new(Ok(Some(identity(true))));
    staffed
        .execute("update domain_transport_readiness set revoked_at = now()")
        .await;
    assert_eq!(refresh_with(app, &provider).await.unwrap(), 0);
    staffed
        .execute(
            "update domain_transport_readiness set revoked_at = null, config_fingerprint = 'old'",
        )
        .await;
    assert_eq!(refresh_with(app, &provider).await.unwrap(), 1);
    assert_eq!(provider.calls.load(Ordering::SeqCst), 0);
    assert_eq!(staffed.stored().await, [None]);
}

#[tokio::test]
async fn a_slow_check_never_replaces_newer_evidence() {
    let staffed = Staffed::new().await;
    let app = &staffed.test.app;
    let fresh = identity(true);
    staffed
        .save(0, &Fake::new(Ok(Some(fresh.clone()))))
        .await
        .unwrap();
    let due = Due {
        org_id: staffed.test.org_id,
        domain_id: staffed.test.domain_id,
        transport_instance: "ses-main".into(),
        config_fingerprint: String::new(),
        provider_check_after: Utc::now() + Duration::minutes(2),
        name: "example.com".into(),
    };
    store(app, &due, None).await.unwrap();
    assert_eq!(staffed.stored().await, [Some(fresh)]);
}

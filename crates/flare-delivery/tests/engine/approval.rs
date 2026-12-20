use crate::{
    live::{dispatch, relay},
    server::MailServer,
    support::{email, send, status},
};
use flare_core::testing::TestApp;
use flare_delivery::{
    Submission,
    approval::{Approval, approve},
    request::TrafficClass,
    submit,
};
use serde_json::{Value, json};

fn approval(class: TrafficClass, transports: &[&str]) -> Approval {
    Approval {
        organization: "acme".into(),
        traffic_class: class,
        transports: transports.iter().map(|id| id.to_string()).collect(),
        ips: vec!["8.8.8.8".parse().unwrap()],
        evidence: "Checked PTR and port 25".into(),
        daily_limit: Some(5_000),
        per_minute_limit: None,
    }
}

async fn unapproved(transports: &[Value]) -> TestApp {
    let definitions = json!(transports).to_string();
    let test = TestApp::with_env(&[
        ("MAIL_TRANSPORTS", definitions.as_str()),
        ("MAIL_DEFAULT_DELIVERY_MODE", "live"),
    ])
    .await;
    sqlx::query(
        "update sending_policies set state = 'pending_review', default_traffic_class = null",
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    test
}

async fn refusal(test: &TestApp, approval: &Approval) -> String {
    approve(&test.app, approval).await.unwrap_err().to_string()
}

#[tokio::test]
async fn one_approval_is_enough_to_send_live_mail() {
    let server = MailServer::start().await;
    let test = unapproved(&[relay("relay-main", server.port)]).await;
    let request = vec![email(&["ada@example.org"])];
    let refused = submit(&test.app, &test.principal(), request, Submission::default())
        .await
        .unwrap_err();
    assert_eq!(refused.name, "sending_not_approved");

    let approved = approve(&test.app, &approval(TrafficClass::Transactional, &[]))
        .await
        .unwrap();
    assert_eq!(approved.transports, ["relay-main"]);
    assert_eq!(approved.ips, ["8.8.8.8"]);
    assert_eq!(approved.daily_limit, 5_000);

    let id = send(&test, &["ada@example.org"]).await;
    dispatch(&test).await;
    assert_eq!(status(&test.app, id).await, "sent");

    let again = approve(&test.app, &approval(TrafficClass::Transactional, &[]))
        .await
        .unwrap();
    assert_eq!(again.route_id, approved.route_id);
    let recorded: i64 = sqlx::query_scalar(
        "select count(*) from audit_logs where action = 'operator.sending_policy.updated'",
    )
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert_eq!(recorded, 2);
}

#[tokio::test]
async fn marketing_needs_its_own_addresses_and_pool() {
    let marketing_pool = |id: &str| {
        let mut definition = relay(id, 25);
        definition["pool_id"] = json!("marketing");
        definition
    };
    let test = unapproved(&[relay("relay-main", 25), marketing_pool("relay-news")]).await;
    approve(
        &test.app,
        &approval(TrafficClass::Transactional, &["relay-main"]),
    )
    .await
    .unwrap();
    let mut news = approval(TrafficClass::Marketing, &["relay-news"]);
    assert!(refusal(&test, &news).await.contains("separate addresses"));
    news.ips = vec!["1.1.1.1".parse().unwrap()];
    approve(&test.app, &news).await.unwrap();
    let (bindings, default): (Value, String) =
        sqlx::query_as("select route_bindings, default_traffic_class from sending_policies")
            .fetch_one(&test.app.db)
            .await
            .unwrap();
    assert!(bindings["transactional"].is_object() && bindings["marketing"].is_object());
    assert_eq!(default, "transactional");
}

#[tokio::test]
async fn an_unsafe_approval_is_refused_with_the_reason() {
    let test = unapproved(&[relay("relay-main", 25)]).await;
    let base = || approval(TrafficClass::Transactional, &["relay-main"]);
    let cases = [
        (
            Approval {
                organization: "nobody".into(),
                ..base()
            },
            "no organization",
        ),
        (
            Approval {
                transports: vec!["other".into()],
                ..base()
            },
            "no transport named",
        ),
        (
            Approval {
                ips: Vec::new(),
                ..base()
            },
            "`--ip`",
        ),
        (
            Approval {
                ips: vec!["10.0.0.1".parse().unwrap()],
                ..base()
            },
            "not a public address",
        ),
        (
            Approval {
                evidence: "ok".into(),
                ..base()
            },
            "how you checked",
        ),
        (
            Approval {
                daily_limit: Some(0),
                ..base()
            },
            "daily limit",
        ),
    ];
    for (approval, expected) in cases {
        let message = refusal(&test, &approval).await;
        assert!(message.contains(expected), "{message}");
    }
    sqlx::query(
        "update sending_policies set state = 'suspended', suspension_reason = 'complaint_threshold'",
    )
    .execute(&test.app.db)
    .await
    .unwrap();
    let message = refusal(&test, &base()).await;
    assert!(message.contains("complaint_threshold"), "{message}");
}

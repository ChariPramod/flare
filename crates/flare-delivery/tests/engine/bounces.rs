use crate::{
    live::{directly, dispatch, publish_dns, through_relay},
    server::MailServer,
    support::{emitted_kinds, recipient, send, status, suppression},
};
use chrono::Utc;
use flare_core::testing::TestApp;
use flare_delivery::{
    events::{DeliveryEvent, EventKind, record},
    feedback::{from_complaint, from_return_path, parse_return_path},
};
use serde_json::json;
use uuid::Uuid;

fn dsn(message_id: &str, recipient: &str, action: &str, status: &str) -> Vec<u8> {
    format!(
        "From: MAILER-DAEMON@mx.example.org\r\nTo: team@example.com\r\nSubject: Undelivered Mail\r\n\
         MIME-Version: 1.0\r\nContent-Type: multipart/report; report-type=delivery-status; boundary=\"b\"\r\n\r\n\
         --b\r\nContent-Type: text/plain\r\n\r\nSorry.\r\n\
         --b\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; mx.example.org\r\n\r\n\
         Final-Recipient: rfc822; {recipient}\r\nAction: {action}\r\nStatus: {status}\r\n\
         Diagnostic-Code: smtp; 550 {status} User unknown\r\n\r\n\
         --b\r\nContent-Type: text/rfc822-headers\r\n\r\nMessage-ID: <{message_id}>\r\n\r\n--b--\r\n"
    )
    .into_bytes()
}

fn complaint(return_path: &str, message_id: &str, recipient: &str) -> Vec<u8> {
    format!(
        "From: fbl@example.org\r\nTo: abuse@example.com\r\nSubject: Complaint\r\nMIME-Version: 1.0\r\n\
         Content-Type: multipart/report; report-type=feedback-report; boundary=\"b\"\r\n\r\n\
         --b\r\nContent-Type: message/feedback-report\r\n\r\nFeedback-Type: abuse\r\nUser-Agent: x/1\r\n\
         Version: 1\r\nOriginal-Mail-From: <{return_path}>\r\nOriginal-Rcpt-To: {recipient}\r\n\r\n\
         --b\r\nContent-Type: message/rfc822\r\n\r\nMessage-ID: <{message_id}>\r\nSubject: Hi\r\n\r\nHi\r\n--b--\r\n"
    )
    .into_bytes()
}

fn path_of(server: &MailServer, recipient: &str) -> String {
    let received = server.received();
    let mail = received
        .iter()
        .find(|mail| mail.to.iter().any(|to| to == recipient));
    mail.unwrap().from.clone()
}

async fn policy(test: &TestApp) -> (String, Option<String>) {
    sqlx::query_as("select state, suspension_reason from sending_policies")
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

async fn is_protected(test: &TestApp, address: &str) -> bool {
    sqlx::query_scalar("select protected from suppressions where address = $1")
        .bind(address)
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

async fn confirm(test: &TestApp, id: Uuid, recipient: &str) -> bool {
    let event = DeliveryEvent {
        tenant: test.tenant(),
        message_id: id,
        recipient: Some(recipient.into()),
        kind: EventKind::Complained,
        source: "ses:main".into(),
        source_id: "feedback-1".into(),
        occurred_at: Utc::now(),
        data: json!({}),
    };
    record(&test.app, event).await.unwrap()
}

#[tokio::test]
async fn a_returned_email_bounces_its_recipient() {
    let (test, server) = through_relay().await;
    sqlx::query("update sending_policies set hard_bounce_min = 1, hard_bounce_rate = 0.01")
        .execute(&test.app.db)
        .await
        .unwrap();
    let id = send(&test, &["a@example.org", "b@example.org"]).await;
    dispatch(&test).await;
    let message_id = format!("{id}@example.com");
    let raw = dsn(&message_id, "b@example.org", "failed", "5.1.1");
    let address = path_of(&server, "b@example.org");
    let returned = async |raw: &[u8]| from_return_path(&test.app, &address, raw).await.unwrap();
    assert_eq!(returned(&raw).await, 1);
    assert_eq!(returned(&raw).await, 0);
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 0);
    let state = async |address: &str| recipient(&test.app, id, address).await["status"].clone();
    assert_eq!(state("a@example.org").await, "sent");
    assert_eq!(state("b@example.org").await, "bounced");
    let reason = suppression(&test.app, test.tenant(), "b@example.org").await;
    assert_eq!(reason.as_deref(), Some("hard_bounce"));
    assert!(!is_protected(&test, "b@example.org").await);
    assert_eq!(policy(&test).await.0, "approved");
}

#[tokio::test]
async fn a_recipient_cannot_report_for_another_one() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org", "b@example.org"]).await;
    dispatch(&test).await;
    let message_id = format!("{id}@example.com");
    let own = path_of(&server, "a@example.org");
    let state = async |address: &str| recipient(&test.app, id, address).await["status"].clone();
    let raw = complaint(&own, &message_id, "b@example.org");
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 1);
    let raw = dsn(&message_id, "b@example.org", "failed", "5.1.1");
    from_return_path(&test.app, &own, &raw).await.unwrap();
    assert_eq!(state("a@example.org").await, "complained");
    assert_eq!(state("b@example.org").await, "sent");
    let blocked = suppression(&test.app, test.tenant(), "b@example.org").await;
    assert_eq!(blocked, None);
    assert_eq!(policy(&test).await, ("approved".into(), None));
}

#[tokio::test]
async fn a_shared_return_path_proves_no_recipient() {
    let (test, server) = directly().await;
    publish_dns(&test);
    let id = send(&test, &["a@example.org", "b@example.org"]).await;
    dispatch(&test).await;
    let shared = path_of(&server, "a@example.org");
    assert_eq!(shared, path_of(&server, "b@example.org"));
    assert_eq!(parse_return_path(&test.app, &shared), Some(id));
    let message_id = format!("{id}@example.com");
    let raw = complaint(&shared, &message_id, "b@example.org");
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 0);
    let raw = dsn(&message_id, "b@example.org", "failed", "5.1.1");
    let recorded = from_return_path(&test.app, &shared, &raw).await.unwrap();
    assert_eq!(recorded, 0);
    assert_eq!(status(&test.app, id).await, "delivered");
}

#[tokio::test]
async fn only_verified_complaints_suspend_the_organization() {
    let (test, server) = through_relay().await;
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let message_id = format!("{id}@example.com");
    let signed = path_of(&server, "a@example.org");
    for forged in ["team@example.com", &signed.replace('.', ".0")] {
        let raw = complaint(forged, &message_id, "a@example.org");
        assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 0);
    }
    assert_eq!(status(&test.app, id).await, "sent");
    let raw = complaint(&signed, &message_id, "a@example.org");
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 1);
    assert_eq!(status(&test.app, id).await, "complained");
    let reason = suppression(&test.app, test.tenant(), "a@example.org").await;
    assert_eq!(reason.as_deref(), Some("complaint"));
    assert!(!is_protected(&test, "a@example.org").await);
    assert_eq!(policy(&test).await, ("approved".into(), None));

    assert!(confirm(&test, id, "a@example.org").await);
    assert!(is_protected(&test, "a@example.org").await);
    let suspended = ("suspended".into(), Some("complaint_threshold".into()));
    assert_eq!(policy(&test).await, suspended);
}

#[tokio::test]
async fn return_paths_are_verified() {
    let (test, server) = directly().await;
    publish_dns(&test);
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let address = server.received()[0].from.clone();
    let raw = dsn(
        "unrelated@mx.example.org",
        "forwarded@example.net",
        "failed",
        "5.1.1",
    );
    let forged = address.replace(&address[50..54], "0000");
    assert_eq!(parse_return_path(&test.app, &forged), None);
    assert_eq!(from_return_path(&test.app, &forged, &raw).await.unwrap(), 0);
    assert_eq!(
        from_return_path(&test.app, &address.to_uppercase(), &raw)
            .await
            .unwrap(),
        1
    );
    assert_eq!(status(&test.app, id).await, "bounced");
    let kinds = emitted_kinds(&test.app, id).await;
    assert_eq!(
        kinds,
        [
            "email.queued",
            "email.sent",
            "email.delivered",
            "email.bounced"
        ]
    );
    assert!(address.split('@').next().unwrap().len() <= 64);
}

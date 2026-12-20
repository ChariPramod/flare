use crate::{
    live::{directly, dispatch, publish_dns, through_relay},
    support::{emitted_kinds, recipient, send, status, suppression},
};
use flare_delivery::feedback::{from_complaint, from_return_path, parse_return_path, return_path};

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

#[tokio::test]
async fn a_returned_email_bounces_its_recipient() {
    let (test, _server) = through_relay().await;
    let id = send(&test, &["a@example.org", "b@example.org"]).await;
    dispatch(&test).await;
    let message_id = format!("{id}@example.com");
    let raw = dsn(&message_id, "b@example.org", "failed", "5.1.1");
    let address = return_path(&test.app, id, "send.example.com");
    let returned = async |raw: &[u8]| from_return_path(&test.app, &address, raw).await.unwrap();
    assert_eq!(returned(&raw).await, 1);
    assert_eq!(returned(&raw).await, 0);
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 0);
    assert_eq!(
        recipient(&test.app, id, "a@example.org").await["status"],
        "sent"
    );
    assert_eq!(
        recipient(&test.app, id, "b@example.org").await["status"],
        "bounced"
    );
    let reason = suppression(&test.app, test.tenant(), "b@example.org").await;
    assert_eq!(reason.as_deref(), Some("hard_bounce"));

    let stranger = dsn(&message_id, "stranger@example.org", "failed", "5.1.1");
    assert_eq!(returned(&stranger).await, 0);
}

#[tokio::test]
async fn complaints_suspend_the_organization() {
    let (test, _server) = through_relay().await;
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let message_id = format!("{id}@example.com");
    let signed = return_path(&test.app, id, "send.example.com");
    for forged in ["team@example.com", &signed.replace('.', ".0")] {
        let raw = complaint(forged, &message_id, "a@example.org");
        assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 0);
    }
    assert_eq!(status(&test.app, id).await, "sent");
    let raw = complaint(&signed, &message_id, "a@example.org");
    assert_eq!(from_complaint(&test.app, &raw).await.unwrap(), 1);
    assert_eq!(status(&test.app, id).await, "complained");
    let policy: (String, Option<String>) =
        sqlx::query_as("select state, suspension_reason from sending_policies")
            .fetch_one(&test.app.db)
            .await
            .unwrap();
    assert_eq!(
        policy,
        ("suspended".into(), Some("complaint_threshold".into()))
    );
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
    let longest = return_path(&test.app, id, "example.com");
    assert!(longest.split('@').next().unwrap().len() <= 64);
}

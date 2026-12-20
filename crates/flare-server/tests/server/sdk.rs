use crate::support::Running;
use flare_sdk::{
    Attachment, Batch, BroadcastDraft, ContactUpdate, DomainUpdate, Email, Filter, List,
    MetricsQuery, NewContact, NewDomain, NewWebhook, Operator, SegmentDraft, TemplateDraft,
    VariableKind, WaitFor, WebhookUpdate,
};
use serde_json::{Map, json};
use std::time::Duration;
use tokio::time::timeout;

#[tokio::test]
async fn emails_are_sent_in_batches_scheduled_and_described() {
    let server = Running::start(&[]).await;
    let flare = server.flare();
    let email = |to: &str| {
        Email::new("team@example.com", to)
            .subject("Hi")
            .text("Hello")
    };
    let report = Attachment::new("report.txt", "numbers").content_type("text/plain");
    let sent = flare
        .emails()
        .send(
            email("ann@example.org")
                .attachment(report)
                .idempotency_key("a"),
        )
        .await
        .unwrap();
    let files = flare
        .emails()
        .attachments(&sent.id, List::new())
        .await
        .unwrap();
    assert_eq!(files.data[0].filename.as_deref(), Some("report.txt"));
    assert_eq!(files.data[0].size, 7);

    let batch = Batch::new([email("ann@example.org"), email("not an address")]).permissive();
    let result = flare.emails().send_batch(batch).await.unwrap();
    assert_eq!((result.data.len(), result.errors[0].index), (1, 1));

    let later = email("ann@example.org").scheduled_at("in 1 hour");
    let later = flare.emails().send(later).await.unwrap();
    flare
        .emails()
        .reschedule(&later.id, "in 2 hours")
        .await
        .unwrap();
    flare.emails().cancel(&later.id).await.unwrap();
    let details = flare.emails().get(&later.id).await.unwrap();
    assert_eq!(details.last_event.as_deref(), Some("canceled"));
    let timeline = flare.emails().timeline(&later.id).await.unwrap();
    assert!(timeline.iter().any(|entry| entry.kind == "email.canceled"));
    server.stop().await;
}

#[tokio::test]
async fn domains_and_webhooks_are_managed() {
    let server = Running::start(&[]).await;
    let flare = server.flare();
    let domain = flare
        .domains()
        .create(NewDomain::new("mail.example.net"))
        .await
        .unwrap();
    assert!(!domain.records.is_empty());
    assert_eq!(domain.dmarc.unwrap().record, "DMARC");
    let update = DomainUpdate::new().click_tracking(true);
    let updated = flare.domains().update(&domain.id, update).await.unwrap();
    assert_eq!(updated.click_tracking, Some(true));
    assert!(flare.domains().delete(&domain.id).await.unwrap().deleted);

    let hook = NewWebhook::new("https://hooks.example.com/flare", ["email.sent"]);
    let hook = flare.webhooks().create(hook).await.unwrap();
    let update = WebhookUpdate::new().enabled(false);
    flare.webhooks().update(&hook.id, update).await.unwrap();
    let known = flare.webhooks().get(&hook.id).await.unwrap();
    assert_eq!(known.status.as_deref(), Some("disabled"));
    let listed = flare.webhooks().list(List::new()).await.unwrap();
    assert_eq!(listed.data[0].id, hook.id);
    assert!(flare.webhooks().delete(&hook.id).await.unwrap().deleted);
    server.stop().await;
}

#[tokio::test]
async fn a_broadcast_reaches_its_segment() {
    let server = Running::start(&[]).await;
    let flare = server.flare();
    let french = Filter::all().rule("last_name", Operator::Eq, "Durand");
    let segment = flare
        .segments()
        .create(SegmentDraft::new().name("Durands").filter(french))
        .await
        .unwrap();
    for (email, last_name) in [("ann@example.org", "Durand"), ("bob@example.org", "Smith")] {
        let contact = NewContact::new(email)
            .first_name("Ann")
            .last_name(last_name);
        flare.contacts().create(contact).await.unwrap();
    }
    let list = flare
        .segments()
        .create(SegmentDraft::new().name("By hand"))
        .await
        .unwrap();
    let contacts = flare.contacts();
    contacts
        .add_to_segment("bob@example.org", &list.id)
        .await
        .unwrap();
    let joined = contacts
        .segments("bob@example.org", List::new())
        .await
        .unwrap();
    assert!(joined.data.iter().any(|segment| segment.id == list.id));
    contacts
        .update("bob@example.org", ContactUpdate::new().unsubscribed(true))
        .await
        .unwrap();
    assert!(contacts.get("bob@example.org").await.unwrap().unsubscribed);
    let members = flare
        .segments()
        .contacts(&segment.id, List::new())
        .await
        .unwrap();
    assert_eq!(members.data.len(), 1);

    let draft = BroadcastDraft::new()
        .name("Launch")
        .segment(&segment.id)
        .from("Acme <team@example.com>")
        .subject("We launched")
        .html("<p>Hello {{{FIRST_NAME|there}}}</p><a href=\"{{{RESEND_UNSUBSCRIBE_URL}}}\">Unsubscribe</a>");
    let broadcast = flare.broadcasts().create(draft).await.unwrap();
    flare.broadcasts().send(&broadcast.id).await.unwrap();
    let received = flare
        .test_inbox()
        .wait(WaitFor::any().to("ann@example.org"))
        .await
        .unwrap();
    assert!(received.email.html.unwrap().contains("Hello Ann"));
    let statistics = flare.broadcasts().statistics(&broadcast.id).await.unwrap();
    assert_eq!(statistics.recipients, 1);

    let counted = async {
        loop {
            let query = MetricsQuery::new().include_captured();
            let report = flare.metrics().breakdown("domain", query).await.unwrap();
            if report.totals.delivered == 1 {
                return report;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let report = timeout(Duration::from_secs(20), counted).await.unwrap();
    assert_eq!(report.data[0].group["domain_name"], "example.com");
    server.stop().await;
}

#[tokio::test]
async fn a_template_is_published_and_sent() {
    let server = Running::start(&[]).await;
    let flare = server.flare();
    let draft = TemplateDraft::new()
        .name("Welcome")
        .alias("welcome")
        .subject("Welcome {{{NAME}}}")
        .html("<p>Hi {{{NAME}}}</p>")
        .variable("NAME", VariableKind::String, "friend");
    flare.templates().create(draft).await.unwrap();
    flare.templates().publish("welcome").await.unwrap();
    let template = flare.templates().get("welcome").await.unwrap();
    assert_eq!(template.status, "published");
    let variables = Map::from_iter([("NAME".to_owned(), json!("Ann"))]);
    let preview = flare
        .templates()
        .preview("welcome", variables.clone())
        .await
        .unwrap();
    assert_eq!(preview.subject.as_deref(), Some("Welcome Ann"));
    let email = Email::new("team@example.com", "ann@example.org").template("welcome", variables);
    let sent = flare.emails().send(email).await.unwrap();
    let details = flare.emails().get(&sent.id).await.unwrap();
    assert_eq!(details.subject.as_deref(), Some("Welcome Ann"));
    server.stop().await;
}

use crate::support::Terminal;
use flare_sdk::{
    Email, EmailFilter, Error, ExportFormat, Flare, List, Method, NewContact, NewDomain, Reconcile,
    Selection, StopReason, Trigger, segment,
};
use serde_json::{Value, json};
use std::time::Duration;

fn connect(terminal: &Terminal, key: &str) -> Flare {
    Flare::builder(key).base_url(&terminal.url).build().unwrap()
}

#[tokio::test]
async fn emails_and_suppressions_are_managed_in_bulk() {
    let terminal = Terminal::signed_out().await;
    let flare = connect(&terminal, &terminal.test.key);
    let email = |to: &str| {
        Email::new("team@example.com", to)
            .subject("Hi")
            .text("Hello")
            .scheduled_at("in 1 day")
    };
    let mut ids = Vec::new();
    for to in ["ann@example.org", "bob@example.org"] {
        ids.push(flare.emails().send(email(to)).await.unwrap().id);
    }
    let scheduled = EmailFilter {
        status: Some("scheduled".into()),
        ..EmailFilter::default()
    };
    let selection = Selection::matching(scheduled).limit(10);
    let matched = flare.emails().count_cancelable(selection.clone()).await;
    assert_eq!(matched.unwrap(), 2);
    let canceled = flare.emails().cancel_many(selection).await.unwrap();
    assert_eq!(canceled.data.len(), 2);
    let selection = Selection::ids([&ids[0]]);
    let refused = flare.emails().cancel_many(selection.clone()).await.unwrap();
    assert!(refused.data[0].error.is_some());
    assert!(
        flare
            .emails()
            .count_resendable(selection.clone())
            .await
            .is_ok()
    );
    let resent = flare.emails().resend_many(selection, None).await.unwrap();
    assert_eq!(resent.data[0].id, ids[0]);
    let filter = EmailFilter::default();
    let export = flare.emails().export(ExportFormat::Csv, &filter).await;
    let csv = export.unwrap().text().await.unwrap();
    assert!(csv.lines().count() >= 3, "{csv}");

    let imported = flare
        .suppressions()
        .import("email\ncid@example.org\nnope\n")
        .await
        .unwrap();
    assert_eq!((imported.added, imported.refused), (1, 1));
    assert_eq!(imported.errors[0].line, 3);
    flare.suppressions().add("dee@example.org").await.unwrap();
    let known = flare.suppressions().get("dee@example.org").await.unwrap();
    assert_eq!(known.origin, "manual");
    let removed = flare.suppressions().remove("dee@example.org").await;
    assert!(removed.unwrap().deleted);
    let left = flare.suppressions().list(List::new()).await.unwrap();
    assert_eq!(left.data.len(), 1);
    let export = flare
        .suppressions()
        .export(ExportFormat::Jsonl, Some("manual"))
        .await
        .unwrap();
    let row: Value = serde_json::from_str(export.text().await.unwrap().trim()).unwrap();
    assert_eq!(row["email"], "cid@example.org");
}

#[tokio::test]
async fn domains_contacts_and_workflows_have_types() {
    let terminal = Terminal::signed_out().await;
    let flare = connect(&terminal, &terminal.test.key);
    let domain = NewDomain::new("mail.example.net");
    let domain = flare.domains().create(domain).await.unwrap();
    let dns = flare.domains().dns(&domain.id).await.unwrap();
    assert_eq!(dns.records[0].change.as_deref(), Some("add"));
    let zone = flare.domains().zone_file(&domain.id).await.unwrap();
    assert!(zone.contains("TXT"), "{zone}");
    let report = flare.domains().dmarc(&domain.id, 7).await.unwrap();
    assert_eq!(report.summary.messages, 0);

    let contact = NewContact::new("ann@example.org");
    flare.contacts().create(contact).await.unwrap();
    let contacts = flare.contacts();
    let activity = contacts.activity("ann@example.org", List::new());
    activity.await.unwrap();
    let everyone = json!({"columns": "email"});
    let export = flare.contacts().export(ExportFormat::Csv, &everyone).await;
    let csv = export.unwrap().text().await.unwrap();
    assert_eq!(csv.trim_end(), "\"email\"\r\n\"ann@example.org\"");

    let wait = json!({"stepId": "wait", "name": "Wait", "type": "delay", "controlValues": {"amount": 1, "unit": "days"}});
    let workflow = json!({"workflowId": "slow", "name": "Slow", "steps": [wait]});
    let create = flare.request(Method::POST, "/v1/workflows");
    create
        .json(&workflow)
        .unwrap()
        .send::<Value>()
        .await
        .unwrap();
    let trigger = Trigger::new("slow", "ann").value("plan", "pro");
    let started = flare.workflows().trigger(trigger).await.unwrap();
    let mut runs = Vec::new();
    for _ in 0..100 {
        runs = flare
            .workflows()
            .runs("slow", List::new())
            .await
            .unwrap()
            .data;
        if runs.first().is_some_and(|run| run.next_step_at.is_some()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert_eq!(runs[0].transaction_id, started.transaction_id);
    let run = flare.workflows().run("slow", &runs[0].id).await.unwrap();
    assert_eq!(run.payload["plan"], "pro");
    let state = flare.workflows().cancel_run("slow", &runs[0].id).await;
    assert_eq!(state.unwrap().status, "cancelled");
    assert!(
        flare
            .workflows()
            .retry_run("slow", &runs[0].id)
            .await
            .is_err()
    );
    let record = started.ids[0].parse().unwrap();
    let record = flare.workflows().inspect(record).await.unwrap();
    assert_eq!(record.transaction_id, started.transaction_id);
    let wanted = Reconcile::before("2100-01-01T00:00:00Z");
    let report = flare.workflows().reconcile(wanted).await.unwrap();
    assert_eq!(report.stop_reason, StopReason::Complete);
    assert_eq!(report.data.len(), 1);
}

#[tokio::test]
async fn a_wrong_key_and_unsafe_ids_are_errors() {
    let terminal = Terminal::signed_out().await;
    let flare = connect(&terminal, "fl_wrong");
    let wanted = Reconcile::before("2100-01-01T00:00:00Z");
    let problem = flare.workflows().reconcile(wanted).await.unwrap_err();
    assert_eq!(problem.response().unwrap().status, 401);
    let problem = flare.suppressions().list(List::new()).await.unwrap_err();
    assert_eq!(problem.response().unwrap().status, 401);
    let problem = flare.emails().get("..").await.unwrap_err();
    assert!(matches!(problem, Error::Configuration(_)));
    assert_eq!(segment("a/../b").unwrap(), "a%2F..%2Fb");
    for wanted in [
        Reconcile::before("tomorrow"),
        Reconcile::before("2100-01-01T00:00:00Z").max_runs(0),
        Reconcile::before("2100-01-01T00:00:00Z").concurrency(5),
        Reconcile::before("2100-01-01T00:00:00Z").deadline(Duration::from_secs(61)),
        Reconcile::before("2100-01-01T00:00:00Z").cursor(""),
    ] {
        let problem = flare.workflows().reconcile(wanted).await.unwrap_err();
        assert!(matches!(problem, Error::Configuration(_)), "{problem}");
    }
}

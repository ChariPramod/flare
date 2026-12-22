use crate::support::{Fixture, id, ids};
use flare_core::Tenant;
use serde_json::{Value, json};

struct Request {
    method: &'static str,
    path: String,
    body: Option<Value>,
}

async fn requests(fixture: &Fixture) -> Vec<Request> {
    let inbox = fixture.inbox("support@example.com").await;
    let raw = "From: ada@example.org\nSubject: Refund\nMessage-ID: <1@a>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\n\nHello\n--b\nContent-Type: text/csv\nContent-Disposition: attachment; filename=a.csv\n\n1\n--b--\n";
    let email = fixture
        .receive("ada@example.org", "support@example.com", raw)
        .await;
    let files = fixture
        .get(&format!("/emails/receiving/{email}/attachments"))
        .await;
    let threads = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    let root = format!("/inboxes/{inbox}");
    let first = ids(&threads)[0];
    let thread = format!("{root}/threads/{first}");
    let label = json!({"name": "Urgent", "color": "#FF0000"});
    let label = fixture
        .call("POST", &format!("{root}/labels"), Some(label.clone()))
        .await
        .expect(201);
    let label = id(&label);
    let draft = json!({"to": "ada@example.org", "subject": "a", "text": "a"});
    let draft = fixture
        .call("POST", &format!("{root}/drafts"), Some(draft))
        .await
        .expect(201);
    let draft = format!("{root}/drafts/{}", id(&draft));
    let file = json!({"filename": "a.txt", "content": "aGk="});
    let stored = fixture
        .call("POST", &format!("{draft}/attachments"), Some(file.clone()))
        .await
        .expect(201);
    let stored = format!("{draft}/attachments/{}", id(&stored));
    let rule = json!({"recipient": "*@example.com", "inbox_id": inbox});
    let rule = fixture
        .call("POST", "/emails/receiving/rules", Some(rule))
        .await
        .expect(201);
    let rule = format!("/emails/receiving/rules/{}", id(&rule));
    let received = format!("/emails/receiving/{email}");
    let text = json!({"text": "a"});
    let labels = json!({"labels": [label]});
    let new_draft = json!({"to": "a@example.org", "text": "a"});
    let claim = json!({"claim_id": uuid::Uuid::new_v4(), "text": "a"});
    [
        ("GET", received.clone(), None),
        ("GET", format!("{received}/attachments"), None),
        (
            "GET",
            format!("{received}/attachments/{}", ids(&files)[0]),
            None,
        ),
        ("POST", format!("{received}/reply"), Some(text.clone())),
        ("GET", rule.clone(), None),
        ("PATCH", rule.clone(), Some(json!({"enabled": false}))),
        ("DELETE", rule, None),
        ("GET", root.clone(), None),
        ("GET", "/inboxes/support@example.com".into(), None),
        ("PATCH", root.clone(), Some(json!({"name": "x"}))),
        ("GET", format!("{root}/agent"), None),
        (
            "PATCH",
            format!("{root}/agent"),
            Some(json!({"tone": null})),
        ),
        ("POST", format!("{root}/agent/claim"), None),
        ("POST", format!("{root}/agent/drafts"), Some(claim)),
        ("GET", format!("{root}/labels"), None),
        (
            "POST",
            format!("{root}/labels"),
            Some(json!({"name": "x", "color": "#000000"})),
        ),
        (
            "PATCH",
            format!("{root}/labels/{label}"),
            Some(json!({"name": "y"})),
        ),
        ("GET", format!("{root}/threads"), None),
        ("GET", format!("{root}/threads/search"), None),
        ("GET", thread.clone(), None),
        ("PATCH", thread.clone(), Some(json!({"read": true}))),
        ("POST", format!("{thread}/labels"), Some(labels.clone())),
        ("PUT", format!("{thread}/labels"), Some(labels)),
        ("DELETE", format!("{thread}/labels/{label}"), None),
        ("DELETE", format!("{root}/labels/{label}"), None),
        ("GET", format!("{thread}/emails"), None),
        ("GET", format!("{thread}/emails/{email}"), None),
        (
            "POST",
            format!("{thread}/emails/{email}/reply"),
            Some(text.clone()),
        ),
        (
            "POST",
            format!("{thread}/emails/{email}/forward"),
            Some(json!({"to": "a@example.org"})),
        ),
        ("GET", format!("{root}/drafts"), None),
        ("POST", format!("{root}/drafts"), Some(new_draft)),
        ("GET", draft.clone(), None),
        ("PATCH", draft.clone(), Some(text)),
        ("GET", format!("{root}/drafts?thread_id={first}"), None),
        ("POST", format!("{draft}/attachments"), Some(file)),
        ("GET", stored.clone(), None),
        ("DELETE", stored, None),
        (
            "PATCH",
            thread.clone(),
            Some(json!({"assignee": "owner@example.com"})),
        ),
        (
            "POST",
            format!("{root}/agent/drafts"),
            Some(json!({"claim_id": uuid::Uuid::new_v4(), "folder": "archive"})),
        ),
        ("POST", format!("{draft}/send"), None),
        ("DELETE", draft, None),
        ("DELETE", thread, None),
        ("DELETE", root, None),
    ]
    .into_iter()
    .map(|(method, path, body)| Request { method, path, body })
    .collect()
}

#[tokio::test]
async fn other_tenants_see_nothing() {
    let fixture = Fixture::new().await;
    let test = &fixture.test;
    let requests = requests(&fixture).await;
    let production = Tenant {
        org_id: test.org_id,
        environment_id: test.production,
    };
    let second = fixture.second_organization().await;
    let (_, other_environment) = test.create_key(production, "full_access", None).await;
    let (_, other_organization) = test.create_key(second, "full_access", None).await;
    let (_, sending) = test.create_key(test.tenant(), "sending_access", None).await;
    let before = fixture.count("select count(*) from event_outbox").await;
    for key in [&other_environment, &other_organization] {
        for request in &requests {
            let response = fixture
                .call_as(key, request.method, &request.path, request.body.clone())
                .await;
            assert_eq!(
                response.status, 404,
                "{} {}: {}",
                request.method, request.path, response.json
            );
        }
        for path in ["/emails/receiving", "/emails/receiving/rules", "/inboxes"] {
            let listing = fixture.call_as(key, "GET", path, None).await.expect(200);
            assert!(ids(&listing).is_empty(), "{path}: {listing}");
        }
        let simulation = json!({
            "from": "a@example.org", "to": "support@example.com", "subject": "a", "text": "a",
        });
        fixture
            .call_as(key, "POST", "/emails/receiving/simulate", Some(simulation))
            .await
            .expect(422);
        let inbox = json!({"email_address": "new@example.com"});
        let refused = fixture.call_as(key, "POST", "/inboxes", Some(inbox)).await;
        assert!(refused.status.is_client_error());
    }
    for request in &requests {
        let response = fixture
            .call_as(
                &sending,
                request.method,
                &request.path,
                request.body.clone(),
            )
            .await;
        assert!(
            matches!(response.status.as_u16(), 401 | 403),
            "{} {}: {}",
            request.method,
            request.path,
            response.status
        );
    }
    assert_eq!(
        fixture.count("select count(*) from event_outbox").await,
        before
    );
    assert_eq!(fixture.count("select count(*) from messages").await, 0);
    for request in &requests {
        let response = fixture
            .call(request.method, &request.path, request.body.clone())
            .await;
        let refused = [403, 409].map(|status| response.status == status);
        let allowed = response.status.is_success() || refused.contains(&true);
        assert!(
            allowed,
            "{} {}: {}",
            request.method, request.path, response.json
        );
    }
}

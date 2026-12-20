use crate::support::{Fixture, id, ids, letter};
use serde_json::json;

#[tokio::test]
async fn a_draft_is_written_changed_and_sent_once() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let drafts = format!("/inboxes/{inbox}/drafts");
    for body in [
        json!({}),
        json!({"to": []}),
        json!({"to": "not an address"}),
        json!({"subject": " "}),
        json!({"to": "a@example.org", "thread_id": uuid::Uuid::new_v4()}),
        json!({"attachments": [{"filename": "a.txt", "content": ""}]}),
        json!({"attachments": [{"filename": "a.png", "content": "aGk=", "content_id": "x"}]}),
        json!({"attachments": [{"filename": "a.txt", "path": "http://127.0.0.1/secret"}]}),
        json!({"to": (0..51).map(|n| format!("p{n}@example.org")).collect::<Vec<_>>()}),
    ] {
        fixture.call("POST", &drafts, Some(body)).await.expect(422);
    }
    let body = json!({
        "to": "Ada <ada@example.org>", "text": "Hello   there",
        "attachments": [{"filename": "a.txt", "content": "aGk=", "content_type": "text/plain"}],
    });
    let draft = fixture.call("POST", &drafts, Some(body)).await.expect(201);
    let path = format!("{drafts}/{}", id(&draft));
    let send = format!("{path}/send");
    fixture.call("POST", &send, None).await.expect(422);
    fixture
        .call("PATCH", &path, Some(json!({})))
        .await
        .expect(422);
    fixture
        .call(
            "PATCH",
            &path,
            Some(json!({"subject": "Hi", "html": "<p>Hello</p>"})),
        )
        .await
        .expect(200);
    let stored = fixture.get(&path).await;
    assert_eq!(stored["type"], "standalone");
    assert_eq!(stored["text"], json!(null));
    assert_eq!(stored["html"], "<p>Hello</p>");
    assert_eq!(stored["attachments"][0]["size"], 2);
    let listing = fixture.get(&drafts).await;
    assert_eq!(listing["data"][0]["snippet"], "Hello");

    let attempts =
        futures::future::join_all((0..4).map(|_| fixture.call("POST", &send, None))).await;
    let mut statuses: Vec<u16> = attempts.iter().map(|sent| sent.status.as_u16()).collect();
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409, 409, 409]);
    let sent = attempts
        .into_iter()
        .find(|sent| sent.status == 200)
        .unwrap();
    let message = fixture.sent(&id(&sent.json)).await;
    assert_eq!(message["attachments"][0]["filename"], "a.txt");
    assert_eq!(fixture.get(&path).await["email_id"], sent.json["id"]);
    assert!(ids(&fixture.get(&drafts).await).is_empty());
    for (method, body) in [("PATCH", Some(json!({"subject": "x"}))), ("DELETE", None)] {
        fixture.call(method, &path, body).await.expect(409);
    }
    assert_eq!(fixture.events("inbox.draft.sent").await.len(), 1);
    let created = fixture.events("inbox.draft.created").await;
    assert!(created[0]["draft"].get("html").is_none());
    let folder = fixture
        .get(&format!("/inboxes/{inbox}/threads?folders=sent"))
        .await;
    assert_eq!(folder["data"][0]["subject"], "Hi");
}

#[tokio::test]
async fn a_reply_draft_exists_once_per_email() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let raw = letter("ada@example.org", "Refund", "1@a", "", "Hello");
    let email = fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let listing = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    let thread = ids(&listing)[0];
    let drafts = format!("/inboxes/{inbox}/drafts");
    let body = json!({"thread_id": thread, "reply_to_email_id": email, "text": "Done"});
    let headers = [("idempotency-key", "draft-1")];
    let first = fixture
        .test
        .call_with(
            &fixture.router,
            "POST",
            &drafts,
            Some(body.clone()),
            &headers,
        )
        .await;
    assert_eq!(first.status, 201);
    let replayed = fixture
        .test
        .call_with(
            &fixture.router,
            "POST",
            &drafts,
            Some(body.clone()),
            &headers,
        )
        .await;
    assert_eq!(replayed.status, 201);
    assert_eq!(replayed.headers["idempotent-replayed"], "true");
    let mut second = body.clone();
    second["text"] = "Ignored".into();
    second["attachments"] = json!([{"filename": "a.txt", "content": "aGk="}]);
    let second = fixture
        .call("POST", &drafts, Some(second))
        .await
        .expect(200);
    assert_eq!(second["id"], first.json["id"]);
    let path = format!("{drafts}/{}", id(&second));
    let stored = fixture.get(&path).await;
    assert_eq!(stored["to"], json!(["ada@example.org"]));
    assert_eq!(stored["text"], "Done");
    assert_eq!(stored["subject"], json!(null));
    assert_eq!(stored["attachments"].as_array().unwrap().len(), 1);
    let listing = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    assert_eq!(listing["data"][0]["has_draft"], true);
    let mut unknown = body;
    unknown["thread_id"] = json!(uuid::Uuid::new_v4());
    fixture
        .call("POST", &drafts, Some(unknown))
        .await
        .expect(404);
    let sent = fixture
        .call("POST", &format!("{path}/send"), None)
        .await
        .expect(200);
    let message = fixture.sent(&id(&sent)).await;
    assert_eq!(message["subject"], "Re: Refund");
    assert_eq!(message["headers"]["References"], "<1@a>");
    let listing = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    assert_eq!(listing["data"][0]["email_count"], 2);
    assert_eq!(listing["data"][0]["has_draft"], false);
}

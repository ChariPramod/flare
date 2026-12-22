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

#[tokio::test]
async fn drafts_name_their_writer_and_are_found_by_conversation() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let raw = letter("ada@example.org", "Refund", "1@a", "", "Hello");
    let email = fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let listing = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    let thread = ids(&listing)[0];
    let drafts = format!("/inboxes/{inbox}/drafts");
    let reply = json!({"thread_id": thread, "reply_to_email_id": email, "text": "Done"});
    let reply = fixture
        .call_with_role("developer", "POST", &drafts, Some(reply))
        .await
        .expect(201);
    let alone = json!({"to": "ada@example.org", "subject": "News"});
    let alone = fixture.call("POST", &drafts, Some(alone)).await.expect(201);
    let found = fixture.get(&format!("{drafts}?thread_id={thread}")).await;
    assert_eq!(ids(&found), [id(&reply)]);
    assert_eq!(found["data"][0]["author"], "user");
    assert_eq!(
        found["data"][0]["created_by"],
        json!({"type": "person", "id": fixture.test.user_id, "name": "Owner"})
    );
    let one = fixture.get(&format!("{drafts}/{}", id(&alone))).await;
    assert_eq!(
        one["created_by"],
        json!({"type": "api_key", "id": fixture.test.key_id, "name": "test"})
    );
    let none = format!("{drafts}?thread_id={}", uuid::Uuid::new_v4());
    assert!(ids(&fixture.get(&none).await).is_empty());
    let wrong = format!("{drafts}?thread_id=x");
    fixture.call("GET", &wrong, None).await.expect(422);
    let created = fixture.events("inbox.draft.created").await;
    assert!(created[0]["draft"].get("created_by").is_none());
}

#[tokio::test]
async fn files_of_a_draft_come_and_go_one_by_one() {
    let env = [("MAIL_ATTACHMENT_MAX_BYTES", "1024")];
    let fixture = Fixture::with_env(&env).await;
    let limit = fixture.test.app.config.attachment_max_bytes;
    let inbox = fixture.inbox("support@example.com").await;
    let drafts = format!("/inboxes/{inbox}/drafts");
    let draft = json!({
        "to": "ada@example.org", "subject": "News", "text": "Hi",
        "attachments": [{"filename": "a.txt", "content": "aGk="}],
    });
    let draft = fixture.call("POST", &drafts, Some(draft)).await.expect(201);
    let path = format!("{drafts}/{}", id(&draft));
    let files = format!("{path}/attachments");
    let before = fixture.get(&path).await["updated_at"].clone();
    for body in [
        json!({}),
        json!({"filename": "b.txt"}),
        json!({"filename": "b.txt", "content": "%"}),
        json!({"filename": "b.txt", "path": "http://127.0.0.1/secret"}),
        json!([{"filename": "b.txt", "content": "aGk="}]),
    ] {
        fixture.call("POST", &files, Some(body)).await.expect(422);
    }
    let body = json!({"filename": "b.txt", "content": "Ym9i"});
    let mut added = Vec::new();
    for _ in 0..2 {
        let headers = [("idempotency-key", "file-1")];
        let answer = fixture
            .test
            .call_with(
                &fixture.router,
                "POST",
                &files,
                Some(body.clone()),
                &headers,
            )
            .await;
        added.push(answer.expect(201));
    }
    assert_eq!(added[0], added[1]);
    assert_eq!(added[0]["object"], "attachment");
    assert_eq!(added[0]["filename"], "b.txt");
    assert_eq!(added[0]["size"], 3);
    let stored = fixture.get(&path).await;
    assert_ne!(stored["updated_at"], before);
    let names: Vec<&str> = stored["attachments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| file["filename"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["a.txt", "b.txt"]);

    let one = format!("{files}/{}", id(&added[0]));
    let link = fixture.get(&one).await;
    let url = link["download_url"].as_str().unwrap();
    let token = url.rsplit('/').next().unwrap();
    let public = flare_inbox::public_router().with_state(fixture.test.app.clone());
    let download = format!("/inbound/files/{token}");
    let request = axum::http::Request::get(&download)
        .body(axum::body::Body::empty())
        .unwrap();
    let answer = tower::ServiceExt::oneshot(public.clone(), request)
        .await
        .unwrap();
    assert_eq!(answer.status(), 200);
    assert_eq!(answer.headers()["content-type"], "text/plain");
    let bytes = axum::body::to_bytes(answer.into_body(), 100).await.unwrap();
    assert_eq!(&bytes[..], b"bob");

    let large = "QUFB".repeat(limit / 3 + 1);
    let body = json!({"filename": "c.txt", "content": large});
    fixture.call("POST", &files, Some(body)).await.expect(422);
    fixture
        .call_with_role("viewer", "GET", &one, None)
        .await
        .expect(200);
    for method in ["POST", "DELETE"] {
        let (path, body) = match method {
            "POST" => (
                &files,
                Some(json!({"filename": "d.txt", "content": "aGk="})),
            ),
            _ => (&one, None),
        };
        fixture
            .call_with_role("viewer", method, path, body)
            .await
            .expect(403);
    }
    let removed = fixture.call("DELETE", &one, None).await.expect(200);
    assert_eq!(removed["deleted"], true);
    fixture.call("DELETE", &one, None).await.expect(404);
    fixture.call("GET", &one, None).await.expect(404);
    assert_eq!(fixture.events("inbox.draft.updated").await.len(), 2);

    let left = id(&fixture.get(&path).await["attachments"][0]);
    let sent = fixture
        .call("POST", &format!("{path}/send"), None)
        .await
        .expect(200);
    let message = fixture.sent(&id(&sent)).await;
    assert_eq!(message["attachments"].as_array().unwrap().len(), 1);
    let left = format!("{files}/{left}");
    fixture.call("GET", &left, None).await.expect(404);
    fixture.call("DELETE", &left, None).await.expect(409);
    let body = json!({"filename": "e.txt", "content": "aGk="});
    fixture.call("POST", &files, Some(body)).await.expect(409);
}

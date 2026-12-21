use crate::support::{Fixture, id, ids, letter};
use flare_delivery::{Submission, submit};
use serde_json::{Value, json};

async fn threads(fixture: &Fixture, inbox: &str, query: &str) -> Value {
    fixture
        .get(&format!("/inboxes/{inbox}/threads{query}"))
        .await
}

#[tokio::test]
async fn a_conversation_stays_in_one_thread_per_customer() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let ada = letter(
        "Ada <ada@example.org>",
        "Refund",
        "1@a",
        "Cc: Bob <bob@example.net>\n",
        "Please refund me",
    );
    let first = fixture
        .receive("ada@example.org", "support@example.com", &ada)
        .await;
    let eve = letter("eve@example.org", "Re: Refund", "1@e", "", "Me too");
    fixture
        .receive("eve@example.org", "support+x@example.com", &eve)
        .await;
    let listing = threads(&fixture, &inbox, "").await;
    assert_eq!(listing["data"].as_array().unwrap().len(), 2);
    let thread = listing["data"][1].clone();
    assert_eq!(thread["from"], "Ada <ada@example.org>");
    assert_eq!(thread["read"], false);
    let thread = id(&thread);

    let path = format!("/inboxes/{inbox}/threads/{thread}/emails/{first}/reply");
    for (body, status) in [
        (json!({"text": "  "}), 422),
        (
            json!({"text": "a", "headers": {"REFERENCES": "<x@y>"}}),
            422,
        ),
        (json!({"text": "a", "subject": "a\nb"}), 422),
    ] {
        fixture.call("POST", &path, Some(body)).await.expect(status);
    }
    let reply = fixture
        .call(
            "POST",
            &path,
            Some(json!({"text": "Done", "reply_all": true})),
        )
        .await
        .expect(200);
    let sent = fixture.sent(&id(&reply)).await;
    assert_eq!(sent["to"], json!(["Ada <ada@example.org>"]));
    assert_eq!(sent["cc"], json!(["bob@example.net"]));
    assert_eq!(sent["subject"], "Re: Refund");
    assert_eq!(sent["headers"]["In-Reply-To"], "<1@a>");

    let answer = letter(
        "ada@example.org",
        "Totally different",
        "2@a",
        &format!("In-Reply-To: <{}@example.com>\n", id(&reply)),
        "Thanks!\n\n> Done",
    );
    fixture
        .receive("ada@example.org", "support@example.com", &answer)
        .await;
    let subject_only = letter("ada@example.org", "RE: refund", "3@a", "", "One more thing");
    fixture
        .receive("ada@example.org", "support@example.com", &subject_only)
        .await;
    let emails = fixture
        .get(&format!("/inboxes/{inbox}/threads/{thread}/emails"))
        .await;
    let directions: Vec<&str> = emails["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|email| email["direction"].as_str().unwrap())
        .collect();
    assert_eq!(directions, ["inbound", "outbound", "inbound", "inbound"]);
    assert_eq!(emails["data"][2]["reply_text"], "Thanks!");
    assert_eq!(emails["data"][1]["id"], reply["id"]);
    let listing = threads(&fixture, &inbox, "").await;
    assert_eq!(ids(&listing)[0], thread);
    assert_eq!(listing["data"][0]["email_count"], 4);
    assert_eq!(fixture.events("inbox.thread.created").await.len(), 2);
    assert_eq!(fixture.events("inbox.email.sent").await.len(), 1);
    assert_eq!(
        fixture.count("select count(*) from inbox_outgoing").await,
        0
    );

    let resent = fixture
        .smtp(
            "ada@example.org",
            "support@example.com",
            format!(
                "Received: again\r\nX-Other: 1\r\n{}",
                ada.replace('\n', "\r\n")
            )
            .as_bytes(),
        )
        .await
        .unwrap();
    assert_ne!(resent, first);
    fixture.run_jobs().await;
    let listing = threads(&fixture, &inbox, "").await;
    assert_eq!(listing["data"][0]["email_count"], 4);
}

#[tokio::test]
async fn mail_sent_elsewhere_joins_its_thread() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let request = json!({
        "from": "Support <support@example.com>", "to": "ada@example.org",
        "subject": "Welcome", "text": "Hello Ada",
    });
    let principal = fixture.test.principal();
    let sent = submit(
        &fixture.test.app,
        &principal,
        vec![request],
        Submission::default(),
    )
    .await
    .unwrap();
    let sent = sent.data[0].id;
    let answer = letter(
        "ada@example.org",
        "Question",
        "1@a",
        &format!("References: <{sent}@example.com>\n"),
        "Hi",
    );
    fixture
        .receive("ada@example.org", "support@example.com", &answer)
        .await;
    let listing = threads(&fixture, &inbox, "").await;
    assert_eq!(listing["data"].as_array().unwrap().len(), 1);
    assert_eq!(listing["data"][0]["subject"], "Welcome");
    assert_eq!(listing["data"][0]["email_count"], 2);
    let sent_folder = threads(&fixture, &inbox, "?folders=sent").await;
    assert_eq!(ids(&sent_folder), ids(&listing));
}

#[tokio::test]
async fn threads_are_labelled_moved_and_searched() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    for (index, subject, body) in [
        (1, "Invoice 1041", "The amount is wrong"),
        (2, "Password", "I cannot sign in"),
        (3, "Hello", "Where is my invoice?"),
    ] {
        let raw = letter("ada@example.org", subject, &format!("{index}@a"), "", body);
        fixture
            .receive("ada@example.org", "support@example.com", &raw)
            .await;
    }
    let listing = threads(&fixture, &inbox, "").await;
    let hello = ids(&listing)[0];
    let password = ids(&listing)[1];
    let found = threads(&fixture, &inbox, "/search?query=invoice").await;
    assert_eq!(found["data"].as_array().unwrap().len(), 2);
    assert!(!ids(&found).contains(&password));
    assert!(found["data"][0]["matched_email_id"].is_string());
    for (query, count) in [
        ("query=invoice%20-amount", 1),
        ("query=%22sign%20in%22", 1),
        ("query='%20or%201%3D1%3B--%20%5C", 0),
        ("from=ada", 3),
        ("from=eve", 0),
        ("from=%25", 0),
        ("start_date=2020-01-01&end_date=2020-01-02", 0),
        ("has_attachment=true", 0),
    ] {
        let found = threads(&fixture, &inbox, &format!("/search?{query}")).await;
        assert_eq!(found["data"].as_array().unwrap().len(), count, "{query}");
    }

    let label = fixture
        .call(
            "POST",
            &format!("/inboxes/{inbox}/labels"),
            Some(json!({"name": "Urgent", "color": "#ff0000"})),
        )
        .await
        .expect(201);
    let labels = json!({"labels": [label["id"]]});
    let thread = format!("/inboxes/{inbox}/threads/{hello}");
    fixture
        .call("POST", &format!("{thread}/labels"), Some(labels))
        .await
        .expect(200);
    let labelled = threads(&fixture, &inbox, &format!("?labels={}", id(&label))).await;
    assert_eq!(ids(&labelled), [hello]);
    assert_eq!(labelled["data"][0]["labels"][0]["name"], "Urgent");
    fixture
        .call(
            "PATCH",
            &thread,
            Some(json!({"read": true, "folder": "archive"})),
        )
        .await
        .expect(200);
    assert_eq!(
        threads(&fixture, &inbox, "").await["data"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let archived = threads(&fixture, &inbox, "?folders=archive&read=true").await;
    assert_eq!(ids(&archived), [hello]);
    let overview = fixture.get(&format!("/inboxes/{inbox}")).await;
    assert_eq!(overview["unread"], 2);

    let raw = letter(
        "ada@example.org",
        "Re: Hello",
        "4@a",
        "In-Reply-To: <3@a>\n",
        "Any news?",
    );
    fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let listing = threads(&fixture, &inbox, "").await;
    assert_eq!(ids(&listing)[0], hello);
    assert_eq!(listing["data"][0]["read"], false);
    fixture.call("DELETE", &thread, None).await.expect(200);
    sqlx::query("update inbox_threads set delete_after = now() where folder = 'trash'")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    fixture.run_jobs().await;
    fixture.call("GET", &thread, None).await.expect(404);
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        4
    );
}

#[tokio::test]
async fn forwarding_by_hand_carries_the_original() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let raw = "From: Ada <ada@example.org>\nTo: support@example.com\nSubject: Contract\nMessage-ID: <1@a>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\nContent-Type: text/html\n\n<p>See <b>file</b></p>\n--b\nContent-Type: text/csv; name=a.csv\nContent-Disposition: attachment; filename=a.csv\n\n1,2\n--b--\n";
    let email = fixture
        .receive("ada@example.org", "support@example.com", raw)
        .await;
    let listing = threads(&fixture, &inbox, "").await;
    let thread = ids(&listing)[0];
    let path = format!("/inboxes/{inbox}/threads/{thread}/emails/{email}/forward");
    let forwarded = fixture
        .call(
            "POST",
            &path,
            Some(json!({"to": "legal@partner.org", "text": "Please <check>"})),
        )
        .await
        .expect(200);
    let sent = fixture.sent(&id(&forwarded)).await;
    assert_eq!(sent["subject"], "Fwd: Contract");
    assert_eq!(sent["attachments"][0]["filename"], "a.csv");
    let html = sent["html"].as_str().unwrap();
    assert!(html.contains("Please &lt;check&gt;"), "{html}");
    assert!(html.contains("<p>See <b>file</b></p>"), "{html}");
    let text = sent["text"].as_str().unwrap();
    assert!(text.contains("Forwarded message") && text.contains("From: Ada <ada@example.org>"));
    let again = format!(
        "/inboxes/{inbox}/threads/{thread}/emails/{}/forward",
        id(&forwarded)
    );
    let second = fixture
        .call("POST", &again, Some(json!({"to": ["cfo@partner.org"]})))
        .await
        .expect(200);
    let sent = fixture.sent(&id(&second)).await;
    assert_eq!(sent["attachments"][0]["filename"], "a.csv");
}

#[tokio::test]
async fn a_received_email_can_be_answered_without_an_inbox() {
    let fixture = Fixture::new().await;
    let raw = letter(
        "ada@example.org",
        "Refund",
        "2@a",
        "References: <0@a> <1@a>\nReply-To: billing@example.org\n",
        "Hello",
    );
    let email = fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let path = format!("/emails/receiving/{email}/reply");
    let body = json!({"html": "<p>Done</p>"});
    let mut replies = Vec::new();
    for _ in 0..2 {
        let reply = fixture
            .test
            .call_with(
                &fixture.router,
                "POST",
                &path,
                Some(body.clone()),
                &[("idempotency-key", "k1")],
            )
            .await;
        replies.push(reply.expect(200));
    }
    assert_eq!(replies[0], replies[1]);
    let sent = fixture.sent(&id(&replies[0])).await;
    assert_eq!(sent["from"], "support@example.com");
    assert_eq!(sent["to"], json!(["billing@example.org"]));
    assert_eq!(sent["headers"]["References"], "<0@a> <1@a> <2@a>");
    assert_eq!(fixture.count("select count(*) from messages").await, 1);
    fixture
        .test
        .call_with(
            &fixture.router,
            "POST",
            &path,
            Some(json!({"text": "Other"})),
            &[("idempotency-key", "k1")],
        )
        .await
        .expect(409);
    let together = futures::future::join_all((0..4).map(|_| {
        let body = Some(json!({"text": "Once"}));
        let headers = &[("idempotency-key", "k2")];
        fixture
            .test
            .call_with(&fixture.router, "POST", &path, body, headers)
    }))
    .await;
    for response in &together {
        assert!(
            matches!(response.status.as_u16(), 200 | 409),
            "{}",
            response.json
        );
    }
    assert_eq!(fixture.count("select count(*) from messages").await, 2);
}

#[tokio::test]
async fn inboxes_work_without_dns_only_while_mail_is_captured() {
    for (mode, status) in [("capture", 201), ("live", 422)] {
        let fixture = Fixture::with_env(&[("MAIL_DEFAULT_DELIVERY_MODE", mode)]).await;
        sqlx::query("update domains set status = 'pending', receiving = false")
            .execute(&fixture.test.app.db)
            .await
            .unwrap();
        for forwarding in [false, true] {
            let address = format!("support-{forwarding}@example.com");
            let body = json!({"email_address": address, "forwarding": forwarding});
            fixture
                .call("POST", "/inboxes", Some(body))
                .await
                .expect(status);
        }
        if status != 201 {
            continue;
        }
        let simulation = json!({
            "from": "ada@example.org", "to": "support-false@example.com",
            "subject": "Refund", "text": "Hello",
        });
        let email = fixture
            .call("POST", "/emails/receiving/simulate", Some(simulation))
            .await
            .expect(201);
        let root = "/inboxes/support-false@example.com/threads";
        let listing = fixture.get(root).await;
        let reply = format!("{root}/{}/emails/{}/reply", ids(&listing)[0], id(&email));
        fixture
            .call("POST", &reply, Some(json!({"text": "Done"})))
            .await
            .expect(200);
    }
}

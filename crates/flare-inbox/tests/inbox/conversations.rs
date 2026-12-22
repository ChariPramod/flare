use crate::support::{Fixture, id, ids, letter};
use serde_json::{Value, json};

const SUPPORT: &str = "support@example.com";
const ADA: &str = "ada@example.org";

async fn rows(fixture: &Fixture, inbox: &str, query: &str) -> Value {
    fixture
        .get(&format!("/inboxes/{inbox}/threads{query}"))
        .await
}

fn with_file(subject: &str, message_id: &str) -> String {
    format!(
        "From: Ada <{ADA}>\nTo: {SUPPORT}\nSubject: {subject}\nMessage-ID: <{message_id}>\nMIME-Version: 1.0\nContent-Type: multipart/mixed; boundary=b\n\n--b\n\nSee the file\n--b\nContent-Type: text/csv\nContent-Disposition: attachment; filename=a.csv\n\n1\n--b--\n"
    )
}

#[tokio::test]
async fn a_row_says_what_the_conversation_is_about() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let raw = letter(
        "Ada <ada@example.org>",
        "Refund",
        "1@a",
        "",
        "Please  refund\nme\n\nOn Mon, May 4, 2026 Bob <bob@example.org> wrote:\n> Old words",
    );
    let email = fixture.receive(ADA, SUPPORT, &raw).await;
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["snippet"], "Please refund me");
    let path = format!("/inboxes/{inbox}/threads/{}/emails/{email}", id(&row));
    let body = json!({"to": "legal@partner.org", "text": "Can you check?"});
    let forwarded = fixture
        .call("POST", &format!("{path}/forward"), Some(body))
        .await
        .expect(200);
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["from"], "Ada <ada@example.org>");
    assert_eq!(row["to"], json!([SUPPORT]));
    assert_eq!(row["snippet"], "Can you check?");
    assert_eq!(row["email_count"], 2);
    let body = json!({"text": "Refunded"});
    fixture
        .call("POST", &format!("{path}/reply"), Some(body))
        .await
        .expect(200);
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["to"], json!(["Ada <ada@example.org>"]));
    assert_eq!(row["snippet"], "Refunded");

    fixture
        .receive(ADA, SUPPORT, &letter(ADA, "Empty", "2@a", "", ""))
        .await;
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["subject"], "Empty");
    assert_eq!(row["snippet"], Value::Null);

    sqlx::query("update inbox_emails set snippet = null, forwarded = false")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    fixture.run_jobs().await;
    assert_eq!(
        fixture
            .count("select count(*) from inbox_emails where snippet is null")
            .await,
        0
    );
    let marked: Vec<uuid::Uuid> = sqlx::query_scalar("select id from inbox_emails where forwarded")
        .fetch_all(&fixture.test.app.db)
        .await
        .unwrap();
    assert_eq!(marked, [id(&forwarded).parse::<uuid::Uuid>().unwrap()]);
    let listing = rows(&fixture, &inbox, "").await;
    assert_eq!(listing["data"][1]["snippet"], "Refunded");
}

#[tokio::test]
async fn deleted_content_leaves_no_first_words() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let draft = json!({"to": ADA, "subject": "Code", "text": "The code is 1234"});
    let draft = fixture
        .call("POST", &format!("/inboxes/{inbox}/drafts"), Some(draft))
        .await
        .expect(201);
    let path = format!("/inboxes/{inbox}/drafts/{}/send", id(&draft));
    let sent = fixture.call("POST", &path, None).await.expect(200);
    let row = rows(&fixture, &inbox, "?folders=sent").await["data"][0].clone();
    assert_eq!(row["snippet"], "The code is 1234");
    sqlx::query("update messages set delivery_finished_at = now()")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    let message = id(&sent).parse().unwrap();
    flare_delivery::purge(&fixture.test.app, &[message])
        .await
        .unwrap();
    let row = rows(&fixture, &inbox, "?folders=sent").await["data"][0].clone();
    assert_eq!(row["snippet"], Value::Null);
}

#[tokio::test]
async fn an_attachment_counts_for_the_whole_conversation() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let first = fixture
        .receive(ADA, SUPPORT, &with_file("Contract", "1@a"))
        .await;
    let later = letter(
        ADA,
        "Re: Contract",
        "2@a",
        "In-Reply-To: <1@a>\n",
        "Any news?",
    );
    fixture.receive(ADA, SUPPORT, &later).await;
    fixture
        .receive(ADA, SUPPORT, &letter(ADA, "Plain", "3@a", "", "Any idea?"))
        .await;
    let listing = rows(&fixture, &inbox, "").await;
    assert_eq!(listing["data"][0]["has_attachment"], false);
    assert_eq!(listing["data"][1]["has_attachment"], true);
    let contract = ids(&listing)[1];
    let plain = ids(&listing)[0];
    let found = rows(&fixture, &inbox, "/search?has_attachment=true").await;
    assert_eq!(ids(&found), [contract]);
    assert_eq!(found["data"][0]["matched_email_id"], first);
    let found = rows(&fixture, &inbox, "/search?has_attachment=true&query=news").await;
    assert_eq!(ids(&found), [contract]);
    let found = rows(&fixture, &inbox, "/search?has_attachment=false").await;
    assert_eq!(ids(&found), [plain]);
    let path = format!("/inboxes/{inbox}/threads/search?has_attachment=maybe");
    fixture.call("GET", &path, None).await.expect(422);
}

#[tokio::test]
async fn search_finds_the_beginning_of_a_word() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let first = fixture
        .receive(
            ADA,
            SUPPORT,
            &letter(ADA, "Hello", "1@a", "", "Where is my order 1041"),
        )
        .await;
    let ordinary = letter(
        ADA,
        "Re: Hello",
        "2@a",
        "In-Reply-To: <1@a>\n",
        "An ordinary day, I cannot sign in",
    );
    let second = fixture.receive(ADA, SUPPORT, &ordinary).await;
    for (query, matched) in [
        ("ord", Some(&second)),
        ("order", Some(&first)),
        ("ordi", Some(&second)),
        ("ORDER%20104", Some(&first)),
        ("rder", None),
        ("%22ord%22", None),
        ("%22sign%20in%22%20ord", Some(&second)),
        ("ord%20-order", Some(&second)),
        ("ord%20-ord", Some(&second)),
        ("ada%40exam", Some(&second)),
        ("ord%3A*%20%7C%20%21%28", None),
        ("%27%20%26%20%21%20%28", None),
    ] {
        let found = rows(&fixture, &inbox, &format!("/search?query={query}")).await;
        let expected = matched.map_or(Value::Null, |id| json!(id));
        if query.starts_with("ord%3A") {
            assert_eq!(found["data"].as_array().unwrap().len(), 1, "{query}");
            continue;
        }
        assert_eq!(
            found["data"][0]["matched_email_id"], expected,
            "{query}: {found}"
        );
    }
    let path = format!("/inboxes/{inbox}/threads/search?query={}", "a".repeat(257));
    fixture.call("GET", &path, None).await.expect(422);
}

#[tokio::test]
async fn the_unread_total_covers_every_inbox() {
    let fixture = Fixture::new().await;
    let test = &fixture.test;
    let first = fixture.inbox(SUPPORT).await;
    fixture.inbox("sales@example.com").await;
    fixture.inbox("help@example.com").await;
    for (index, to) in [SUPPORT, "sales@example.com", "help@example.com"]
        .into_iter()
        .enumerate()
    {
        let raw = letter(ADA, "Hi", &format!("{index}@a"), "", "Hello");
        fixture.receive(ADA, to, &raw).await;
    }
    assert!(fixture.get("/inboxes").await.get("unread_total").is_none());
    let path = "/inboxes?limit=1&include=unread_total";
    let listing = fixture.get(path).await;
    assert_eq!(listing["unread_total"], 3);
    assert_eq!(listing["data"].as_array().unwrap().len(), 1);
    assert_eq!(listing["has_more"], true);
    let thread = ids(&rows(&fixture, &first, "").await)[0].to_owned();
    fixture
        .call(
            "PATCH",
            &format!("/inboxes/{first}/threads/{thread}"),
            Some(json!({"read": true})),
        )
        .await
        .expect(200);
    assert_eq!(fixture.get(path).await["unread_total"], 2);
    let listing = fixture.call_with_role("viewer", "GET", path, None).await;
    assert_eq!(listing.expect(200)["unread_total"], 2);
    let second = fixture.second_organization().await;
    let (_, stranger) = test.create_key(second, "full_access", None).await;
    let listing = fixture.call_as(&stranger, "GET", path, None).await;
    assert_eq!(listing.expect(200)["unread_total"], 0);
    fixture
        .call("GET", "/inboxes?include=total", None)
        .await
        .expect(422);
}

#[tokio::test]
async fn a_sent_email_says_whether_it_arrived() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let raw = letter(ADA, "Refund", "1@a", "", "Hello");
    let email = fixture.receive(ADA, SUPPORT, &raw).await;
    let thread = ids(&rows(&fixture, &inbox, "").await)[0].to_owned();
    let emails = format!("/inboxes/{inbox}/threads/{thread}/emails");
    let sent = fixture
        .call(
            "POST",
            &format!("{emails}/{email}/reply"),
            Some(json!({"text": "Done"})),
        )
        .await
        .expect(200);
    let listing = fixture.get(&emails).await;
    assert_eq!(listing["data"][0]["last_event"], Value::Null);
    assert_eq!(listing["data"][0]["email_id"], Value::Null);
    assert_eq!(listing["data"][1]["last_event"], "queued");
    assert_eq!(listing["data"][1]["email_id"], sent["id"]);
    for (status, last_event, shown) in [
        ("sent", Some("delivered"), "delivered"),
        ("bounced", Some("delivered"), "bounced"),
        ("held", None, "queued"),
    ] {
        sqlx::query("update messages set status = $1, last_event = $2")
            .bind(status)
            .bind(last_event)
            .execute(&fixture.test.app.db)
            .await
            .unwrap();
        let one = fixture.get(&format!("{emails}/{}", id(&sent))).await;
        assert_eq!(one["last_event"], shown);
    }
    let events = fixture.events("inbox.email.sent").await;
    assert!(events[0]["email"].get("last_event").is_none());
}

#[tokio::test]
async fn a_conversation_is_given_to_a_teammate() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    let raw = letter(ADA, "Refund", "1@a", "", "Hello");
    fixture.receive(ADA, SUPPORT, &raw).await;
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["assignee"], Value::Null);
    let path = format!("/inboxes/{inbox}/threads/{}", id(&row));
    sqlx::query("insert into users(email, name) values ('stranger@example.com', 'Stranger')")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    for body in [
        json!({"assignee": "stranger@example.com"}),
        json!({"assignee": ""}),
        json!({"assignee": 1}),
        json!({}),
    ] {
        fixture.call("PATCH", &path, Some(body)).await.expect(422);
    }
    let body = json!({"assignee": "Owner@example.com"});
    fixture
        .call_with_role("viewer", "PATCH", &path, Some(body.clone()))
        .await
        .expect(403);
    for _ in 0..2 {
        let given = fixture
            .call("PATCH", &path, Some(body.clone()))
            .await
            .expect(200);
        assert_eq!(given["assignee"]["email"], "owner@example.com");
    }
    let row = rows(&fixture, &inbox, "").await["data"][0].clone();
    assert_eq!(row["assignee"]["name"], "Owner");
    let assigned = fixture.events("inbox.thread.assigned").await;
    assert_eq!(assigned.len(), 1);
    assert_eq!(assigned[0]["assignee_email"], "owner@example.com");
    assert_eq!(assigned[0]["assigned_by_email"], Value::Null);
    let body = json!({"assignee": null});
    let free = fixture.call("PATCH", &path, Some(body)).await.expect(200);
    assert_eq!(free["assignee"], Value::Null);
    let unassigned = fixture.events("inbox.thread.unassigned").await;
    assert_eq!(
        unassigned[0]["previous_assignee_email"],
        "owner@example.com"
    );
}

#[tokio::test]
async fn conversations_are_found_by_who_takes_care_of_them() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox(SUPPORT).await;
    for subject in ["Refund", "Delivery"] {
        let raw = letter(ADA, subject, &format!("{subject}@a"), "", "Hello");
        fixture.receive(ADA, SUPPORT, &raw).await;
    }
    let all = rows(&fixture, &inbox, "").await;
    let [delivery, refund] = [&all["data"][0], &all["data"][1]].map(id);
    let [delivery, refund] = [delivery.as_str(), refund.as_str()];
    let body = json!({"assignee": "owner@example.com"});
    let path = format!("/inboxes/{inbox}/threads/{refund}");
    fixture.call("PATCH", &path, Some(body)).await.expect(200);
    for (query, expected) in [
        ("?assignee=owner@example.com", vec![refund]),
        ("?assignee=none", vec![delivery]),
        ("?assignee=none&read=true", vec![]),
        ("/search?query=hel&assignee=OWNER@example.com", vec![refund]),
        ("/search?query=refund&assignee=none", vec![]),
    ] {
        let found = rows(&fixture, &inbox, query).await;
        assert_eq!(ids(&found), expected, "{query}");
    }
    let unknown = format!("/inboxes/{inbox}/threads?assignee=stranger@example.com");
    fixture.call("GET", &unknown, None).await.expect(422);
    sqlx::query("delete from memberships")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    let free = rows(&fixture, &inbox, "?assignee=none").await;
    assert_eq!(ids(&free), [delivery, refund]);
}

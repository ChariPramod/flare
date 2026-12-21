use crate::support::{Fixture, id, letter};
use serde_json::{Value, json};

async fn claim(fixture: &Fixture, inbox: &str) -> Value {
    let path = format!("/inboxes/{inbox}/agent/claim");
    fixture.call("POST", &path, None).await.expect(200)
}

#[tokio::test]
async fn settings_follow_the_documented_rules() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let path = format!("/inboxes/{inbox}/agent");
    let empty = fixture.get(&path).await;
    assert_eq!(empty["instructions"], json!(null));
    assert_eq!(empty["actions"], json!([]));
    for body in [
        json!({}),
        json!({"tone": "rude"}),
        json!({"instructions": "  "}),
        json!({"actions": ["archive_thread"]}),
    ] {
        fixture.call("PATCH", &path, Some(body)).await.expect(422);
    }
    let body = json!({
        "instructions": " Be kind. ", "tone": "concise_casual",
        "actions": ["archive", "draft_reply", "archive"],
    });
    fixture.call("PATCH", &path, Some(body)).await.expect(200);
    fixture
        .call("PATCH", &path, Some(json!({"tone": null})))
        .await
        .expect(200);
    let stored = fixture.get(&path).await;
    assert_eq!(stored["instructions"], "Be kind.");
    assert_eq!(stored["tone"], json!(null));
    assert_eq!(stored["actions"], json!(["draft_reply", "archive"]));
}

#[tokio::test]
async fn an_agent_drafts_and_someone_else_approves() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    assert_eq!(claim(&fixture, &inbox).await["claim_id"], json!(null));
    let raw = letter("ada@example.org", "Refund", "1@a", "", "Please refund me");
    fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let (first, second) = tokio::join!(claim(&fixture, &inbox), claim(&fixture, &inbox));
    let (claimed, other) = if first["claim_id"].is_null() {
        (second, first)
    } else {
        (first, second)
    };
    assert_eq!(other["claim_id"], json!(null));
    assert_eq!(claimed["email"]["reply_text"], "Please refund me");
    let drafts = format!("/inboxes/{inbox}/agent/drafts");
    let body = json!({"claim_id": claimed["claim_id"], "text": "Refunded"});
    fixture
        .call("POST", &drafts, Some(body.clone()))
        .await
        .expect(403);
    let actions = json!({"actions": ["draft_reply"]});
    fixture
        .call("PATCH", &format!("/inboxes/{inbox}/agent"), Some(actions))
        .await
        .expect(200);

    let raw = letter(
        "ada@example.org",
        "Re: Refund",
        "2@a",
        "In-Reply-To: <1@a>\n",
        "Forget it",
    );
    fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    fixture.call("POST", &drafts, Some(body)).await.expect(409);
    let claimed = claim(&fixture, &inbox).await;
    assert_eq!(claimed["email"]["reply_text"], "Forget it");
    let body = json!({"claim_id": claimed["claim_id"], "text": "As you like"});
    let draft = fixture.call("POST", &drafts, Some(body)).await.expect(201);
    assert_eq!(draft["needs_approval"], true);
    assert_eq!(draft["email_id"], json!(null));
    assert_eq!(claim(&fixture, &inbox).await["claim_id"], json!(null));
    let send = format!("/inboxes/{inbox}/drafts/{}/send", id(&draft));
    fixture.call("POST", &send, None).await.expect(403);
    let session = fixture.test.session_token();
    let environment = fixture.test.development.to_string();
    let headers = [
        ("authorization", format!("Bearer {session}")),
        ("x-org-id", fixture.test.org_id.to_string()),
        ("x-environment-id", environment),
    ];
    let headers: Vec<(&str, &str)> = headers
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect();
    let sent = fixture
        .test
        .call_with(&fixture.router, "POST", &send, None, &headers)
        .await
        .expect(200);
    let message = fixture.sent(&id(&sent)).await;
    assert_eq!(message["to"], json!(["ada@example.org"]));
    assert_eq!(message["headers"]["In-Reply-To"], "<2@a>");
}

#[tokio::test]
async fn replies_go_out_alone_only_when_allowed_and_never_to_robots() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let settings = json!({"actions": ["draft_reply"], "auto_send": true});
    fixture
        .call("PATCH", &format!("/inboxes/{inbox}/agent"), Some(settings))
        .await
        .expect(200);
    for (from, message_id, extra, automatic) in [
        ("ada@example.org", "1@a", "", false),
        (
            "robot@example.org",
            "1@r",
            "Auto-Submitted: auto-replied\n",
            true,
        ),
    ] {
        let raw = letter(from, "Refund", message_id, extra, "Hello");
        fixture.receive(from, "support@example.com", &raw).await;
        let claimed = claim(&fixture, &inbox).await;
        let body = json!({"claim_id": claimed["claim_id"], "text": "Hi"});
        let draft = fixture
            .call(
                "POST",
                &format!("/inboxes/{inbox}/agent/drafts"),
                Some(body),
            )
            .await
            .expect(201);
        assert_eq!(draft["needs_approval"], automatic, "{draft}");
        if !automatic {
            let message = fixture.sent(draft["email_id"].as_str().unwrap()).await;
            assert_eq!(message["headers"]["Auto-Submitted"], "auto-replied");
        }
    }
    assert_eq!(fixture.count("select count(*) from messages").await, 1);
}

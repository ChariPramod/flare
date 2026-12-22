use crate::support::{Fixture, id, ids, letter};
use flare_core::testing::TestResponse;
use serde_json::{Value, json};

const SUPPORT: &str = "support@example.com";
const ADA: &str = "ada@example.org";
const EVERYTHING: [&str; 6] = [
    "draft_reply",
    "add_labels",
    "assign_thread",
    "mark_as_spam",
    "archive",
    "move_to_trash",
];

struct Desk {
    fixture: Fixture,
    inbox: String,
    label: String,
    program: String,
}

impl Desk {
    async fn new(settings: Value) -> Self {
        let fixture = Fixture::new().await;
        let inbox = fixture.inbox(SUPPORT).await;
        let label = json!({"name": "Billing", "color": "#F76B15"});
        let label = fixture
            .call("POST", &format!("/inboxes/{inbox}/labels"), Some(label))
            .await
            .expect(201);
        let tenant = fixture.test.tenant();
        let (_, program) = fixture.test.create_key(tenant, "full_access", None).await;
        let desk = Self {
            fixture,
            inbox,
            label: id(&label),
            program,
        };
        desk.set(settings).await;
        desk
    }

    async fn set(&self, settings: Value) {
        let path = format!("/inboxes/{}/agent", self.inbox);
        self.fixture
            .call("PATCH", &path, Some(settings))
            .await
            .expect(200);
    }

    async fn letter(&self, subject: &str, message_id: &str) -> String {
        let raw = letter(ADA, subject, message_id, "", "Hello");
        self.fixture.receive(ADA, SUPPORT, &raw).await
    }

    async fn claim(&self) -> Value {
        let path = format!("/inboxes/{}/agent/claim", self.inbox);
        self.fixture
            .call_as(&self.program, "POST", &path, None)
            .await
            .expect(200)
    }

    async fn hand_in(&self, claimed: &Value, mut body: Value) -> TestResponse {
        body["claim_id"] = claimed["claim_id"].clone();
        let path = format!("/inboxes/{}/agent/drafts", self.inbox);
        self.fixture
            .call_as(&self.program, "POST", &path, Some(body))
            .await
    }

    fn thread(&self, claimed: &Value) -> String {
        format!("/inboxes/{}/threads/{}", self.inbox, id(&claimed["thread"]))
    }
}

#[tokio::test]
async fn an_answer_and_its_actions_arrive_together() {
    let desk = Desk::new(
        json!({"actions": EVERYTHING, "instructions": "Be kind", "tone": "concise_casual"}),
    )
    .await;
    let nothing = desk.claim().await;
    assert_eq!(nothing["instructions"], Value::Null);
    desk.letter("Refund", "1@a").await;
    let claimed = desk.claim().await;
    assert_eq!(claimed["instructions"], "Be kind");
    assert_eq!(claimed["tone"], "concise_casual");
    assert_eq!(claimed["actions"].as_array().unwrap().len(), 6);
    let body = json!({
        "text": "Refunded", "labels": [desk.label], "assignee": "owner@example.com", "folder": "archive",
    });
    let done = desk.hand_in(&claimed, body).await.expect(201);
    assert_eq!(done["needs_approval"], true);
    assert_eq!(done["thread"]["folder"], "archive");
    assert_eq!(done["thread"]["labels"][0]["name"], "Billing");
    assert_eq!(done["thread"]["assignee"]["email"], "owner@example.com");
    for kind in [
        "inbox.thread.folder.updated",
        "inbox.thread.labels.updated",
        "inbox.thread.assigned",
        "inbox.draft.created",
    ] {
        let events = desk.fixture.events(kind).await;
        assert_eq!(events.len(), 1, "{kind}");
        assert_eq!(events[0]["source"], "agent", "{kind}");
    }
}

#[tokio::test]
async fn actions_work_without_a_text_and_only_once() {
    let desk = Desk::new(json!({"actions": EVERYTHING, "include_read": true})).await;
    for (index, folder) in ["spam", "trash"].into_iter().enumerate() {
        desk.letter(folder, &format!("{index}@a")).await;
        let claimed = desk.claim().await;
        let done = desk.hand_in(&claimed, json!({"folder": folder})).await;
        let done = done.expect(200);
        assert_eq!(done["id"], Value::Null);
        assert_eq!(done["needs_approval"], false);
        assert_eq!(done["thread"]["folder"], folder);
    }
    desk.letter("Price", "9@a").await;
    let claimed = desk.claim().await;
    desk.hand_in(&claimed, json!({"labels": [desk.label]}))
        .await
        .expect(200);
    assert_eq!(desk.claim().await["claim_id"], Value::Null);
    let raw = letter(ADA, "Re: Price", "10@a", "In-Reply-To: <9@a>\n", "Hello?");
    desk.fixture.receive(ADA, SUPPORT, &raw).await;
    assert_eq!(desk.claim().await["email"]["reply_text"], "Hello?");
}

#[tokio::test]
async fn an_action_that_is_not_ticked_is_refused_with_its_name() {
    let desk = Desk::new(json!({"actions": ["draft_reply"]})).await;
    desk.letter("Refund", "1@a").await;
    let claimed = desk.claim().await;
    for (setting, action) in [
        ("add_labels", json!({"labels": [desk.label]})),
        ("assign_thread", json!({"assignee": "owner@example.com"})),
        ("archive", json!({"folder": "archive"})),
        ("mark_as_spam", json!({"folder": "spam"})),
        ("move_to_trash", json!({"folder": "trash"})),
    ] {
        for text in [None, Some("Done")] {
            let mut body = action.clone();
            body["text"] = json!(text);
            let refused = desk.hand_in(&claimed, body).await;
            let refused = refused.expect(403);
            assert_eq!(refused["name"], "agent_action_disabled");
            assert!(
                refused["message"].as_str().unwrap().contains(setting),
                "{refused}"
            );
        }
    }
    assert_eq!(
        desk.fixture
            .count("select count(*) from inbox_drafts")
            .await,
        0
    );
    desk.set(json!({"actions": ["archive"]})).await;
    let refused = desk.hand_in(&claimed, json!({"text": "Done"})).await;
    let refused = refused.expect(403);
    assert!(refused["hint"].as_str().unwrap().contains("draft_reply"));
    desk.hand_in(&claimed, json!({"folder": "archive"}))
        .await
        .expect(200);
}

#[tokio::test]
async fn wrong_hand_ins_change_nothing() {
    let desk = Desk::new(json!({"actions": EVERYTHING})).await;
    desk.letter("Refund", "1@a").await;
    let claimed = desk.claim().await;
    let stranger = uuid::Uuid::new_v4();
    for (body, status) in [
        (json!({}), 422),
        (json!({"text": " "}), 422),
        (json!({"folder": "inbox"}), 422),
        (json!({"labels": []}), 422),
        (json!({"labels": ["x"]}), 422),
        (json!({"subject": "Hi", "folder": "archive"}), 422),
        (
            json!({"attachments": [{"filename": "a.txt", "content": "aGk="}], "folder": "archive"}),
            422,
        ),
        (
            json!({"text": "a", "folder": "archive", "labels": [stranger]}),
            404,
        ),
        (
            json!({"text": "a", "labels": [desk.label], "assignee": "nobody@example.com"}),
            422,
        ),
    ] {
        desk.hand_in(&claimed, body).await.expect(status);
    }
    let count = |sql| desk.fixture.count(sql);
    assert_eq!(count("select count(*) from inbox_drafts").await, 0);
    assert_eq!(count("select count(*) from inbox_thread_labels").await, 0);
    let path = format!("/inboxes/{}/agent/drafts", desk.inbox);
    let body = json!({"claim_id": claimed["claim_id"], "folder": "archive"});
    desk.fixture
        .call_with_role("viewer", "POST", &path, Some(body))
        .await
        .expect(403);
    desk.hand_in(&claimed, json!({"folder": "archive"}))
        .await
        .expect(200);
}

#[tokio::test]
async fn what_a_person_did_since_the_claim_stays() {
    let changes = [
        ("PATCH", "", json!({"folder": "archive"})),
        ("PATCH", "", json!({"assignee": "owner@example.com"})),
        ("DELETE", "", Value::Null),
        ("POST", "/labels", Value::Null),
        ("POST", "/reply", json!({"text": "I am on it"})),
    ];
    for (method, end, body) in changes {
        let desk = Desk::new(json!({"actions": EVERYTHING, "auto_send": true})).await;
        let email = desk.letter("Refund", "1@a").await;
        let claimed = desk.claim().await;
        let thread = desk.thread(&claimed);
        let (path, body) = match end {
            "/labels" => (
                format!("{thread}/labels"),
                Some(json!({"labels": [desk.label]})),
            ),
            "/reply" => (format!("{thread}/emails/{email}/reply"), Some(body)),
            _ => (thread.clone(), Some(body).filter(|body| !body.is_null())),
        };
        desk.fixture.call(method, &path, body).await.expect(200);
        let before = desk.fixture.get(&thread).await;
        let act = json!({"text": "Done", "folder": "spam"});
        let refused = desk.hand_in(&claimed, act).await.expect(409);
        assert_eq!(refused["name"], "thread_changed", "{path}");
        assert_eq!(desk.fixture.get(&thread).await, before);
        let sent = desk.fixture.count("select count(*) from messages").await;
        let held = desk.hand_in(&claimed, json!({"text": "Done"})).await;
        assert_eq!(held.expect(201)["needs_approval"], true);
        assert_eq!(
            desk.fixture.count("select count(*) from messages").await,
            sent
        );
    }
    let desk = Desk::new(json!({"actions": EVERYTHING})).await;
    desk.letter("Refund", "1@a").await;
    let claimed = desk.claim().await;
    let read = json!({"read": true, "folder": "inbox"});
    desk.fixture
        .call("PATCH", &desk.thread(&claimed), Some(read))
        .await
        .expect(200);
    desk.hand_in(&claimed, json!({"folder": "archive"}))
        .await
        .expect(200);
}

#[tokio::test]
async fn mail_a_person_read_is_handed_over_only_when_asked() {
    let desk = Desk::new(json!({"actions": EVERYTHING})).await;
    let settings = format!("/inboxes/{}/agent", desk.inbox);
    assert_eq!(desk.fixture.get(&settings).await["include_read"], false);
    let email = desk.letter("Refund", "1@a").await;
    let path = format!("/inboxes/{}/threads", desk.inbox);
    let thread = ids(&desk.fixture.get(&path).await)[0].to_owned();
    let thread = format!("{path}/{thread}");
    desk.fixture
        .call("PATCH", &thread, Some(json!({"read": true})))
        .await
        .expect(200);
    assert_eq!(desk.claim().await["claim_id"], Value::Null);
    desk.fixture
        .call("PATCH", &settings, Some(json!({"include_read": "yes"})))
        .await
        .expect(422);
    desk.set(json!({"include_read": true})).await;
    assert_eq!(desk.fixture.get(&settings).await["include_read"], true);
    let claimed = desk.claim().await;
    assert_eq!(claimed["email"]["id"], email);
    let draft = desk.hand_in(&claimed, json!({"text": "Done"})).await;
    let draft = id(&draft.expect(201));
    let draft = format!("/inboxes/{}/drafts/{draft}", desk.inbox);
    desk.fixture.call("DELETE", &draft, None).await.expect(200);
    assert_eq!(desk.claim().await["claim_id"], Value::Null);
    let raw = letter(ADA, "Re: Refund", "2@a", "In-Reply-To: <1@a>\n", "And?");
    let next = desk.fixture.receive(ADA, SUPPORT, &raw).await;
    let reply = format!("{thread}/emails/{next}/reply");
    desk.fixture
        .call("POST", &reply, Some(json!({"text": "Done"})))
        .await
        .expect(200);
    assert_eq!(desk.claim().await["claim_id"], Value::Null);
}

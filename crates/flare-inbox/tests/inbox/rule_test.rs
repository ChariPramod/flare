use crate::support::{Fixture, id, letter};
use serde_json::{Value, json};
use uuid::Uuid;

async fn rule(fixture: &Fixture, body: Value) -> String {
    let created = fixture
        .call("POST", "/emails/receiving/rules", Some(body))
        .await
        .expect(201);
    format!("/emails/receiving/rules/{}/test", id(&created))
}

async fn forwarding(fixture: &Fixture) -> String {
    let forward = json!({"from": "fwd@example.com", "to": ["ops@partner.org"]});
    rule(
        fixture,
        json!({"recipient": "support@example.com", "forward": forward}),
    )
    .await
}

fn matched(result: &Value) -> Vec<bool> {
    let conditions = result["conditions"].as_array().unwrap();
    conditions
        .iter()
        .map(|condition| condition["matched"].as_bool().unwrap())
        .collect()
}

#[tokio::test]
async fn a_rule_is_tried_on_a_pasted_message_without_forwarding() {
    let fixture = Fixture::new().await;
    let path = forwarding(&fixture).await;
    let raw = letter("ada@example.org", "Refund", "<1@a>", "", "Hello");
    let try_with = async |body: Value| fixture.call("POST", &path, Some(body)).await.expect(200);
    let good = try_with(json!({"raw": raw, "to": "support+7@example.com"})).await;
    assert_eq!(good["object"], "receiving_rule_test");
    assert_eq!(
        (&good["matched"], matched(&good)),
        (&json!(true), vec![true; 3])
    );
    assert_eq!(good["conditions"][0]["expected"], "support@example.com");
    assert_eq!(good["conditions"][0]["found"], "support+7@example.com");
    assert_eq!(good["rule"]["forward"]["to"], json!(["ops@partner.org"]));
    let other = try_with(json!({"raw": raw, "to": "sales@example.com"})).await;
    assert_eq!(
        (&other["matched"], matched(&other)),
        (&json!(false), vec![false, true, true])
    );
    let automatic = format!("Auto-Submitted: auto-replied\r\n{raw}");
    let automatic = try_with(json!({"raw": automatic, "to": "support@example.com"})).await;
    assert_eq!(matched(&automatic), [true, true, false]);
    assert_eq!(automatic["conditions"][2]["found"], "automatic message");

    fixture
        .call(
            "PATCH",
            path.trim_end_matches("/test"),
            Some(json!({"enabled": false})),
        )
        .await
        .expect(200);
    let disabled = try_with(json!({"raw": raw, "to": "support@example.com"})).await;
    assert_eq!(matched(&disabled), [true, false, true]);
    fixture.run_jobs().await;
    for table in [
        "select count(*) from inbound_messages",
        "select count(*) from inbound_forwards",
        "select count(*) from messages",
    ] {
        assert_eq!(fixture.count(table).await, 0);
    }
}

#[tokio::test]
async fn a_rule_is_tried_on_a_stored_message() {
    let fixture = Fixture::new().await;
    let raw = letter("ada@example.org", "Refund", "<1@a>", "", "Hello");
    let email = fixture
        .receive("ada@example.org", "help@example.com", &raw)
        .await;
    let path = forwarding(&fixture).await;
    let result = fixture
        .call("POST", &path, Some(json!({"email_id": email})))
        .await
        .expect(200);
    assert_eq!(result["to"], "help@example.com");
    assert_eq!(matched(&result), [false, true, true]);
    let inbox = fixture.inbox("desk@example.com").await;
    let everything = rule(
        &fixture,
        json!({"recipient": "*@example.com", "inbox_id": inbox}),
    )
    .await;
    let result = fixture
        .call("POST", &everything, Some(json!({"email_id": email})))
        .await
        .expect(200);
    assert_eq!(
        (&result["matched"], matched(&result)),
        (&json!(true), vec![true; 2])
    );
}

#[tokio::test]
async fn bad_foreign_and_viewer_requests_are_refused() {
    let fixture = Fixture::new().await;
    let path = forwarding(&fixture).await;
    for body in [
        json!({}),
        json!({"raw": ""}),
        json!({"raw": "Subject: no recipient\r\n\r\nx"}),
        json!({"raw": "To: a@example.com\r\n\r\nx", "to": "nobody"}),
        json!({"raw": "x", "email_id": Uuid::new_v4()}),
        json!({"email_id": Uuid::new_v4(), "to": "a@example.com"}),
        json!({"raw": "To: a@example.com\r\n\r\nx", "forward": true}),
    ] {
        let answer = fixture.call("POST", &path, Some(body.clone())).await;
        assert_eq!(answer.status, 422, "{body}");
    }
    let missing = json!({"email_id": Uuid::new_v4()});
    let answer = fixture.call("POST", &path, Some(missing)).await;
    assert_eq!(answer.status, 404);
    let body = json!({"raw": "To: support@example.com\r\n\r\nx"});
    let tenant = fixture.second_organization().await;
    let (_, stranger) = fixture.test.create_key(tenant, "full_access", None).await;
    let foreign = fixture
        .call_as(&stranger, "POST", &path, Some(body.clone()))
        .await;
    assert_eq!(foreign.status, 404);
    let (_, sending) = fixture
        .test
        .create_key(fixture.test.tenant(), "sending_access", None)
        .await;
    let refused = fixture.call_as(&sending, "POST", &path, Some(body)).await;
    assert!([401, 403].contains(&refused.status.as_u16()));
}

use crate::support::{Audience, emails, id};
use serde_json::{Value, json};
use std::time::{Duration, Instant};

const PATH: &str = "/contacts/batch";

#[tokio::test]
async fn one_bad_row_does_not_stop_the_others() {
    let app = Audience::new().await;
    app.define("seats", "number").await;
    let news = app.segment("News").await;
    let bob = app
        .contact("bob@example.org", json!({"first_name": "Bob"}))
        .await;
    let rows = json!([
        {"email": "Ada@Example.org", "first_name": "Ada", "properties": {"seats": 3}, "segments": [{"id": news}]},
        {"email": "not an address"},
        {"email": "bob@example.org", "last_name": "Stone"},
        {"email": "cid@example.org", "properties": {"seats": "many"}},
        {"email": "dee@example.org", "segments": [{"id": uuid::Uuid::new_v4()}]},
        {"email": "eve@example.org", "first_name": "a\u{0}b"},
        "text",
        {"email": "ada@example.org", "last_name": "Lovelace"},
    ]);
    let answer = app.request("POST", PATH, Some(rows), 200).await;
    assert_eq!(answer["object"], "contact_batch");
    assert_eq!(
        (&answer["created"], &answer["updated"], &answer["failed"]),
        (&json!(1), &json!(2), &json!(5))
    );
    let data = answer["data"].as_array().unwrap();
    let states: Vec<&str> = data
        .iter()
        .map(|row| row["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        states,
        [
            "created", "failed", "updated", "failed", "failed", "failed", "failed", "updated"
        ]
    );
    for (index, row) in data.iter().enumerate() {
        assert_eq!(row["index"], index);
        assert_eq!(row["error"]["message"].is_string(), row["id"].is_null());
    }
    assert_eq!(id(&data[2]), bob);
    assert_eq!(data[0]["id"], data[7]["id"]);
    assert_eq!(
        emails(&app.get("/contacts").await),
        ["ada@example.org", "bob@example.org"]
    );
    let ada = app.get("/contacts/ada@example.org").await;
    assert_eq!(
        (&ada["first_name"], &ada["last_name"]),
        (&json!("Ada"), &json!("Lovelace"))
    );
    let bob = app.get("/contacts/bob@example.org").await;
    assert_eq!(
        (&bob["first_name"], &bob["last_name"]),
        (&json!("Bob"), &json!("Stone"))
    );
    let members = app.get(&format!("/segments/{news}/contacts")).await;
    assert_eq!(emails(&members), ["ada@example.org"]);
    assert_eq!(app.events("contact.created").await.len(), 2);
    assert_eq!(app.events("contact.updated").await.len(), 1);
}

#[tokio::test]
async fn a_repeated_batch_answers_the_same_without_new_events() {
    let app = Audience::new().await;
    let rows = json!([{"email": "ada@example.org"}, {"email": "nope"}]);
    let headers = [("idempotency-key", "batch-1")];
    let mut answers = Vec::new();
    for _ in 0..2 {
        let response = app
            .call_with(&app.router, "POST", PATH, Some(rows.clone()), &headers)
            .await;
        assert_eq!(response.status.as_u16(), 200);
        answers.push(response.json);
    }
    assert_eq!(answers[0], answers[1]);
    assert_eq!(app.events("contact.created").await.len(), 1);
    let other = json!([{"email": "bob@example.org"}]);
    let response = app
        .call_with(&app.router, "POST", PATH, Some(other), &headers)
        .await;
    assert_eq!(response.status.as_u16(), 409);
}

#[tokio::test]
async fn a_batch_has_limits_and_needs_write_access() {
    let app = Audience::new().await;
    let one = json!([{"email": "ada@example.org"}]);
    let rows: Vec<Value> = (0..1001)
        .map(|n| json!({"email": format!("p{n}@example.org")}))
        .collect();
    for body in [json!([]), json!({"contacts": []}), json!(rows)] {
        app.request("POST", PATH, Some(body), 422).await;
    }
    let viewer = app.viewer().await;
    let status = app.status_with(&viewer, "POST", PATH, Some(one.clone()));
    assert_eq!(status.await, 403);
    let stranger = app.stranger().await;
    let status = app.status_with(&stranger, "POST", PATH, Some(one));
    assert_eq!(status.await, 200);
    assert_eq!(emails(&app.get("/contacts").await), [""; 0]);
}

#[tokio::test]
async fn a_full_batch_is_quick() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let rows: Vec<Value> = (0..1000)
        .map(|n| json!({"email": format!("p{n}@example.org"), "first_name": "P", "segments": [{"id": news}]}))
        .collect();
    let started = Instant::now();
    let answer = app.request("POST", PATH, Some(json!(rows)), 200).await;
    assert_eq!(answer["created"], 1000);
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "{:?}",
        started.elapsed()
    );
}

use crate::support::Audience;
use axum::{body::Body, http::Request};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

async fn download(app: &Audience, query: &str) -> (String, String) {
    let request = Request::get(format!("/contacts/export{query}"))
        .header("authorization", format!("Bearer {}", app.key))
        .body(Body::empty())
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status().as_u16(), 200, "{query}");
    let kind = response.headers()["content-type"].to_str().unwrap();
    let kind = kind.to_owned();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (kind, String::from_utf8(bytes.to_vec()).unwrap())
}

async fn two(app: &Audience) {
    app.define("seats", "number").await;
    app.contact(
        "ada@example.org",
        json!({"first_name": "=1+1", "last_name": "Love\"lace", "properties": {"seats": -3}}),
    )
    .await;
    app.contact("bob@example.org", json!({"unsubscribed": true}))
        .await;
}

#[tokio::test]
async fn an_export_holds_the_chosen_columns() {
    let app = Audience::new().await;
    two(&app).await;
    let (kind, text) = download(
        &app,
        "?sort=email&columns=email,first_name,last_name,properties.seats,unsubscribed",
    )
    .await;
    assert_eq!(kind, "text/csv; charset=utf-8");
    assert_eq!(
        text,
        "\"email\",\"first_name\",\"last_name\",\"properties.seats\",\"unsubscribed\"\r\n\
         \"ada@example.org\",\"'=1+1\",\"Love\"\"lace\",\"-3\",\"false\"\r\n\
         \"bob@example.org\",\"\",\"\",\"\",\"true\""
    );
    let (kind, text) = download(&app, "?format=jsonl&sort=email").await;
    assert_eq!(kind, "application/x-ndjson");
    let lines: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0]["first_name"], "=1+1");
    assert_eq!(lines[0]["properties.seats"], -3);
    assert_eq!(lines[1]["unsubscribed"], true);
    assert_eq!(lines[1]["properties.seats"], Value::Null);
    let (_, text) = download(&app, "?columns=email&unsubscribed=true").await;
    assert_eq!(text, "\"email\"\r\n\"bob@example.org\"");
    let (_, text) = download(&app, "?format=jsonl&email=none@example.org").await;
    assert_eq!(text, "");
}

#[tokio::test]
async fn a_long_export_holds_everyone_once() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.crowd(news, 2500).await;
    for query in ["?columns=email", "?columns=email&sort=email&order=desc"] {
        let (_, text) = download(&app, query).await;
        let mut lines: Vec<&str> = text.split("\r\n").skip(1).collect();
        assert_eq!(lines.len(), 2500);
        lines.sort_unstable();
        lines.dedup();
        assert_eq!(lines.len(), 2500);
    }
}

#[tokio::test]
async fn a_doubtful_export_is_refused() {
    let app = Audience::new().await;
    two(&app).await;
    for query in [
        "?format=xlsx",
        "?columns=password",
        "?columns=properties.unknown",
        "?columns=,",
        "?subscribed=true",
        "?sort=name",
    ] {
        app.request("GET", &format!("/contacts/export{query}"), None, 422)
            .await;
    }
    let stranger = app.stranger().await;
    let headers = [("authorization", format!("Bearer {stranger}"))];
    let headers = [(headers[0].0, headers[0].1.as_str())];
    let response = app
        .call_with(
            &app.router,
            "GET",
            "/contacts/export?columns=email",
            None,
            &headers,
        )
        .await;
    assert_eq!(response.bytes, b"\"email\"".as_slice());
}

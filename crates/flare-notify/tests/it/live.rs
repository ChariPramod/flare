use crate::support::{Fixture, in_app};
use axum::{
    body::BodyDataStream,
    http::{Request, StatusCode},
};
use futures::StreamExt;
use serde_json::{Value, json};
use std::time::Duration;
use tower::ServiceExt;

struct Listener {
    body: BodyDataStream,
    text: String,
}

impl Listener {
    async fn open(app: &Fixture, token: &str, last: Option<&str>) -> Result<Self, StatusCode> {
        let mut request = Request::get(format!("/inbox/stream?token={token}"));
        if let Some(last) = last {
            request = request.header("last-event-id", last);
        }
        let request = request.body(axum::body::Body::empty()).unwrap();
        let response = app.public.clone().oneshot(request).await.unwrap();
        if response.status() != 200 {
            return Err(response.status());
        }
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        Ok(Self {
            body: response.into_body().into_data_stream(),
            text: String::new(),
        })
    }

    async fn next(&mut self) -> (String, String, Value) {
        loop {
            if let Some(end) = self.text.find("\n\n") {
                let frame: String = self.text.drain(..end + 2).collect();
                let field = |name: &str| {
                    frame
                        .lines()
                        .find_map(|line| line.strip_prefix(&format!("{name}: ")))
                        .unwrap_or_default()
                        .to_owned()
                };
                if frame.contains("event: ") {
                    let data = serde_json::from_str(&field("data")).unwrap();
                    return (field("event"), field("id"), data);
                }
                continue;
            }
            let chunk = tokio::time::timeout(Duration::from_secs(20), self.body.next())
                .await
                .unwrap()
                .unwrap()
                .unwrap();
            self.text.push_str(std::str::from_utf8(&chunk).unwrap());
        }
    }
}

#[tokio::test]
async fn the_stream_tells_about_new_and_changed_notifications() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.workflow("news", vec![in_app("bell", "{{payload.n}}")])
        .await;
    let token = app.inbox_token("ada").await;
    let mut listener = Listener::open(&app, &token, None).await.unwrap();
    let (event, _, data) = listener.next().await;
    assert_eq!(
        (event.as_str(), &data["unread"]),
        ("unread_count", &json!(0))
    );
    app.trigger("news", json!(["grace", "ada"]), json!({"n": 1}))
        .await;
    app.settle().await;
    let (event, first, data) = listener.next().await;
    assert_eq!(
        (event.as_str(), &data["body"]),
        ("notification", &json!("1"))
    );
    assert_eq!(listener.next().await.2["unread"], 1);
    let path = format!("/inbox/notifications/{}", data["id"].as_str().unwrap());
    app.inbox(&token, "PATCH", &path, json!({"read": true}))
        .await
        .expect(200);
    assert_eq!(listener.next().await.2["read"], true);
    assert_eq!(listener.next().await.2["unread"], 0);
    drop(listener);
    app.trigger("news", json!("ada"), json!({"n": 2})).await;
    app.settle().await;
    let mut back = Listener::open(&app, &token, Some(&first)).await.unwrap();
    let bodies = [
        back.next().await.2["body"].clone(),
        back.next().await.2["body"].clone(),
    ];
    assert_eq!(bodies, ["1", "2"]);
}

#[tokio::test]
async fn the_stream_ends_when_the_subscriber_is_deleted() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let token = app.inbox_token("ada").await;
    let mut listener = Listener::open(&app, &token, None).await.unwrap();
    listener.next().await;
    app.request("DELETE", "/subscribers/ada", Value::Null)
        .await
        .expect(200);
    let end = tokio::time::timeout(Duration::from_secs(20), listener.body.next());
    assert!(end.await.unwrap().is_none());
    assert_eq!(Listener::open(&app, &token, None).await.err().unwrap(), 401);
}

#[tokio::test]
async fn a_subscriber_has_a_limited_number_of_streams() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let token = app.inbox_token("ada").await;
    let mut open = Vec::new();
    for _ in 0..10 {
        open.push(Listener::open(&app, &token, None).await.unwrap());
    }
    assert_eq!(Listener::open(&app, &token, None).await.err().unwrap(), 429);
    open.pop();
    assert!(Listener::open(&app, &token, None).await.is_ok());
    assert_eq!(Listener::open(&app, "nope", None).await.err().unwrap(), 401);
}

use crate::support::Bench;
use axum::body::{Body, BodyDataStream};
use futures::StreamExt;
use serde_json::{Value, json};
use std::time::Duration;
use tower::ServiceExt;

struct Live(BodyDataStream, String);

impl Live {
    async fn open(bench: &Bench, path: &str, resume: Option<&str>) -> Self {
        let mut request = axum::http::Request::get(path)
            .header("authorization", format!("Bearer {}", bench.test.key));
        if let Some(id) = resume {
            request = request.header("last-event-id", id);
        }
        let request = request.body(Body::empty()).unwrap();
        let response = bench.api.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.headers()["content-type"], "text/event-stream");
        Self(response.into_body().into_data_stream(), String::new())
    }

    async fn next(&mut self) -> Value {
        let next = async {
            loop {
                if let Some((frame, rest)) = self.1.split_once("\n\n") {
                    let data = frame.lines().find_map(|line| line.strip_prefix("data: "));
                    let event = data.map(|data| serde_json::from_str::<Value>(data).unwrap());
                    let rest = rest.to_owned();
                    self.1 = rest;
                    if let Some(event) = event {
                        return event;
                    }
                    continue;
                }
                let bytes = self.0.next().await.unwrap().unwrap();
                self.1.push_str(std::str::from_utf8(&bytes).unwrap());
            }
        };
        tokio::time::timeout(Duration::from_secs(10), next)
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn the_stream_shows_only_the_tenants_new_events_and_resumes() {
    let bench = Bench::new(&[]).await;
    bench.emit("contact.created", json!({"n": 0})).await;
    let mut live = Live::open(&bench, "/stream?events=contact.*", None).await;
    bench
        .emit_as(bench.other(), "contact.created", json!({"n": -1}))
        .await;
    bench.emit("domain.created", json!({"n": -2})).await;
    let mut late = bench.test.app.tenant(bench.test.tenant()).await.unwrap();
    flare_core::outbox::emit(
        &mut late,
        bench.test.tenant(),
        "contact.updated",
        json!({"n": 2}),
    )
    .await
    .unwrap();
    let first = bench.emit("contact.created", json!({"n": 1})).await;
    assert_eq!(live.next().await["data"]["n"], 1);
    late.commit().await.unwrap();
    bench.test.app.events_ready.notify_waiters();
    assert_eq!(live.next().await["data"]["n"], 2);
    drop(live);

    bench.emit("contact.deleted", json!({"n": 3})).await;
    bench.emit("contact.deleted", json!({"n": 4})).await;
    let mut resumed = Live::open(&bench, "/stream?types=contact.*", Some(&first.to_string())).await;
    assert_eq!(resumed.next().await["data"]["n"], 3);
    let event = resumed.next().await;
    assert_eq!(
        (&event["type"], &event["data"]["n"]),
        (&json!("contact.deleted"), &json!(4))
    );
}

#[tokio::test]
async fn activity_lists_enriched_events() {
    let bench = Bench::new(&[]).await;
    let email = bench.send(json!({})).await;
    bench.emit("contact.created", json!({})).await;
    bench
        .emit_as(bench.other(), "contact.created", json!({}))
        .await;
    let all = bench.get("/activity").await;
    assert_eq!(all["data"].as_array().unwrap().len(), 2);
    let found = bench
        .get(&format!("/activity?types=email.*&email_id={email}"))
        .await;
    assert_eq!(found["data"].as_array().unwrap().len(), 1);
    assert_eq!(found["data"][0]["type"], "email.queued");
    assert_eq!(found["data"][0]["data"]["subject"], "Receipt");
    let page = bench.get("/activity?limit=1").await;
    assert_eq!(page["has_more"], true);
    let last = page["data"][0]["id"].as_str().unwrap();
    let rest = bench.get(&format!("/activity?after={last}")).await;
    assert_eq!(rest["data"][0]["type"], "email.queued");
    bench
        .fails("GET", "/activity?types=Nope", Value::Null, 422)
        .await;
}

#[tokio::test]
async fn one_environment_cannot_open_endless_streams() {
    let bench = Bench::new(&[]).await;
    let mut open = Vec::new();
    for _ in 0..20 {
        open.push(Live::open(&bench, "/stream", None).await);
    }
    let refused = bench.fails("GET", "/stream", Value::Null, 429).await;
    assert!(refused["hint"].is_string());
    open.pop();
    Live::open(&bench, "/stream", None).await;
}

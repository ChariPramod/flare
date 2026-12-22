use crate::support::{Fixture, in_app};
use serde_json::{Value, json};

#[tokio::test]
async fn a_topic_reaches_the_subscribers_that_fit() {
    let app = Fixture::new().await;
    for id in ["ada", "grace", "linus"] {
        app.subscriber(id).await;
    }
    app.workflow("release", vec![in_app("hello", "New")]).await;
    let topic = app
        .post("/v1/topics", json!({"key": "Releases", "name": "Releases"}))
        .await;
    assert_eq!(topic["key"], "Releases");
    let path = "/v1/topics/Releases/subscriptions";
    let added = app
        .post(path, json!({"subscribers": ["ada", "grace", "ada"]}))
        .await;
    assert_eq!(added, json!({"added": 3}));
    app.post(
        path,
        json!({"subscribers": ["linus"], "context": {"site": "west"}}),
    )
    .await;
    let condition = json!({"==": [{"var": "payload.kind"}, "major"]});
    app.post(
        path,
        json!({"subscribers": ["grace"], "condition": condition}),
    )
    .await;
    assert_eq!(app.get("/v1/topics").await["data"][0]["subscribers"], 3);
    let to = json!([{"type": "Topic", "topicKey": "Releases"}]);
    let minor = app
        .trigger("release", to.clone(), json!({"kind": "minor"}))
        .await;
    assert_eq!(minor["recipients"], 1);
    let major = app
        .trigger("release", to.clone(), json!({"kind": "major"}))
        .await;
    assert_eq!(major["recipients"], 2);
    let west = json!({"name": "release", "to": to, "context": {"site": "west"}});
    assert_eq!(app.post("/v1/events/trigger", west).await["recipients"], 1);
    let removed = app
        .request("DELETE", path, json!({"subscribers": ["ada", "linus"]}))
        .await
        .expect(200);
    assert_eq!(removed, json!({"removed": 1}));
    let unknown = json!([{"type": "Topic", "topicKey": "None"}]);
    let nobody = app.trigger("release", unknown, json!({})).await;
    assert_eq!(
        (nobody["recipients"].clone(), nobody["ids"].clone()),
        (json!(0), json!([]))
    );
}

#[tokio::test]
async fn wrong_topics_and_members_are_refused() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    for (body, status) in [
        (json!({"key": "news", "name": "Again"}), 409),
        (json!({"key": "with space", "name": "x"}), 400),
        (json!({"key": "x", "name": ""}), 400),
        (json!({"key": "x"}), 400),
    ] {
        assert_eq!(
            app.request("POST", "/v1/topics", body.clone()).await.status,
            status,
            "{body}"
        );
    }
    for (method, path, body, status) in [
        (
            "POST",
            "/v1/topics/news/subscriptions",
            json!({"subscribers": []}),
            400,
        ),
        (
            "POST",
            "/v1/topics/news/subscriptions",
            json!({"subscribers": ["nobody"]}),
            400,
        ),
        (
            "POST",
            "/v1/topics/news/subscriptions",
            json!({"subscribers": ["ada"], "condition": {"nope": []}}),
            400,
        ),
        (
            "POST",
            "/v1/topics/none/subscriptions",
            json!({"subscribers": ["ada"]}),
            404,
        ),
        ("DELETE", "/v1/topics/news/subscriptions", json!({}), 400),
        ("DELETE", "/v1/topics/news/subscriptions", Value::Null, 400),
    ] {
        let answer = app.request(method, path, body.clone()).await;
        assert_eq!(
            answer.status, status,
            "{method} {path} {body}: {}",
            answer.json
        );
    }
}

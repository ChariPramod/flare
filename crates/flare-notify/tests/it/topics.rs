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

fn keys(list: &Value) -> Vec<&str> {
    let rows = list["data"].as_array().unwrap();
    rows.iter()
        .map(|row| row["key"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn topics_are_listed_searched_and_paged_with_their_people() {
    let app = Fixture::new().await;
    for id in ["ada", "grace"] {
        app.subscriber(id).await;
    }
    for (key, name) in [
        ("releases", "Product releases"),
        ("beta_users", "Early access"),
        ("empty", "Nobody yet"),
    ] {
        app.post("/v1/topics", json!({"key": key, "name": name}))
            .await;
    }
    let path = "/v1/topics/releases/subscriptions";
    app.post(path, json!({"subscribers": ["ada", "grace"]}))
        .await;
    app.post(
        path,
        json!({"subscribers": ["ada"], "context": {"site": "west"}}),
    )
    .await;
    app.post(
        "/v1/topics/beta_users/subscriptions",
        json!({"subscribers": ["ada"]}),
    )
    .await;
    let all = app.get("/workflow-topics").await;
    assert_eq!(keys(&all), ["empty", "beta_users", "releases"]);
    assert_eq!(all["object"], "list");
    assert_eq!(all["has_more"], false);
    assert!(all.get("total").is_none());
    let people: Vec<&Value> = all["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| &row["subscribers"])
        .collect();
    assert_eq!(people, [&json!(0), &json!(1), &json!(2)]);
    assert_eq!(all["data"][2]["object"], "workflow_topic");
    assert_eq!(all["data"][2]["name"], "Product releases");
    for (search, expected) in [
        ("RELEASES", vec!["releases"]),
        ("early", vec!["beta_users"]),
        ("a_u", vec!["beta_users"]),
        ("%25", vec![]),
        ("%20", vec!["empty", "beta_users", "releases"]),
    ] {
        let path = format!("/workflow-topics?include=total&search={search}");
        let found = app.get(&path).await;
        assert_eq!(keys(&found), expected, "{search}");
        assert_eq!(found["total"], expected.len(), "{search}");
    }
    let first = app.get("/workflow-topics?limit=2&include=total").await;
    assert_eq!(keys(&first), ["empty", "beta_users"]);
    assert_eq!(
        (&first["has_more"], &first["total"]),
        (&json!(true), &json!(3))
    );
    let after = first["data"][1]["id"].as_str().unwrap();
    let next = app.get(&format!("/workflow-topics?after={after}")).await;
    assert_eq!(keys(&next), ["releases"]);
    let before = next["data"][0]["id"].as_str().unwrap();
    let back = app
        .get(&format!("/workflow-topics?limit=1&before={before}"))
        .await;
    assert_eq!(keys(&back), ["beta_users"]);
    let long = format!("search={}", "x".repeat(101));
    for query in [
        "limit=0",
        "after=ada",
        "include=people",
        "search=%00",
        &long,
    ] {
        let path = format!("/workflow-topics?{query}");
        let answer = app.request("GET", &path, Value::Null).await;
        assert_eq!(answer.status, 422, "{query}: {}", answer.json);
    }
    let foreign = app.foreign_key().await;
    let path = format!("/workflow-topics?include=total&after={after}");
    for path in ["/workflow-topics?include=total", &path] {
        let other = app.as_key(&foreign, "GET", path, Value::Null).await;
        let other = other.expect(200);
        assert_eq!((&other["data"], &other["total"]), (&json!([]), &json!(0)));
    }
}

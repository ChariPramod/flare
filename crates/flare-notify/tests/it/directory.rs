use crate::support::{Fixture, delay, in_app, step, text};
use serde_json::{Value, json};

async fn save(app: &Fixture, rows: Value) {
    app.request("POST", "/subscribers/batch", json!({"subscribers": rows}))
        .await
        .expect(200);
}

fn ids(list: &Value) -> Vec<&str> {
    list["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| text(row, "subscriber_id"))
        .collect()
}

#[tokio::test]
async fn people_are_listed_searched_and_paged() {
    let app = Fixture::new().await;
    for row in [
        json!({"subscriber_id": "ada", "first_name": "Ada", "last_name": "Lovelace", "email": "countess@example.org"}),
        json!({"subscriber_id": "grace_h", "first_name": "Grace", "last_name": "Hopper", "phone": "+22501020304"}),
        json!({"subscriber_id": "linus", "first_name": "Linus"}),
    ] {
        save(&app, json!([row])).await;
    }
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    app.post(
        "/v1/topics/news/subscriptions",
        json!({"subscribers": ["ada", "linus"]}),
    )
    .await;
    app.request(
        "PUT",
        "/v1/subscribers/linus/preferences",
        json!({"channels": {"sms": false, "email": true}}),
    )
    .await
    .expect(200);
    let all = app.get("/subscribers").await;
    assert_eq!(ids(&all), ["linus", "grace_h", "ada"]);
    assert_eq!(all["total"], 3);
    assert_eq!(all["has_more"], false);
    let ada = &all["data"][2];
    assert_eq!(ada["object"], "subscriber");
    assert_eq!(ada["last_name"], "Lovelace");
    assert_eq!(ada["phone"], Value::Null);
    assert_eq!(ada["locale"], "en_US");
    for (query, expected) in [
        ("search=GRACE", vec!["grace_h"]),
        ("search=ada%20love", vec!["ada"]),
        ("search=countess@", vec!["ada"]),
        ("search=%2B225", vec!["grace_h"]),
        ("search=e_h", vec!["grace_h"]),
        ("search=%25", vec![]),
        ("search=%20", vec!["linus", "grace_h", "ada"]),
        ("topic=news", vec!["linus", "ada"]),
        ("topic=news&search=lin", vec!["linus"]),
        ("turned_off=sms", vec!["linus"]),
        ("turned_off=email", vec![]),
    ] {
        let found = app.get(&format!("/subscribers?{query}")).await;
        assert_eq!(ids(&found), expected, "{query}");
        assert_eq!(found["total"], expected.len(), "{query}");
    }
    let first = app.get("/subscribers?limit=2").await;
    assert_eq!(
        (
            ids(&first),
            first["has_more"].clone(),
            first["total"].clone()
        ),
        (vec!["linus", "grace_h"], json!(true), json!(3))
    );
    let after = text(&first["data"][1], "id");
    let second = app
        .get(&format!("/subscribers?limit=2&after={after}"))
        .await;
    assert_eq!(ids(&second), ["ada"]);
    let before = text(&second["data"][0], "id");
    let back = app
        .get(&format!("/subscribers?limit=1&before={before}"))
        .await;
    assert_eq!(ids(&back), ["grace_h"]);
    let long = "x".repeat(101);
    for (query, status) in [
        ("limit=0", 422),
        ("after=ada", 422),
        ("turned_off=fax", 422),
        ("search=%00", 422),
        (&format!("search={long}"), 422),
        ("topic=none", 404),
    ] {
        let answer = app
            .request("GET", &format!("/subscribers?{query}"), Value::Null)
            .await;
        assert_eq!(answer.status, status, "{query}: {}", answer.json);
    }
}

#[tokio::test]
async fn one_person_comes_with_their_inbox_runs_and_topics() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let quiet = app.get("/subscribers/ada").await;
    assert_eq!(quiet["unread_count"], 0);
    assert_eq!(quiet["last_run"], Value::Null);
    assert_eq!(quiet["topics"]["data"], json!([]));
    app.workflow("hello", vec![in_app("bell", "Hi")]).await;
    app.workflow("later", vec![delay("wait", 5)]).await;
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    let path = "/v1/topics/news/subscriptions";
    app.post(path, json!({"subscribers": ["ada"]})).await;
    let west =
        json!({"subscribers": ["ada"], "context": {"site": "west"}, "condition": {"==": [1, 1]}});
    app.post(path, west).await;
    app.trigger("hello", json!(["ada", "grace"]), json!({}))
        .await;
    app.settle().await;
    app.trigger("later", json!("ada"), json!({})).await;
    app.settle().await;
    let ada = app.get("/subscribers/ada").await;
    assert_eq!(ada["unread_count"], 1);
    assert_eq!(ada["last_run"]["workflow_id"], "later");
    assert_eq!(ada["topics"]["data"][0]["key"], "news");
    let topics = app.get("/subscribers/ada/topics").await;
    assert_eq!(topics, ada["topics"]);
    assert_eq!(
        topics["data"][0]["subscriptions"],
        json!([{"context": {}, "condition": null}, {"context": {"site": "west"}, "condition": {"==": [1, 1]}}])
    );
    let runs = app.get("/subscribers/ada/runs").await;
    let same = app.get("/workflows/later/runs").await;
    assert_eq!(runs["data"][0], same["data"][0]);
    assert_eq!(runs["data"][1]["workflow_id"], "hello");
    assert_eq!(runs["data"].as_array().unwrap().len(), 2);
    let running = app.get("/subscribers/ada/runs?status=running").await;
    assert_eq!(running["data"].as_array().unwrap().len(), 1);
    let first = app.get("/subscribers/ada/runs?limit=1").await;
    assert_eq!(first["has_more"], true);
    let next = format!(
        "/subscribers/ada/runs?after={}",
        text(&first["data"][0], "id")
    );
    assert_eq!(app.get(&next).await["data"][0]["workflow_id"], "hello");
    for (path, status) in [
        ("/subscribers/none", 404),
        ("/subscribers/none/runs", 404),
        ("/subscribers/none/topics", 404),
        ("/subscribers/a%00b", 422),
        ("/subscribers/ada/runs?status=lost", 422),
        ("/subscribers/ada/topics?limit=101", 422),
    ] {
        let answer = app.request("GET", path, Value::Null).await;
        assert_eq!(answer.status, status, "{path}: {}", answer.json);
    }
}

#[tokio::test]
async fn a_change_touches_only_what_it_names() {
    let app = Fixture::new().await;
    let profile = json!([{"subscriber_id": "ada", "first_name": "Ada", "email": "ada@example.org",
        "timezone": "Africa/Abidjan", "data": {"plan": "gold", "seats": 3}}]);
    save(&app, profile).await;
    let change = |body: Value| app.request("PATCH", "/subscribers/ada", body);
    let before = app.get("/v1/subscribers/ada").await["profile"].clone();
    let same = change(json!({})).await.expect(200);
    assert_eq!(same["first_name"], "Ada");
    assert_eq!(app.get("/v1/subscribers/ada").await["profile"], before);
    let changed = change(json!({"phone": "+15550100", "data": {"seats": null, "team": "ops"}}))
        .await
        .expect(200);
    assert_eq!(changed["phone"], "+15550100");
    assert_eq!(changed["email"], "ada@example.org");
    assert_eq!(changed["data"], json!({"plan": "gold", "team": "ops"}));
    let cleared = change(json!({"email": null, "timezone": null, "data": null}))
        .await
        .expect(200);
    assert_eq!(cleared["email"], Value::Null);
    assert_eq!(cleared["timezone"], "UTC");
    assert_eq!(cleared["data"], json!({}));
    assert_eq!(
        app.get("/v1/subscribers/ada").await["profile"],
        json!({"subscriberId": "ada", "firstName": "Ada", "phone": "+15550100", "locale": "en_US", "timezone": "UTC", "data": {}})
    );
    for (body, word) in [
        (json!({"email": "x"}), "email"),
        (json!({"first_name": "x".repeat(121)}), "first_name"),
        (json!({"locale": "french"}), "locale"),
        (json!({"timezone": "Mars/Base"}), "timezone"),
        (json!({"phone": 7}), "phone"),
        (json!({"data": []}), "data"),
        (json!({"subscriber_id": "eve"}), "subscriber_id"),
    ] {
        let refused = change(body.clone()).await.expect(422);
        assert!(text(&refused, "message").contains(word), "{refused}");
    }
    let nobody = app
        .request("PATCH", "/subscribers/none", json!({"phone": "1"}))
        .await;
    assert_eq!(nobody.status, 404);
}

#[tokio::test]
async fn a_deleted_person_leaves_no_personal_data() {
    let app = Fixture::new().await;
    app.sender().await;
    for id in ["ada", "grace"] {
        app.subscriber(id).await;
    }
    app.post("/v1/topics", json!({"key": "news", "name": "News"}))
        .await;
    app.post(
        "/v1/topics/news/subscriptions",
        json!({"subscribers": ["ada", "grace"]}),
    )
    .await;
    let mail = step(
        "mail",
        "email",
        json!({"subject": "Hi", "body": "<p>Hi</p>"}),
    );
    app.workflow("hello", vec![in_app("bell", "Hi"), mail])
        .await;
    app.workflow("later", vec![delay("wait", 5)]).await;
    app.trigger("hello", json!(["ada", "grace"]), json!({"shared": 1}))
        .await;
    app.trigger("hello", json!("ada"), json!({"secret": "ada@example.org"}))
        .await;
    app.trigger("later", json!(["ada", "grace"]), json!({}))
        .await;
    app.settle().await;
    let token = app.inbox_token("ada").await;
    let feed = "/inbox/notifications";
    app.inbox(&token, "GET", feed, Value::Null)
        .await
        .expect(200);
    let row = text(&app.get("/subscribers/ada").await, "id").to_owned();
    let deleted = app
        .request("DELETE", "/subscribers/ada", Value::Null)
        .await
        .expect(200);
    assert_eq!(
        deleted,
        json!({"object": "subscriber", "id": row, "subscriber_id": "ada", "deleted": true})
    );
    for method in ["GET", "DELETE"] {
        let gone = app.request(method, "/subscribers/ada", Value::Null).await;
        assert_eq!(gone.status, 404);
    }
    let left = app
        .values(
            "select jsonb_build_array(
                (select jsonb_agg(to_jsonb(r) - 'definition') from workflow_runs r),
                (select jsonb_agg(to_jsonb(e)) from workflow_executions e),
                (select jsonb_agg(to_jsonb(s)) from workflow_execution_steps s),
                (select jsonb_agg(to_jsonb(m)) from topic_subscriptions m),
                (select jsonb_agg(to_jsonb(i)) from inbox_items i),
                (select jsonb_agg(to_jsonb(p)) from subscribers p),
                (select jsonb_agg(to_jsonb(a)) from audit_logs a))",
        )
        .await[0]
        .to_string();
    assert!(
        !left.contains("\"ada\"") && !left.contains("ada@"),
        "{left}"
    );
    assert!(left.contains("grace@example.org") && left.contains("shared"));
    let runs = app.runs("hello").await;
    assert_eq!(runs.len(), 3);
    let kept = format!("deleted-{row}");
    assert_eq!(
        runs.iter()
            .filter(|run| run["subscriber_id"] == kept.as_str())
            .count(),
        2
    );
    for run in &runs {
        assert_eq!(app.detail(run).await["status"], "completed");
    }
    let waiting = app.runs("later").await;
    assert_eq!(waiting.len(), 1);
    assert_eq!(waiting[0]["subscriber_id"], "grace");
    assert_eq!(
        app.count("select count(*) from topic_subscriptions").await,
        1
    );
    let audit = app
        .values("select to_jsonb(resource_id) from audit_logs where action = 'subscriber.deleted'")
        .await;
    assert_eq!(audit, [json!(row)]);
    assert_eq!(
        app.inbox(&token, "GET", feed, Value::Null).await.status,
        401
    );
    app.subscriber("ada").await;
    assert_eq!(
        app.inbox(&token, "GET", feed, Value::Null).await.status,
        401
    );
    let fresh = app.inbox_token("ada").await;
    let empty = app.inbox(&fresh, "GET", feed, Value::Null).await;
    assert_eq!(empty.expect(200)["data"], json!([]));
    app.wake().await;
    assert_eq!(app.runs("later").await[0]["status"], "completed");
}

#[tokio::test]
async fn deleting_a_person_ends_the_digest_they_were_in() {
    let app = Fixture::new().await;
    app.subscriber("ada").await;
    let gather = step("gather", "digest", json!({"amount": 5, "unit": "minutes"}));
    app.workflow("comments", vec![gather, in_app("hello", "Hi")])
        .await;
    for _ in 0..3 {
        app.trigger("comments", json!("ada"), json!({"text": "private"}))
            .await;
        app.settle().await;
    }
    assert_eq!(
        app.count("select count(*) from workflow_executions").await,
        3
    );
    app.request("DELETE", "/subscribers/ada", Value::Null)
        .await
        .expect(200);
    assert_eq!(
        app.count("select count(*) from workflow_executions").await,
        0
    );
    let kept = app.values("select payload from workflow_runs").await;
    assert_eq!(kept.len(), 3);
    assert!(!json!(kept).to_string().contains("private"));
    app.wake().await;
    assert_eq!(app.count("select count(*) from inbox_items").await, 0);
}

use crate::support::{Audience, emails, id};
use serde_json::{Value, json};
use uuid::Uuid;

async fn age(app: &Audience, email: &str, days: i32) {
    sqlx::query(
        "update contacts set created_at = now() - make_interval(days => $2) where email = $1",
    )
    .bind(email)
    .bind(days)
    .execute(&app.app.db)
    .await
    .unwrap();
}

fn order(listing: &Value) -> Vec<&str> {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|contact| {
            contact["email"]
                .as_str()
                .unwrap()
                .split('@')
                .next()
                .unwrap()
        })
        .collect()
}

async fn crowd(app: &Audience) -> (Uuid, Uuid, Uuid) {
    app.define("plan", "string").await;
    let news = app.segment("News").await;
    let mut topics = Vec::new();
    for (name, choice) in [("Tips", "opt_in"), ("Offers", "opt_out")] {
        let body = json!({"name": name, "default_subscription": choice});
        topics.push(id(&app.post("/topics", body).await));
    }
    app.contact(
        "ada@example.org",
        json!({"properties": {"plan": "pro"}, "segments": [{"id": news}],
            "topics": [{"id": topics[1], "subscription": "opt_in"}]}),
    )
    .await;
    app.contact(
        "bob_b@example.org",
        json!({"properties": {"plan": "free"}, "topics": [{"id": topics[0], "subscription": "opt_out"}]}),
    )
    .await;
    app.contact(
        "cid@other.org",
        json!({"unsubscribed": true, "segments": [{"id": news}]}),
    )
    .await;
    for (email, days) in [
        ("ada@example.org", 1),
        ("bob_b@example.org", 10),
        ("cid@other.org", 100),
    ] {
        age(app, email, days).await;
    }
    (news, topics[0], topics[1])
}

#[tokio::test]
async fn contacts_are_filtered_and_sorted() {
    let app = Audience::new().await;
    let (news, tips, offers) = crowd(&app).await;
    let day = |days| (chrono::Utc::now() - chrono::Duration::days(days)).format("%Y-%m-%d");
    for (query, expected) in [
        ("email_contains=EXAMPLE".to_owned(), "ada bob_b"),
        ("email_contains=_".to_owned(), "bob_b"),
        ("email_contains=%25".to_owned(), ""),
        (format!("list_id={news}"), "ada cid"),
        (format!("segment_id={news}&unsubscribed=false"), "ada"),
        (format!("topic_id={tips}"), "ada cid"),
        (format!("topic_id={offers}"), "ada"),
        ("properties.plan=pro".to_owned(), "ada"),
        ("unsubscribed=true".to_owned(), "cid"),
        ("status=subscribed".to_owned(), "ada bob_b"),
        (format!("created_after={}", day(20)), "ada bob_b"),
        (
            format!("created_before={}&created_after={}", day(5), day(20)),
            "bob_b",
        ),
        ("sort=email".to_owned(), "ada bob_b cid"),
        ("sort=email&order=desc".to_owned(), "cid bob_b ada"),
        ("order=asc".to_owned(), "cid bob_b ada"),
    ] {
        let found = app.get(&format!("/contacts?{query}")).await;
        assert_eq!(order(&found).join(" "), expected, "{query}");
    }
    for query in [
        "sort=name",
        "order=up",
        "unsubscribed=maybe",
        "status=gone",
        "topic_id=x",
        "created_after=yesterday",
        "email_contains=",
    ] {
        app.request("GET", &format!("/contacts?{query}"), None, 422)
            .await;
    }
    let missing = format!("/contacts?topic_id={}", Uuid::new_v4());
    app.request("GET", &missing, None, 404).await;
    let stranger = app.stranger().await;
    let foreign = format!("/contacts?topic_id={tips}");
    assert_eq!(app.status_with(&stranger, "GET", &foreign, None).await, 404);
}

#[tokio::test]
async fn contacts_are_found_by_their_last_engagement() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 3).await;
    app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    let sent: Vec<(Uuid, String)> =
        sqlx::query_as("select message_id, address from message_recipients order by address")
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    for (message, address) in &sent[..2] {
        app.happened(*message, "opened", address, json!({})).await;
    }
    sqlx::query("update delivery_events set created_at = now() - interval '40 days' where recipient = 'p0@example.org'")
        .execute(&app.app.db)
        .await
        .unwrap();
    let month = (chrono::Utc::now() - chrono::Duration::days(30)).format("%Y-%m-%dT%H:%M:%SZ");
    let recent = app.get(&format!("/contacts?engaged_after={month}")).await;
    assert_eq!(emails(&recent), ["p1@example.org"]);
    let quiet = app.get(&format!("/contacts?engaged_before={month}")).await;
    assert_eq!(emails(&quiet), ["p0@example.org"]);
}

#[tokio::test]
async fn sorted_pages_go_both_ways() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.crowd(news, 7).await;
    for sort in [
        "sort=email",
        "sort=email&order=desc",
        "order=asc",
        "order=desc",
    ] {
        let all = app.get(&format!("/contacts?{sort}")).await;
        let first = app.get(&format!("/contacts?{sort}&limit=3")).await;
        assert_eq!(first["has_more"], true);
        let after = |page: &Value| page["data"][2]["id"].as_str().unwrap().to_owned();
        let second = app
            .get(&format!("/contacts?{sort}&limit=3&after={}", after(&first)))
            .await;
        let third = app
            .get(&format!(
                "/contacts?{sort}&limit=3&after={}",
                after(&second)
            ))
            .await;
        assert_eq!(third["has_more"], false);
        let mut names = order(&first);
        names.extend(order(&second));
        names.extend(order(&third));
        assert_eq!(names, order(&all), "{sort}");
        let back = app
            .get(&format!(
                "/contacts?{sort}&limit=3&before={}",
                third["data"][0]["id"].as_str().unwrap()
            ))
            .await;
        assert_eq!(back["data"], second["data"], "{sort}");
    }
}

#[tokio::test]
async fn a_segment_filter_is_tried_before_it_is_saved() {
    let app = Audience::new().await;
    let (news, _, _) = crowd(&app).await;
    let filter =
        json!({"mode": "all", "rules": [{"field": "properties.plan", "op": "eq", "value": "pro"}]});
    let body = json!({"filter": filter});
    let found = app
        .request("POST", "/segments/preview", Some(body.clone()), 200)
        .await;
    assert_eq!(found["object"], "segment_preview");
    assert_eq!(
        (&found["contact_count"], &found["subscribed_count"]),
        (&json!(1), &json!(1))
    );
    assert_eq!(found["sample"][0]["email"], "ada@example.org");
    let count: i64 = sqlx::query_scalar("select count(*) from contact_lists")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(count, 1);
    for bad in [json!({}), json!({"filter": {"mode": "some", "rules": []}})] {
        app.request("POST", "/segments/preview", Some(bad), 422)
            .await;
    }
    let stranger = app.stranger().await;
    let status = app.status_with(&stranger, "POST", "/segments/preview", Some(body.clone()));
    assert_eq!(status.await, 422);
    app.post(
        "/segments",
        json!({"name": "Pro", "filter": body["filter"]}),
    )
    .await;
    let listed = app.get("/segments").await;
    let counts: Vec<(&str, i64)> = listed["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|segment| {
            (
                segment["name"].as_str().unwrap(),
                segment["contact_count"].as_i64().unwrap(),
            )
        })
        .collect();
    assert_eq!(counts, [("Pro", 1), ("News", 2)]);
    assert_eq!(listed["data"][1]["id"], json!(news));
}

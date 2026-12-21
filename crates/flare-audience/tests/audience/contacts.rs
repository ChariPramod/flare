use crate::support::{Audience, emails, id};
use serde_json::json;

#[tokio::test]
async fn contacts_are_created_updated_and_found_by_id_or_email() {
    let app = Audience::new().await;
    app.post(
        "/contact-properties",
        json!({"key": "plan", "type": "string", "fallback_value": "free"}),
    )
    .await;
    app.post(
        "/contact-properties",
        json!({"key": "seats", "type": "number"}),
    )
    .await;
    let vip = app.segment("VIP").await;
    let topic = id(&app
        .post(
            "/topics",
            json!({"name": "News", "default_subscription": "opt_in"}),
        )
        .await);
    let contact = app
        .contact(
            "Ada@Example.org",
            json!({
                "first_name": "Ada", "properties": {"plan": "pro", "seats": 3},
                "segments": [{"id": vip}], "topics": [{"id": topic, "subscription": "opt_out"}],
            }),
        )
        .await;
    let found = app.get("/contacts/ada@example.org").await;
    assert_eq!(found["id"], json!(contact));
    assert_eq!(found["object"], "contact");
    assert_eq!(found["email"], "ada@example.org");
    assert_eq!(found["last_name"], json!(null));
    assert_eq!(
        found["properties"],
        json!({"plan": {"value": "pro", "type": "string"}, "seats": {"value": 3, "type": "number"}})
    );
    assert_eq!(app.get(&format!("/contacts/{contact}")).await, found);

    let again = app
        .contact("ada@example.org", json!({"last_name": "Lovelace"}))
        .await;
    assert_eq!(again, contact);
    let patched = app
        .request(
            "PATCH",
            "/contacts/ada@example.org",
            Some(json!({"first_name": null, "unsubscribed": true, "properties": {"seats": null}})),
            200,
        )
        .await;
    assert_eq!(patched, json!({"object": "contact", "id": contact}));
    let found = app.get(&format!("/contacts/{contact}")).await;
    assert_eq!(found["first_name"], json!(null));
    assert_eq!(found["last_name"], "Lovelace");
    assert_eq!(found["unsubscribed"], true);
    assert_eq!(
        found["properties"],
        json!({"plan": {"value": "pro", "type": "string"}})
    );

    let segments = app.get(&format!("/contacts/{contact}/segments")).await;
    assert_eq!(segments["data"][0]["name"], "VIP");
    let topics = app.get("/contacts/ada@example.org/topics").await;
    assert_eq!(topics["data"][0]["subscription"], "opt_out");

    let created = app.events("contact.created").await;
    assert_eq!(created.len(), 1);
    assert_eq!(created[0]["segment_ids"], json!([vip]));
    assert_eq!(created[0]["audience_id"], json!(vip));
    assert_eq!(app.events("contact.updated").await.len(), 2);
    assert_eq!(
        app.events("contact.topics.updated").await[0]["topics"],
        json!([{"id": topic, "subscription": "opt_out"}])
    );

    let removed = app
        .request("DELETE", "/contacts/ada@example.org", None, 200)
        .await;
    assert_eq!(
        removed,
        json!({"object": "contact", "contact": contact, "deleted": true})
    );
    assert_eq!(
        app.events("contact.deleted").await[0]["segment_ids"],
        json!([vip])
    );
    app.request("GET", "/contacts/ada@example.org", None, 404)
        .await;
    assert_eq!(app.contact("ada@example.org", json!({})).await, contact);
    let revived = app.get("/contacts/ada@example.org").await;
    assert_eq!(revived["last_name"], json!(null));
    assert_eq!(revived["unsubscribed"], true);
    assert_eq!(app.events("contact.created").await.len(), 2);
}

#[tokio::test]
async fn bad_contacts_are_refused_with_the_reason() {
    let app = Audience::new().await;
    app.post(
        "/contact-properties",
        json!({"key": "seats", "type": "number"}),
    )
    .await;
    for (body, expected) in [
        (json!({}), "Missing `email` field."),
        (json!({"email": "nobody"}), "valid address"),
        (
            json!({"email": "a@example.org", "properties": {"color": "red"}}),
            "`color` does not exist",
        ),
        (
            json!({"email": "a@example.org", "properties": {"seats": "3"}}),
            "must be a number",
        ),
    ] {
        let error = app.request("POST", "/contacts", Some(body), 422).await;
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "{error}"
        );
    }
    app.request(
        "POST",
        "/contacts",
        Some(json!({"email": "a@example.org", "segments": [{"id": app.org_id}]})),
        404,
    )
    .await;
    assert_eq!(app.get("/contacts").await["data"], json!([]));
    app.request(
        "POST",
        "/contact-properties",
        Some(json!({"key": "seats", "type": "string"})),
        409,
    )
    .await;
    app.request(
        "POST",
        "/contact-properties",
        Some(json!({"key": "__proto__", "type": "string"})),
        422,
    )
    .await;
}

#[tokio::test]
async fn segments_filter_search_and_page() {
    let app = Audience::new().await;
    app.post(
        "/contact-properties",
        json!({"key": "plan", "type": "string", "fallback_value": "free"}),
    )
    .await;
    app.post(
        "/contact-properties",
        json!({"key": "seats", "type": "number"}),
    )
    .await;
    let vip = app.segment("VIP").await;
    for n in 0..5 {
        app.contact(
            &format!("user{n}@example.org"),
            json!({"first_name": format!("User {n}"), "properties": {"seats": n}}),
        )
        .await;
    }
    app.contact(
        "ada@example.org",
        json!({"properties": {"plan": "pro"}, "unsubscribed": true}),
    )
    .await;
    app.post(
        &format!("/contacts/ada@example.org/segments/{vip}"),
        json!({}),
    )
    .await;

    let free = id(&app.post("/segments", json!({"name": "Free", "filter": {"mode": "all", "rules": [
        {"field": "properties.plan", "op": "eq", "value": "free"}, {"field": "properties.seats", "op": "gt", "value": 2},
    ]}})).await);
    assert_eq!(
        emails(&app.get(&format!("/segments/{free}/contacts")).await),
        ["user3@example.org", "user4@example.org"]
    );
    let any = id(&app.post("/segments", json!({"name": "Any", "filter": {"mode": "any", "rules": [
        {"field": "email", "op": "contains", "value": "user1"}, {"field": "unsubscribed", "op": "eq", "value": true},
        {"field": "properties.seats", "op": "neq", "value": 0}, {"field": "properties.seats", "op": "lt", "value": 1},
    ]}})).await);
    assert_eq!(
        emails(&app.get(&format!("/segments/{any}/contacts")).await).len(),
        6
    );
    assert_eq!(
        emails(&app.get(&format!("/audiences/{vip}/contacts")).await),
        ["ada@example.org"]
    );
    let error = app
        .request(
            "POST",
            &format!("/contacts/ada@example.org/segments/{free}"),
            Some(json!({})),
            422,
        )
        .await;
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("filled by its filter")
    );
    for (filter, expected) in [
        (json!({"mode": "all", "rules": []}), "between 1 and 20"),
        (
            json!({"mode": "all", "rules": [{"field": "age", "op": "eq", "value": 1}]}),
            "not a field",
        ),
        (
            json!({"mode": "all", "rules": [{"field": "properties.seats", "op": "gt", "value": "1"}]}),
            "a number",
        ),
        (json!({"mode": "some"}), "A filter looks like"),
    ] {
        let error = app
            .request(
                "POST",
                "/segments",
                Some(json!({"name": "Bad", "filter": filter})),
                422,
            )
            .await;
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "{error}"
        );
    }

    assert_eq!(
        emails(&app.get("/contacts?search=user%202").await),
        ["user2@example.org"]
    );
    assert_eq!(
        emails(&app.get("/contacts?properties.plan=pro").await),
        ["ada@example.org"]
    );
    assert_eq!(
        emails(
            &app.get(&format!("/contacts?unsubscribed=true&segment_id={vip}"))
                .await
        ),
        ["ada@example.org"]
    );

    let first = app.get("/contacts?limit=4").await;
    assert_eq!(first["has_more"], true);
    let last = first["data"][3]["id"].as_str().unwrap();
    let second = app.get(&format!("/contacts?limit=4&after={last}")).await;
    assert_eq!(second["has_more"], false);
    assert_eq!(second["data"].as_array().unwrap().len(), 2);
    let all = app.get("/segments").await;
    let names: Vec<_> = all["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|segment| segment["name"].clone())
        .collect();
    assert_eq!(names, ["Any", "Free", "VIP"]);
    app.request("POST", "/audiences", Some(json!({"name": "VIP"})), 409)
        .await;

    let property = app.get("/contact-properties").await["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["key"] == "plan")
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    app.request(
        "DELETE",
        &format!("/contact-properties/{property}"),
        None,
        409,
    )
    .await;
    app.request("DELETE", &format!("/segments/{free}"), None, 200)
        .await;
    app.request("GET", &format!("/segments/{free}"), None, 404)
        .await;
    app.request(
        "DELETE",
        &format!("/contact-properties/{property}"),
        None,
        200,
    )
    .await;
    assert_eq!(
        app.get("/contacts/ada@example.org").await["properties"],
        json!({})
    );
    app.request("DELETE", &format!("/audiences/{vip}"), None, 200)
        .await;
    app.segment("VIP").await;
}

#[tokio::test]
async fn another_environment_sees_nothing() {
    let app = Audience::new().await;
    let vip = app.segment("VIP").await;
    let contact = app
        .contact("ada@example.org", json!({"segments": [{"id": vip}]}))
        .await;
    let topic = id(&app
        .post(
            "/topics",
            json!({"name": "News", "default_subscription": "opt_in"}),
        )
        .await);
    let property = id(&app
        .post(
            "/contact-properties",
            json!({"key": "plan", "type": "string"}),
        )
        .await);
    let key = app.stranger().await;
    let bearer = format!("Bearer {key}");
    let headers = [("authorization", bearer.as_str())];
    for (method, path, body) in [
        ("GET", format!("/contacts/{contact}"), None),
        ("GET", "/contacts/ada@example.org".into(), None),
        (
            "PATCH",
            format!("/contacts/{contact}"),
            Some(json!({"first_name": "Eve"})),
        ),
        ("DELETE", format!("/contacts/{contact}"), None),
        ("GET", format!("/segments/{vip}"), None),
        ("GET", format!("/segments/{vip}/contacts"), None),
        (
            "PATCH",
            format!("/segments/{vip}"),
            Some(json!({"name": "Eve"})),
        ),
        ("DELETE", format!("/segments/{vip}"), None),
        ("GET", format!("/topics/{topic}"), None),
        (
            "PATCH",
            format!("/topics/{topic}"),
            Some(json!({"name": "Eve"})),
        ),
        ("DELETE", format!("/topics/{topic}"), None),
        ("GET", format!("/contact-properties/{property}"), None),
        ("DELETE", format!("/contact-properties/{property}"), None),
    ] {
        let response = app
            .call_with(&app.router, method, &path, body, &headers)
            .await;
        assert_eq!(response.status.as_u16(), 404, "{method} {path}");
    }
    for path in [
        "/contacts",
        "/segments",
        "/topics",
        "/contact-properties",
        "/contacts/imports",
    ] {
        let listing = app
            .call_with(&app.router, "GET", path, None, &headers)
            .await
            .expect(200);
        assert_eq!(listing["data"], json!([]), "{path}");
    }
    app.request("DELETE", &format!("/topics/{topic}"), None, 200)
        .await;
    assert_eq!(app.events("topic.deleted").await[0]["deleted"], true);
}

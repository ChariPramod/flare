use crate::support::{Audience, id};
use serde_json::json;

#[tokio::test]
async fn drafts_are_published_versioned_and_restored() {
    let app = Audience::new().await;
    let created = app
        .request("POST", "/templates", Some(json!({
            "name": "Receipt", "alias": "receipt", "from": "Shop <shop@example.com>", "reply_to": "help@example.com",
            "subject": "Order {{{ORDER|new}}}", "html": "<p>{{{NAME}}} owes {{ TOTAL|currency('EUR') }}</p>",
            "variables": [{"key": "NAME", "type": "string", "fallback_value": "friend"}, {"key": "TOTAL", "type": "number", "fallback_value": 12.5}, {"key": "ORDER", "type": "string"}],
        })), 201)
        .await;
    let template = id(&created);
    let found = app.get("/templates/receipt").await;
    assert_eq!(found["id"], json!(template));
    assert_eq!(found["status"], "draft");
    assert_eq!(found["published_at"], json!(null));
    assert_eq!(found["has_unpublished_versions"], true);
    assert_eq!(found["reply_to"], json!(["help@example.com"]));
    assert_eq!(found["variables"][1]["fallback_value"], "12.5");

    app.request("POST", "/templates/receipt/publish", None, 200)
        .await;
    let published = app.get("/templates/receipt").await;
    assert_eq!(published["status"], "published");
    assert_eq!(published["has_unpublished_versions"], false);
    assert_eq!(published["current_version_id"], found["current_version_id"]);
    app.request(
        "PATCH",
        &format!("/templates/{template}"),
        Some(json!({"html": "<b>{{ NAME }}</b>", "subject": "Second"})),
        200,
    )
    .await;
    let preview = app
        .post(
            "/templates/receipt/preview",
            json!({"version": 1, "variables": {"NAME": "<Ada>"}}),
        )
        .await;
    assert_eq!(preview["html"], "<p>&lt;Ada&gt; owes €12.50</p>");
    assert_eq!(preview["subject"], "Order new");
    assert_eq!(preview["missing_variables"], json!(["ORDER"]));
    assert_eq!(
        app.post("/templates/receipt/preview", json!({})).await["html"],
        "<b>friend</b>"
    );

    app.request("POST", "/templates/receipt/publish", None, 200)
        .await;
    let stored: (i32, serde_json::Value) = sqlx::query_as(
        "select t.current_version, v.variables from email_templates t join template_versions v on v.template_id = t.id and v.version = t.current_version",
    )
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    assert_eq!(
        stored,
        (2, json!({"NAME": "friend", "TOTAL": 12.5, "ORDER": null}))
    );
    app.request("POST", "/templates/receipt/versions/1/restore", None, 200)
        .await;
    assert_eq!(
        app.get("/templates/receipt").await["subject"],
        "Order {{{ORDER|new}}}"
    );
    app.request("POST", "/templates/receipt/publish", None, 200)
        .await;
    let versions = app.get("/templates/receipt/versions").await;
    let numbers: Vec<_> = versions["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            (
                v["version"].as_i64().unwrap(),
                v["current"].as_bool().unwrap(),
            )
        })
        .collect();
    assert_eq!(numbers, [(3, true), (2, false), (1, false)]);

    let copy = id(&app
        .request("POST", "/templates/receipt/duplicate", None, 200)
        .await);
    let copy = app.get(&format!("/templates/{copy}")).await;
    assert_eq!(
        (copy["name"].as_str(), copy["alias"].as_str()),
        (Some("Receipt (copy)"), None)
    );
    assert_eq!(
        app.get("/templates").await["data"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    app.request("DELETE", "/templates/receipt", None, 200).await;
    app.request("GET", &format!("/templates/{template}"), None, 404)
        .await;
    app.request(
        "POST",
        "/templates",
        Some(json!({"name": "New", "alias": "receipt", "html": "x"})),
        201,
    )
    .await;
}

#[tokio::test]
async fn mistakes_are_explained_and_tenants_are_kept_apart() {
    let app = Audience::new().await;
    for (body, expected) in [
        (json!({"html": "x"}), "Missing `name`"),
        (json!({"name": "A"}), "Missing `html`"),
        (
            json!({"name": "A", "html": "<p>\n{{ name </p>"}),
            "The `html` cannot be used: line 2",
        ),
        (
            json!({"name": "A", "html": "{{ x|shout }}"}),
            "Available filters",
        ),
        (
            json!({"name": "A", "html": "x", "variables": [{"key": "EMAIL", "type": "string"}]}),
            "reserved",
        ),
        (
            json!({"name": "A", "html": "x", "variables": [{"key": "N", "type": "number", "fallback_value": "1"}]}),
            "does not match its type",
        ),
        (
            json!({"name": "A", "html": "x", "alias": "no spaces"}),
            "`alias`",
        ),
    ] {
        let error = app.request("POST", "/templates", Some(body), 422).await;
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "{error}"
        );
    }
    let body = json!({"name": "A", "html": "x", "alias": "a"});
    app.request("POST", "/templates", Some(body.clone()), 201)
        .await;
    app.request("POST", "/templates", Some(body.clone()), 409)
        .await;
    let bearer = format!("Bearer {}", app.stranger().await);
    let headers = [("authorization", bearer.as_str())];
    for (method, path) in [
        ("GET", "/templates/a"),
        ("PATCH", "/templates/a"),
        ("DELETE", "/templates/a"),
        ("POST", "/templates/a/publish"),
        ("POST", "/templates/a/preview"),
        ("GET", "/templates/a/versions"),
    ] {
        let response = app
            .call_with(&app.router, method, path, Some(json!({})), &headers)
            .await;
        assert_eq!(response.status.as_u16(), 404, "{method} {path}");
    }
    app.call_with(&app.router, "POST", "/templates", Some(body), &headers)
        .await
        .expect(201);
}

#[tokio::test]
async fn templates_made_by_the_dashboard_are_readable() {
    let app = Audience::new().await;
    let template: uuid::Uuid = sqlx::query_scalar("insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, 'Old', 'old') returning id")
        .bind(app.org_id).bind(app.development).fetch_one(&app.app.db).await.unwrap();
    sqlx::query("insert into template_versions(org_id, environment_id, template_id, version, subject, html, variables) values ($1, $2, $3, 1, 'Hi', '{{ name }}', '{\"name\":\"you\",\"count\":2}')")
        .bind(app.org_id).bind(app.development).bind(template).execute(&app.app.db).await.unwrap();
    let found = app.get("/templates/old").await;
    assert_eq!(found["status"], "published");
    assert_eq!(found["variables"][0]["type"], "number");
    assert_eq!(
        app.get("/templates/old").await["variables"],
        found["variables"]
    );
    app.request(
        "PATCH",
        "/templates/old",
        Some(json!({"subject": "Hello"})),
        200,
    )
    .await;
    app.request("POST", "/templates/old/publish", None, 200)
        .await;
    assert_eq!(
        app.post("/templates/old/preview", json!({})).await["html"],
        "you"
    );
}

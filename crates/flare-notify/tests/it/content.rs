use crate::support::{Fixture, step, workflow};
use flare_core::Tenant;
use serde_json::{Value, json};
use uuid::Uuid;

pub async fn template(
    app: &Fixture,
    tenant: Tenant,
    identifier: &str,
    versions: &[(&str, &str)],
) -> Uuid {
    let id: Uuid = sqlx::query_scalar(
        "insert into email_templates(org_id, environment_id, identifier, name, current_version)
         values ($1, $2, $3, $3, $4) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(identifier)
    .bind(versions.len() as i32)
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    for (index, (subject, html)) in versions.iter().enumerate() {
        sqlx::query(
            "insert into template_versions(org_id, environment_id, template_id, version, subject, html)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(id)
        .bind(index as i32 + 1)
        .bind(subject)
        .bind(html)
        .execute(&app.app.db)
        .await
        .unwrap();
    }
    id
}

pub async fn layout(app: &Fixture, tenant: Tenant, identifier: &str, html: &str) {
    sqlx::query(
        "with saved as (insert into layouts(org_id, environment_id, identifier, name) values ($1, $2, $3, $3) returning id)
         insert into layout_versions(org_id, environment_id, layout_id, version, html) select $1, $2, id, 1, $4 from saved",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(identifier)
    .bind(html)
    .execute(&app.app.db)
    .await
    .unwrap();
}

pub async fn translation(app: &Fixture, workflow: &str, locale: &str, entries: Value) {
    let tenant = app.tenant();
    for statement in [
        "insert into translations(org_id, environment_id, workflow_identifier, locale) select $1, $2, $3, $4 where $5::jsonb is not null",
        "insert into translation_versions(org_id, environment_id, workflow_identifier, locale, version, entries) values ($1, $2, $3, $4, 1, $5)",
    ] {
        sqlx::query(statement)
            .bind(tenant.org_id)
            .bind(tenant.environment_id)
            .bind(workflow)
            .bind(locale)
            .bind(&entries)
            .execute(&app.app.db)
            .await
            .unwrap();
    }
}

pub async fn translated_welcome(app: &Fixture) -> Uuid {
    let tenant = app.tenant();
    let html = "<h1>{{t.greeting}} {{payload.name}}</h1>";
    let id = template(app, tenant, "welcome-email", &[("{{t.subject}}", html)]).await;
    layout(app, tenant, "brand", "<main>{{{body}}}</main>").await;
    app.workflow("welcome", vec![]).await;
    let english = json!({"subject": "Welcome", "greeting": "Hello"});
    translation(app, "welcome", "en_US", english).await;
    let french = json!({"subject": "Bienvenue", "greeting": "Salut l'"});
    translation(app, "welcome", "fr_FR", french).await;
    let controls = json!({"templateId": id, "layoutIdentifier": "brand"});
    let body = workflow("welcome", vec![step("mail", "email", controls)]);
    app.request("PUT", "/v1/workflows/welcome", body)
        .await
        .expect(200);
    id
}

#[tokio::test]
async fn an_email_step_uses_a_template_a_layout_and_translations() {
    let app = Fixture::new().await;
    app.sender().await;
    translated_welcome(&app).await;
    let saved = app.get("/v1/workflows/welcome").await;
    let source = &saved["source_definition"]["steps"][0]["controlValues"];
    assert_eq!(source["templateVersion"], 1);
    assert_eq!(source["layoutVersion"], 1);
    let compiled = &saved["definition"]["steps"][0]["controlValues"];
    assert_eq!(compiled["editorType"], "html");
    assert!(compiled.get("templateId").is_none());
    for (id, locale) in [("ada", "en_US"), ("marie", "fr_FR"), ("hans", "de_DE")] {
        let profile =
            json!({"subscriberId": id, "email": format!("{id}@example.org"), "locale": locale});
        app.post("/v1/subscribers", profile).await;
    }
    let started = app
        .trigger(
            "welcome",
            json!(["ada", "marie", "hans"]),
            json!({"name": "<b>"}),
        )
        .await;
    assert_eq!(started["ids"].as_array().unwrap().len(), 3);
    app.settle().await;
    let mut emails = app.emails().await;
    emails.sort_by_key(|email| email["to"].to_string());
    let seen: Vec<_> = emails
        .iter()
        .map(|email| {
            (
                email["subject"].as_str().unwrap(),
                email["html"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        seen,
        [
            ("Welcome", "<main><h1>Hello &lt;b&gt;</h1></main>"),
            ("Welcome", "<main><h1>Hello &lt;b&gt;</h1></main>"),
            ("Bienvenue", "<main><h1>Salut l&#39; &lt;b&gt;</h1></main>"),
        ]
    );
}

#[tokio::test]
async fn content_that_does_not_exist_is_refused() {
    let app = Fixture::new().await;
    let foreign = template(
        &app,
        app.production_tenant(),
        "live",
        &[("Hi", "<p>Hi</p>")],
    )
    .await;
    let id = template(&app, app.tenant(), "mine", &[("Hi", "<p>Hi</p>")]).await;
    for controls in [
        json!({"templateId": Uuid::new_v4()}),
        json!({"templateId": foreign}),
        json!({"templateId": "nope"}),
        json!({"templateId": id, "templateVersion": 9}),
        json!({"templateId": id, "templateVersion": "last"}),
        json!({"layoutIdentifier": "missing"}),
        json!({"subject": "{{t.unknown}}", "body": "x"}),
    ] {
        let body = workflow("mail", vec![step("mail", "email", controls.clone())]);
        let answer = app.request("POST", "/v1/workflows", body).await;
        assert_eq!(answer.status, 422, "{controls}: {}", answer.json);
    }
}

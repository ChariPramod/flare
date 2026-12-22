use crate::support::{Fixture, id};
use serde_json::{Value, json};
use uuid::Uuid;

const LINK: &str = "<a href=\"{{{FLARE_UNSUBSCRIBE_URL}}}\">Stop</a>";

fn body(identifier: &str, template: Uuid) -> Value {
    json!({
        "identifier": identifier, "name": "Welcome", "enabled": true,
        "definition": {"trigger": "user.created", "entry": "pause", "steps": [
            {"id": "pause", "name": "Pause", "type": "wait", "seconds": 60, "next": "hello"},
            {"id": "hello", "name": "Hello", "type": "send_email", "from": "Acme <hi@example.com>",
             "template_id": template, "template_version": 1, "next": null}
        ]}
    })
}

async fn as_key(
    fixture: &Fixture,
    key: &str,
    method: &str,
    path: &str,
    body: Value,
) -> (u16, Value) {
    let bearer = format!("Bearer {key}");
    let answer = fixture
        .call_with(
            &fixture.router,
            method,
            path,
            (!body.is_null()).then_some(body),
            &[("authorization", bearer.as_str())],
        )
        .await;
    (answer.status.as_u16(), answer.json)
}

#[tokio::test]
async fn automations_keep_the_old_shapes() {
    let fixture = Fixture::new().await;
    let template = fixture.template("news", "News", LINK, json!({})).await;
    let input = body("welcome", template);
    let made = fixture
        .request("POST", "/v1/automations", input.clone())
        .await
        .expect(201);
    assert_eq!(made["identifier"], "welcome");
    assert_eq!(made["definition"], input["definition"]);
    assert_eq!(made["revision"], 1);
    assert_eq!(made["enabled"], true);
    let path = format!("/v1/automations/{}", id(&made));
    assert_eq!(fixture.get(&path).await, made);

    let mut changed = input.clone();
    changed["name"] = "Renamed".into();
    changed["definition"]["steps"][0]["seconds"] = 90.into();
    let updated = fixture
        .request("PUT", &path, changed.clone())
        .await
        .expect(200);
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["name"], "Renamed");
    let listed = fixture.get("/v1/automations").await;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["runs"], 0);
    let modern = fixture.get(&format!("/automations/{}", id(&made))).await;
    assert_eq!(modern["name"], "Renamed");
    assert_eq!(
        fixture
            .count("select count(*) from audit_logs where action in ('automation.created', 'automation.updated')")
            .await,
        2
    );

    changed["identifier"] = "other".into();
    fixture.request("PUT", &path, changed).await.expect(404);
    fixture
        .request("POST", "/v1/automations", input)
        .await
        .expect(409);
}

#[tokio::test]
async fn a_new_definition_replaces_the_one_of_the_editor() {
    let fixture = Fixture::new().await;
    let template = fixture.template("news", "News", LINK, json!({})).await;
    let automation = fixture
        .simple(vec![
            crate::support::trigger("user.created"),
            crate::support::delay("later", "1 day"),
        ])
        .await;
    let old = fixture.get(&format!("/v1/automations/{automation}")).await;
    let identifier = old["identifier"].as_str().unwrap();
    let new = fixture
        .request(
            "PUT",
            &format!("/v1/automations/{automation}"),
            body(identifier, template),
        )
        .await
        .expect(200);
    assert_eq!(new["graph"], Value::Null);
    let read = fixture.get(&format!("/automations/{automation}")).await;
    let keys: Vec<&str> = read["steps"]
        .as_array()
        .unwrap()
        .iter()
        .map(|step| step["key"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["trigger", "pause", "hello"]);
}

#[tokio::test]
async fn unsafe_automations_are_refused() {
    let fixture = Fixture::new().await;
    let linked = fixture.template("news", "News", LINK, json!({})).await;
    let bare = fixture
        .template("bare", "Bare", "<p>Hi</p>", json!({}))
        .await;
    let post = async |input: Value, status: u16| {
        fixture
            .request("POST", "/v1/automations", input)
            .await
            .expect(status);
    };
    post(body("welcome", bare), 422).await;
    post(body("welcome", Uuid::new_v4()), 422).await;
    let mut stranger = body("welcome", linked);
    stranger["definition"]["steps"][1]["from"] = "hi@elsewhere.example".into();
    post(stranger, 403).await;
    for (field, value) in [
        ("identifier", json!("Welcome")),
        ("name", json!("")),
        ("enabled", Value::Null),
        ("definition", Value::Null),
        ("extra", json!(true)),
    ] {
        let mut input = body("welcome", linked);
        input[field] = value;
        post(input, 400).await;
    }
    let (_, production) = fixture
        .create_key(fixture.production_tenant(), "full_access", None)
        .await;
    let answer = as_key(&fixture, &production, "POST", "/v1/automations", json!({})).await;
    assert_eq!(answer.0, 403);
}

#[tokio::test]
async fn an_event_is_recorded_once_and_starts_a_run() {
    let fixture = Fixture::new().await;
    let template = fixture.template("news", "News", LINK, json!({})).await;
    let automation = id(&fixture
        .request("POST", "/v1/automations", body("welcome", template))
        .await
        .expect(201));
    let contact = fixture.contact("ada@example.org").await;
    let event = json!({"contact_id": contact, "name": "user.created", "external_id": "signup-1", "data": {"plan": "pro"}});
    let send = async |event: &Value, status: u16| {
        fixture
            .request("POST", "/v1/automation-events", event.clone())
            .await
            .expect(status)
    };
    let first = send(&event, 201).await;
    assert_eq!(first["duplicate"], false);
    let again = send(&event, 201).await;
    assert_eq!(again, json!({"id": first["id"], "duplicate": true}));
    let mut other = event.clone();
    other["data"]["plan"] = "free".into();
    send(&other, 409).await;
    other["external_id"] = "signup-2".into();
    other["contact_id"] = json!(Uuid::new_v4());
    send(&other, 404).await;
    for (field, value) in [
        ("name", json!("User Created")),
        ("external_id", json!("")),
        ("data", json!([])),
        ("data", json!({"text": "x".repeat(33_000)})),
        ("extra", json!(1)),
    ] {
        let mut bad = event.clone();
        bad[field] = value;
        send(&bad, 400).await;
    }

    fixture.settle().await;
    let runs = fixture
        .get(&format!("/v1/automation-runs?automation_id={automation}"))
        .await;
    assert_eq!(runs.as_array().unwrap().len(), 1);
    assert_eq!(runs[0]["email"], "ada@example.org");
    assert_eq!(runs[0]["status"], "waiting");
    let path = format!("/v1/automation-runs/{}", id(&runs[0]));
    let run = fixture.get(&path).await;
    assert_eq!(run["steps"][0]["step_id"], "pause");
    assert_eq!(run["steps"][0]["type"], "wait");

    let cancel = format!("{path}/cancel");
    for _ in 0..2 {
        let answer = fixture
            .request("POST", &cancel, Value::Null)
            .await
            .expect(201);
        assert_eq!(answer, json!({"id": runs[0]["id"], "status": "canceled"}));
    }
    assert_eq!(
        fixture.get("/v1/automation-runs?automation_id=").await[0]["status"],
        "canceled"
    );
    fixture
        .request("GET", "/v1/automation-runs?automation_id=x", Value::Null)
        .await
        .expect(400);

    let (_, foreign) = fixture
        .create_key(fixture.production_tenant(), "full_access", None)
        .await;
    for (method, path) in [("GET", &path), ("POST", &cancel)] {
        assert_eq!(
            as_key(&fixture, &foreign, method, path, Value::Null)
                .await
                .0,
            404
        );
    }
    let foreign_runs = as_key(
        &fixture,
        &foreign,
        "GET",
        "/v1/automation-runs",
        Value::Null,
    )
    .await;
    assert_eq!(foreign_runs, (200, json!([])));
}

#[tokio::test]
async fn an_ended_run_cannot_be_canceled() {
    let fixture = Fixture::new().await;
    let automation = fixture
        .simple(vec![
            crate::support::trigger("user.created"),
            crate::support::email("hello"),
        ])
        .await;
    fixture
        .send("user.created", "ada@example.org", json!({}))
        .await;
    fixture.settle().await;
    let run = id(&fixture.runs(automation).await[0]);
    fixture
        .request(
            "POST",
            &format!("/v1/automation-runs/{run}/cancel"),
            Value::Null,
        )
        .await
        .expect(409);
}

#[tokio::test]
async fn sending_and_domain_keys_cannot_manage_automations() {
    let fixture = Fixture::new().await;
    let (_, sender) = fixture
        .create_key(fixture.tenant(), "sending_access", None)
        .await;
    let (_, scoped) = fixture
        .create_key(fixture.tenant(), "sending_access", Some(fixture.domain_id))
        .await;
    let contact = fixture.contact("ada@example.org").await;
    let event = json!({"contact_id": contact, "name": "user.created", "external_id": "1"});
    for key in [&sender, &scoped] {
        let answer = as_key(
            &fixture,
            key,
            "POST",
            "/v1/automation-events",
            event.clone(),
        )
        .await;
        assert_eq!(answer.0, 403, "{}", answer.1);
    }
    for (method, path) in [
        ("GET", "/v1/automations"),
        ("POST", "/v1/automations"),
        ("GET", "/v1/automation-runs"),
    ] {
        let answer = as_key(&fixture, &sender, method, path, Value::Null).await;
        assert_eq!(answer.0, 403, "{method} {path}: {}", answer.1);
    }
}

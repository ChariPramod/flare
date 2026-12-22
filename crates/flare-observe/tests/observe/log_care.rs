use crate::support::Bench;
use axum::{
    Extension, Json, Router,
    http::{HeaderMap, StatusCode},
    middleware::from_fn_with_state,
    routing::post,
};
use flare_core::{App, Principal};
use serde_json::{Value, json};

async fn answer(headers: HeaderMap, Json(body): Json<Value>) -> (StatusCode, Json<Value>) {
    let key = headers
        .get("idempotency-key")
        .map(|value| value.to_str().unwrap());
    let (status, name) = match body["html"].as_str() {
        Some("<p>refuse</p>") => (422, "validation_error"),
        Some("<p>break</p>") => (500, "internal_server_error"),
        _ => {
            let sent = json!({"id": "1", "key": key, "to": body["to"], "agent": headers["user-agent"].to_str().unwrap()});
            return (StatusCode::OK, Json(sent));
        }
    };
    (
        StatusCode::from_u16(status).unwrap(),
        Json(json!({"name": name, "message": format!("The {name} example.")})),
    )
}

async fn guarded(principal: Principal) -> flare_core::Result<StatusCode> {
    principal.require_sender()?;
    Ok(StatusCode::OK)
}

struct Logged {
    bench: Bench,
    api: Router,
}

impl Logged {
    async fn new() -> Self {
        let bench = Bench::new(&[]).await;
        let app = bench.test.app.clone();
        let routes: Router<App> = Router::new()
            .route("/emails", post(answer))
            .route("/v1/emails", post(guarded))
            .route("/v1/broadcasts", post(guarded))
            .route("/contacts/batch", post(guarded))
            .route("/emails/{id}", post(answer));
        let api = bench
            .test
            .authenticated(flare_observe::router().merge(routes))
            .layer(from_fn_with_state(app, flare_observe::log_requests));
        let replay = flare_observe::Replay(api.clone());
        Self {
            api: api.layer(Extension(replay)),
            bench,
        }
    }

    async fn call(&self, method: &str, path: &str, body: Value, status: u16) -> Value {
        let headers = [("user-agent", "tests")];
        let found = self
            .bench
            .test
            .call_with(&self.api, method, path, Some(body), &headers)
            .await
            .expect(status);
        flare_observe::flush_request_logs(&self.bench.test.app).await;
        found
    }

    async fn email(&self, html: &str, key: Option<&str>) -> String {
        let id = uuid::Uuid::new_v4().to_string();
        let mut headers = vec![("x-request-id", id.as_str()), ("user-agent", "tests")];
        if let Some(key) = key {
            headers.push(("idempotency-key", key));
        }
        let body = json!({"to": "o'hara@example.org", "html": html});
        self.bench
            .test
            .call_with(&self.api, "POST", "/emails?dry=1", Some(body), &headers)
            .await;
        flare_observe::flush_request_logs(&self.bench.test.app).await;
        id
    }
}

#[tokio::test]
async fn failed_requests_are_grouped_by_route_and_error() {
    let logged = Logged::new().await;
    for html in ["<p>refuse</p>", "<p>break</p>", "<p>refuse</p>", "fine"] {
        logged.email(html, None).await;
    }
    for id in [uuid::Uuid::new_v4(), uuid::Uuid::new_v4()] {
        let path = format!("/emails/{id}");
        logged
            .call("POST", &path, json!({"html": "<p>refuse</p>"}), 422)
            .await;
    }
    let last = logged.email("<p>refuse</p>", None).await;
    let found = logged.call("GET", "/logs/errors", Value::Null, 200).await;
    let groups = found["data"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    assert_eq!(groups[0]["endpoint"], "/emails");
    assert_eq!(groups[0]["name"], "validation_error");
    assert_eq!(groups[0]["count"], 3);
    assert_eq!(
        groups[0]["example"],
        json!({"log_id": last, "message": "The validation_error example."})
    );
    assert_eq!(groups[1]["endpoint"], "/emails/{id}");
    assert_eq!(groups[1]["count"], 2);
    assert_eq!(groups[2]["response_status"], 500);
    let one = logged
        .call("GET", "/logs/errors?limit=1", Value::Null, 200)
        .await;
    assert_eq!(one["has_more"], true);
    let old = "/logs/errors?to=2020-01-01";
    assert_eq!(
        logged.call("GET", old, Value::Null, 200).await["data"],
        json!([])
    );
    for query in ["limit=0", "from=soon"] {
        let path = format!("/logs/errors?{query}");
        logged.call("GET", &path, Value::Null, 422).await;
    }
}

#[tokio::test]
async fn a_request_can_be_copied_without_its_key_or_content() {
    let logged = Logged::new().await;
    let id = logged.email("<p>private</p>", Some("order-1")).await;
    let path = format!("/logs/{id}/curl");
    let copied = logged.call("GET", &path, Value::Null, 200).await;
    let curl = copied["curl"].as_str().unwrap();
    assert!(!curl.contains(&logged.bench.test.key) && !curl.contains("private"));
    for part in [
        "curl -X POST '",
        "/emails?dry=1'",
        r#""Authorization: Bearer $FLARE_API_KEY""#,
        "'Idempotency-Key: order-1'",
        r"o'\''hara@example.org",
        "<html>",
    ] {
        assert!(curl.contains(part), "{part} in {curl}");
    }
    assert_eq!(copied["missing"], json!(["html"]));
    assert_eq!(copied["warning"], Value::Null);
    let plain = logged.email("x", None).await;
    let copied = logged
        .call("GET", &format!("/logs/{plain}/curl"), Value::Null, 200)
        .await;
    assert!(copied["warning"].as_str().unwrap().contains("repeats"));
}

#[tokio::test]
async fn a_failed_request_is_replayed_once_with_its_own_key() {
    let logged = Logged::new().await;
    let id = logged.email("<p>refuse</p>", Some("order-2")).await;
    let path = format!("/logs/{id}/replay");
    let refused = logged.call("POST", &path, json!({}), 422).await;
    assert!(refused["message"].as_str().unwrap().contains("html"));
    let fixed = json!({"body": {"html": "<p>good</p>"}});
    let done = logged.call("POST", &path, fixed.clone(), 200).await;
    assert_eq!(done["succeeded"], true);
    assert_eq!(done["idempotency_key"], "order-2");
    assert_eq!(
        done["response"],
        json!({"id": "1", "key": "order-2", "to": "o'hara@example.org", "agent": "tests"})
    );
    let new_log = format!("/logs/{}", done["log_id"].as_str().unwrap());
    let stored = logged.call("GET", &new_log, Value::Null, 200).await;
    assert_eq!(stored["response_status"], 200);
    assert_eq!(stored["query"]["dry"], "1");

    let again = logged.call("POST", &path, fixed, 409).await;
    assert_eq!(again["name"], "already_succeeded");
    let on_purpose = json!({"body": {"html": "<p>good</p>"}, "new_idempotency_key": true});
    let repeated = logged.call("POST", &path, on_purpose, 200).await;
    assert_ne!(repeated["idempotency_key"], "order-2");
    let good = format!("/logs/{}/replay", done["log_id"].as_str().unwrap());
    logged.call("POST", &good, json!({}), 422).await;
}

#[tokio::test]
async fn an_unknown_outcome_is_never_repeated_silently() {
    let logged = Logged::new().await;
    let id = logged.email("<p>break</p>", None).await;
    let path = format!("/logs/{id}/replay");
    let body = json!({"body": {"html": "<p>good</p>"}});
    let refused = logged.call("POST", &path, body, 409).await;
    assert_eq!(refused["name"], "outcome_unknown");
    let sure = json!({"body": {"html": "<p>good</p>"}, "new_idempotency_key": true});
    logged.call("POST", &path, sure, 200).await;

    let refused = logged.email("<p>refuse</p>", None).await;
    let path = format!("/logs/{refused}/replay");
    let body = json!({"body": {"html": "<p>break</p>"}});
    let failed = logged.call("POST", &path, body, 200).await;
    assert_eq!(
        (&failed["succeeded"], &failed["response_status"]),
        (&json!(false), &json!(500))
    );
    assert_eq!(failed["idempotency_key"], format!("replay/{refused}"));

    let test = &logged.bench.test;
    let (_, key) = test
        .create_key(logged.bench.other(), "full_access", None)
        .await;
    let authorization = format!("Bearer {key}");
    let headers = [("authorization", authorization.as_str())];
    for (method, path) in [
        ("POST", path.clone()),
        ("GET", format!("/logs/{refused}/curl")),
    ] {
        test.call_with(&logged.api, method, &path, Some(json!({})), &headers)
            .await
            .expect(404);
    }
    let groups = test
        .call_with(&logged.api, "GET", "/logs/errors", None, &headers)
        .await
        .expect(200);
    let groups = groups["data"].as_array().unwrap();
    assert!(groups.iter().all(|group| group["endpoint"] != "/emails"));
}

#[tokio::test]
async fn a_request_refused_before_its_handler_keeps_the_reason() {
    let logged = Logged::new().await;
    let test = &logged.bench.test;
    let (key_id, key) = test.create_key(test.tenant(), "full_access", None).await;
    sqlx::query(
        "with full_key as (update api_keys set revoked_at = now() where id = $1 returning *)
         insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission)
         select org_id, environment_id, 'Reports', 'restricted:' || token_hash, prefix, 'read_only' from full_key",
    )
    .bind(key_id)
    .execute(&test.app.db)
    .await
    .unwrap();
    let (away_id, away) = test.create_key(test.tenant(), "full_access", None).await;
    sqlx::query("update api_keys set allowed_ips = '{203.0.113.9}', token_hash = 'restricted:' || token_hash where id = $1")
        .bind(away_id)
        .execute(&test.app.db)
        .await
        .unwrap();
    let mut reasons = Vec::new();
    for (key, name, path) in [
        (&key, "invalid_permission", "/v1/emails"),
        (&key, "invalid_permission", "/v1/broadcasts"),
        (&key, "invalid_permission", "/contacts/batch"),
        (&away, "ip_not_allowed", "/v1/broadcasts"),
        (&away, "ip_not_allowed", "/contacts/batch"),
    ] {
        let bearer = format!("Bearer {key}");
        let id = uuid::Uuid::new_v4().to_string();
        let headers = [
            ("authorization", bearer.as_str()),
            ("x-request-id", id.as_str()),
        ];
        let body = json!({"html": "<p>private</p>"});
        let refused = test
            .call_with(&logged.api, "POST", path, Some(body), &headers)
            .await
            .expect(403);
        assert!(refused["message"].is_string(), "{refused}");
        flare_observe::flush_request_logs(&test.app).await;
        let log = logged
            .call("GET", &format!("/logs/{id}"), Value::Null, 200)
            .await;
        assert_eq!(
            log["response_body"]["message"], refused["message"],
            "{path}"
        );
        assert_eq!(log["response_body"]["name"], name);
        assert_eq!(log["query"], json!({}), "{path}");
        assert!(!log.to_string().contains("private"), "{log}");
        reasons.push(refused["message"].clone());
    }
    let last: Option<String> = sqlx::query_scalar(
        "select response_body->>'message' from request_logs where path = '/v1/emails' and status = 403",
    )
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert_eq!(json!(last), reasons[0]);
    let groups = logged.call("GET", "/logs/errors", Value::Null, 200).await;
    let found = groups["data"].as_array().unwrap();
    assert!(
        found.iter().any(|group| group["endpoint"] == "/v1/emails"
            && group["name"] == "invalid_permission"
            && group["example"]["message"] == reasons[0]),
        "{groups}"
    );
}

async fn refused(bench: &Bench, environment: uuid::Uuid, status: i32, message: Value) {
    sqlx::query(
        "insert into request_logs(id, org_id, environment_id, method, path, route, status, latency_ms, response_body)
         values (gen_random_uuid(), $1, $2, 'POST', '/emails', '/emails', $3, 1,
            jsonb_build_object('name', 'validation_error', 'message', $4::jsonb))",
    )
    .bind(bench.test.org_id)
    .bind(environment)
    .bind(status)
    .bind(message)
    .execute(&bench.test.app.db)
    .await
    .unwrap();
}

#[tokio::test]
async fn each_mistake_is_one_group_whatever_values_it_names() {
    let bench = Bench::new(&[]).await;
    let long = "x".repeat(150);
    let mistakes = [
        vec![
            json!("The `to` address `ada@example.org` is wrong."),
            json!("The `to` address `Grace.H+1@mail.example.org` is wrong."),
            json!("The `to` address `bob@x.io` is wrong."),
        ],
        vec![json!("The `to` field is missing."); 2],
        vec![json!("The `from` field is missing.")],
        vec![
            json!(format!("There is no template {}.", uuid::Uuid::new_v4())),
            json!(format!(
                "There is no template {}.",
                uuid::Uuid::new_v4().to_string().to_uppercase()
            )),
        ],
        vec![
            json!("The key re_9aZ81kQmP02xLs77 is unknown."),
            json!("The key re_Zz4410bbQQpLm2x81 is unknown."),
        ],
        vec![
            json!("You sent 51 of 50 at 2026-12-20T08:12:44.120Z."),
            json!("You sent 1,200 of 9 at 2026-12-21T19:02:01.004Z."),
        ],
        vec![
            json!("Could not read https://a.example.org/x?y=1 today."),
            json!("Could not read http://b.example.org today."),
        ],
        vec![
            json!(["The `cc` is wrong.", "Second"]),
            json!("The `cc` is wrong."),
        ],
        vec![
            json!(format!("{long} {}", "a".repeat(400))),
            json!(format!("{long} {}", "b".repeat(300))),
        ],
        vec![Value::Null; 2],
    ];
    for message in mistakes.iter().flatten() {
        refused(&bench, bench.test.development, 422, message.clone()).await;
    }
    refused(
        &bench,
        bench.test.development,
        400,
        json!("The `to` field is missing."),
    )
    .await;
    refused(
        &bench,
        bench.test.production,
        422,
        json!("Of another environment."),
    )
    .await;
    let found = bench.get("/logs/errors").await;
    let mut counts: Vec<i64> = found["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["count"].as_i64().unwrap())
        .collect();
    counts.sort_unstable();
    assert_eq!(counts, [1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3], "{found}");
    assert!(!found.to_string().contains("another environment"));
    let first = &found["data"][0];
    assert_eq!(first["count"], 3);
    assert_eq!(
        first["example"]["message"],
        "The `to` address `bob@x.io` is wrong."
    );
    let whole = format!("{long} {}", "b".repeat(300));
    let rows = found["data"].as_array().unwrap();
    assert!(rows.iter().any(|row| row["example"]["message"] == whole));
}

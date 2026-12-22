use crate::shared::{Api, Stranger};
use flare_core::testing::TestResponse;
use serde_json::{Value, json};
use uuid::Uuid;

const BATCH_LIMIT: usize = 100;

fn email(changes: Value) -> Value {
    let mut email = json!({
        "from": "Acme <team@example.com>", "to": "ada@example.org", "subject": "Hello", "text": "Hi Ada",
    });
    email
        .as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    email
}

async fn send(api: &Api, changes: Value) -> String {
    let sent = api.post("/v1/emails", email(changes), 201).await;
    assert_eq!(sent.as_object().unwrap().len(), 1);
    sent["id"].as_str().unwrap().to_owned()
}

async fn with_key(api: &Api, idempotency_key: &str, path: &str, body: Value) -> TestResponse {
    api.test
        .call_with(
            &api.router,
            "POST",
            path,
            Some(body),
            &[
                ("authorization", &format!("Bearer {}", api.test.key)),
                ("idempotency-key", idempotency_key),
            ],
        )
        .await
}

async fn audited(api: &Api, action: &str) -> i64 {
    sqlx::query_scalar("select count(*) from audit_logs where action = $1")
        .bind(action)
        .fetch_one(&api.test.app.db)
        .await
        .unwrap()
}

async fn emitted(api: &Api, kind: &str) -> i64 {
    sqlx::query_scalar("select count(*) from event_outbox where type = $1")
        .bind(kind)
        .fetch_one(&api.test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_email_is_accepted_listed_and_read() {
    let api = Api::new().await;
    let id = send(
        &api,
        json!({"attachments": [{"filename": "a.txt", "content": "aGk="}], "tags": [{"name": "kind", "value": "receipt"}]}),
    )
    .await;
    let listed = api.get("/v1/emails").await;
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], id);
    assert_eq!(listed[0]["from"], "Acme <team@example.com>");
    assert_eq!(listed[0]["subject"], "Hello");
    assert_eq!(listed[0]["status"], "queued");
    let read = api.get(&format!("/v1/emails/{id}")).await;
    assert_eq!(read["request"]["text"], "Hi Ada");
    assert_eq!(read["request"]["to"], json!(["ada@example.org"]));
    assert_eq!(read["request"]["attachments"][0]["filename"], "a.txt");
    assert_eq!(
        read["recipients"],
        json!([{"address": "ada@example.org", "kind": "to", "status": "queued"}])
    );
    assert_eq!(read["events"], json!([]));
    assert_eq!(read["attempts"], json!([]));
    let source = api.get(&format!("/v1/emails/{id}/source")).await;
    assert!(source["source"].as_str().unwrap().contains("Hi Ada"));
    api.call("GET", "/v1/emails/nope", None).await.expect(400);
    api.call("GET", &format!("/v1/emails/{}", Uuid::new_v4()), None)
        .await
        .expect(404);
}

#[tokio::test]
async fn emails_outside_the_documented_shape_are_refused() {
    let api = Api::new().await;
    let many: Vec<String> = (0..51).map(|n| format!("u{n}@example.org")).collect();
    for changes in [
        json!({"track": true}),
        json!({"to": []}),
        json!({"to": many}),
        json!({"to": "Team: a@example.org, b@example.org;"}),
        json!({"from": "evil@evil.example, Acme <team@example.com>"}),
        json!({"subject": "Hi\r\nBcc: x@example.com"}),
        json!({"headers": {"Bcc": "x@example.com"}}),
        json!({"headers": {"X-Flare-Id": "x"}}),
        json!({"attachments": [{"content": "aGk="}]}),
        json!({"tags": [{"name": "a", "value": "b", "extra": true}]}),
        json!({"template": {"id": Uuid::new_v4()}}),
        json!({"scheduled_at": "2020-01-01T00:00:00Z"}),
        json!({"scheduled_at": "2030-01-01T00:00:00"}),
    ] {
        api.post("/v1/emails", email(changes), 422).await;
    }
    let rows: i64 = sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&api.test.app.db)
        .await
        .unwrap();
    assert_eq!(rows, 0);
}

#[tokio::test]
async fn a_repeated_key_returns_the_first_answer() {
    let api = Api::new().await;
    let first = with_key(&api, "order-1", "/v1/emails", email(json!({})))
        .await
        .expect(201);
    let again = with_key(&api, "order-1", "/v1/emails", email(json!({})))
        .await
        .expect(201);
    assert_eq!(first, again);
    with_key(
        &api,
        "order-1",
        "/v1/emails",
        email(json!({"subject": "Other"})),
    )
    .await
    .expect(409);
    with_key(&api, &"k".repeat(257), "/v1/emails", email(json!({})))
        .await
        .expect(422);
}

#[tokio::test]
async fn a_batch_is_strict_unless_it_says_permissive() {
    let api = Api::new().await;
    let good = email(json!({}));
    let bad = email(json!({"track": true}));
    let sent = api.post("/v1/emails/batch", json!([good, good]), 201).await;
    assert_eq!(sent["data"].as_array().unwrap().len(), 2);
    assert_eq!(sent["errors"], json!([]));
    api.post("/v1/emails/batch", json!([good, bad]), 422).await;
    let mixed = api
        .post(
            "/v1/emails/batch",
            json!({"emails": [bad, good], "validation": "permissive"}),
            201,
        )
        .await;
    assert_eq!(mixed["data"].as_array().unwrap().len(), 1);
    assert_eq!(mixed["errors"][0]["index"], 0);
    for body in [
        json!({"emails": []}),
        json!({"emails": vec![&good; BATCH_LIMIT + 1]}),
        json!({"emails": [good], "validation": "loose"}),
        json!({"emails": [good], "extra": 1}),
        json!({}),
    ] {
        api.post("/v1/emails/batch", body, 400).await;
    }
    api.post("/v1/emails/batch", json!([]), 422).await;
}

#[tokio::test]
async fn a_schedule_moves_and_cancels_until_delivery_starts() {
    let api = Api::new().await;
    let id = send(&api, json!({"scheduled_at": "in 1 hour"})).await;
    let path = format!("/v1/emails/{id}");
    let moved = api
        .call("PATCH", &path, Some(json!({"scheduled_at": "in 2 hours"})))
        .await
        .expect(200);
    assert_eq!(moved, json!({"id": id, "status": "scheduled"}));
    for (body, status) in [
        (json!({"scheduled_at": "yesterday"}), 422),
        (json!({"scheduled_at": 5}), 400),
        (json!({"scheduled_at": "in 1 hour", "to": "x"}), 400),
        (json!({}), 400),
    ] {
        api.call("PATCH", &path, Some(body)).await.expect(status);
    }
    let cancel = format!("{path}/cancel");
    let canceled = api.call("POST", &cancel, None).await.expect(201);
    assert_eq!(canceled, json!({"id": id, "status": "canceled"}));
    api.call("POST", &cancel, None).await.expect(409);
    api.call("PATCH", &path, Some(json!({"scheduled_at": "in 1 hour"})))
        .await
        .expect(409);
    assert_eq!(emitted(&api, "email.canceled").await, 1);
}

#[tokio::test]
async fn a_sending_key_stays_inside_its_domain_and_reads_nothing() {
    let api = Api::new().await;
    let tenant = api.test.tenant();
    let other = api.test.create_domain(tenant, "other.com").await;
    let id = send(&api, json!({"scheduled_at": "in 1 hour"})).await;
    let (_, scoped) = api
        .test
        .create_key(tenant, "sending_access", Some(other))
        .await;
    api.call_as(&scoped, "POST", "/v1/emails", Some(email(json!({}))))
        .await
        .expect(403);
    api.call_as(&scoped, "POST", &format!("/v1/emails/{id}/cancel"), None)
        .await
        .expect(404);
    for path in [
        "/v1/emails".to_owned(),
        format!("/v1/emails/{id}"),
        format!("/v1/emails/{id}/source"),
        "/v1/domains".into(),
        "/v1/sending-policy".into(),
        "/v1/suppressions".into(),
    ] {
        api.call_as(&scoped, "GET", &path, None).await.expect(403);
    }
}

#[tokio::test]
async fn viewers_cannot_write_and_strangers_find_nothing() {
    let api = Api::new().await;
    let id = send(&api, json!({"scheduled_at": "in 1 hour"})).await;
    let viewer = api.viewer().await;
    let domain = format!("/v1/domains/{}", api.test.domain_id);
    let writes = [
        ("POST", "/v1/emails".to_owned(), Some(email(json!({})))),
        ("POST", "/v1/emails/batch".into(), Some(json!([]))),
        (
            "PATCH",
            format!("/v1/emails/{id}"),
            Some(json!({"scheduled_at": "in 1 hour"})),
        ),
        ("POST", format!("/v1/emails/{id}/cancel"), None),
        (
            "POST",
            "/v1/domains".into(),
            Some(json!({"name": "new.com"})),
        ),
        ("PATCH", domain.clone(), Some(json!({"sending": true}))),
        ("POST", format!("{domain}/verify"), None),
        (
            "POST",
            "/v1/suppressions".into(),
            Some(json!({"email": "a@example.org"})),
        ),
        ("DELETE", "/v1/suppressions/a@example.org".into(), None),
    ];
    for (method, path, body) in writes {
        api.call_as(&viewer, method, &path, body).await.expect(403);
    }
    let Stranger { key, .. } = api.stranger().await;
    for (method, path, body) in [
        ("GET", format!("/v1/emails/{id}"), None),
        ("GET", format!("/v1/emails/{id}/source"), None),
        ("POST", format!("/v1/emails/{id}/cancel"), None),
        ("GET", domain.clone(), None),
        ("PATCH", domain.clone(), Some(json!({"sending": true}))),
        ("POST", format!("{domain}/verify"), None),
    ] {
        api.call_as(&key, method, &path, body).await.expect(404);
    }
    assert_eq!(
        api.call_as(&key, "GET", "/v1/emails", None)
            .await
            .expect(200),
        json!([])
    );
}

#[tokio::test]
async fn refusals_of_the_sending_policy_keep_their_code() {
    let api = Api::new().await;
    let tenant = flare_core::Tenant {
        environment_id: api.test.production,
        ..api.test.tenant()
    };
    api.test.create_domain(tenant, "live.com").await;
    sqlx::query("insert into environment_settings(org_id, environment_id, delivery_mode) values ($1, $2, 'live')")
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    api.execute("update sending_policies set state = 'pending_review'")
        .await;
    let (_, key) = api.test.create_key(tenant, "full_access", None).await;
    let refused = |from: &'static str| {
        let (api, key) = (&api, &key);
        async move {
            let body = email(json!({"from": from}));
            api.call_as(key, "POST", "/v1/emails", Some(body))
                .await
                .expect(403)
        }
    };
    assert_eq!(refused("a@live.com").await["code"], "sending_not_approved");
    assert_eq!(refused("a@nobody.com").await["code"], "domain_unverified");
}

#[tokio::test]
async fn the_policy_shows_limits_and_use() {
    let api = Api::new().await;
    let limits = api.get("/v1/email-capabilities").await;
    assert_eq!(limits["attachment_max_count"], 50);
    assert_eq!(limits["mime_max_bytes"], api.test.app.config.mime_max_bytes);
    let policy = api.get("/v1/sending-policy").await;
    assert_eq!(policy["state"], "approved");
    assert_eq!(policy["daily_limit"], 1_000_000);
    assert_eq!(policy["hard_bounce_rate"], 0.05);
    assert_eq!(policy["usage"], json!({"reserved": 0, "sent_24h": 0}));
    assert_eq!(
        policy["feedback"],
        json!({"recipients_24h": 0, "hard_bounces": 0, "complaints": 0, "unknown": 0, "latest_at": null})
    );
    assert!(policy.get("feedback_reviewed_at").is_none());
}

#[tokio::test]
async fn a_domain_is_added_changed_and_checked_again() {
    let api = Api::new().await;
    let created = api
        .post(
            "/v1/domains",
            json!({"name": " Mail.Acme.com ", "receiving": true}),
            201,
        )
        .await;
    assert_eq!(created["name"], "mail.acme.com");
    let records = created["records"].as_array().unwrap();
    assert!(records.iter().any(|record| record["purpose"] == "dkim"));
    assert!(records.iter().all(|record| record["status"] == "pending"));
    let path = format!("/v1/domains/{}", created["id"].as_str().unwrap());
    let read = api.get(&path).await;
    assert_eq!(read["ownership_status"], read["status"]);
    assert_eq!(read["tracking_subdomain"], "track");
    assert_eq!(read["readiness"]["environment"], "Development");
    assert_eq!(
        read["readiness"]["blockers"],
        json!(["approved_route_unavailable"])
    );
    api.post("/v1/domains", json!({"name": "mail.acme.com"}), 409)
        .await;
    for body in [
        json!({"name": "localhost"}),
        json!({"name": "https://acme.com"}),
        json!({"name": "acme.com", "tls": "enforced"}),
        json!({"name": "acme.com", "sending": null}),
        json!({"name": "acme.com", "tracking_subdomain": "a.b"}),
        json!({}),
    ] {
        api.post("/v1/domains", body, 400).await;
    }
    api.post(
        "/v1/domains",
        json!({"name": "tls.com", "enforce_tls": true}),
        422,
    )
    .await;
    sqlx::query("update domains set status = 'verified', verification_attempts = 4, next_check_at = now() + interval '1 day' where name = 'mail.acme.com'")
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let changed = api
        .call("PATCH", &path, Some(json!({"click_tracking": true})))
        .await
        .expect(200);
    assert_eq!(changed["status"], "pending");
    assert!(changed.get("name").is_none());
    assert!(
        changed["records"]
            .as_array()
            .unwrap()
            .iter()
            .any(|record| record["purpose"] == "tracking")
    );
    for body in [json!({"name": "x.com"}), json!({"sending": null})] {
        api.call("PATCH", &path, Some(body)).await.expect(400);
    }
    let queued = api
        .call("POST", &format!("{path}/verify"), None)
        .await
        .expect(201);
    assert_eq!(queued["status"], "pending");
    let due: bool = sqlx::query_scalar(
        "select next_check_at <= now() and verification_attempts = 0 from domains where name = 'mail.acme.com'",
    )
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    assert!(due);
    assert_eq!(audited(&api, "domain.created").await, 1);
    assert_eq!(audited(&api, "domain.updated").await, 1);
    assert_eq!(emitted(&api, "domain.created").await, 1);
}

#[tokio::test]
async fn suppressions_are_added_counted_and_removed() {
    let api = Api::new().await;
    for _ in 0..2 {
        let added = api
            .post("/v1/suppressions", json!({"email": "Ada@Example.org"}), 201)
            .await;
        assert_eq!(added, json!({"email": "ada@example.org"}));
    }
    assert_eq!(audited(&api, "suppression.created").await, 1);
    for (address, protected) in [("gone@example.org", true), ("soft@example.org", false)] {
        sqlx::query("insert into suppressions(org_id, address, reason, protected) values ($1, $2, 'hard_bounce', $3)")
            .bind(api.test.org_id)
            .bind(address)
            .bind(protected)
            .execute(&api.test.app.db)
            .await
            .unwrap();
        api.call("DELETE", &format!("/v1/suppressions/{address}"), None)
            .await
            .expect(409);
    }
    assert_eq!(
        api.get("/v1/suppressions/summary").await,
        json!({"total": 3, "reasons": [{"reason": "hard_bounce", "count": 2}, {"reason": "manual", "count": 1}]})
    );
    let listed = api.get("/v1/suppressions").await;
    assert_eq!(listed.as_array().unwrap().len(), 3);
    assert_eq!(listed[2]["email"], "ada@example.org");
    for _ in 0..2 {
        let removed = api
            .call("DELETE", "/v1/suppressions/ada%40example.org", None)
            .await
            .expect(200);
        assert_eq!(
            removed,
            json!({"email": "ada@example.org", "deleted": true})
        );
    }
    assert_eq!(audited(&api, "suppression.removed").await, 2);
    api.call("DELETE", "/v1/suppressions/nobody", None)
        .await
        .expect(400);
    for body in [
        json!({"email": "Ada <ada@example.org>"}),
        json!({"email": 1}),
        json!({"email": "a@example.org", "reason": "manual"}),
    ] {
        api.post("/v1/suppressions", body, 400).await;
    }
    let Stranger { key, .. } = api.stranger().await;
    assert_eq!(
        api.call_as(&key, "GET", "/v1/suppressions", None)
            .await
            .expect(200),
        json!([])
    );
}

use crate::shared::{Api, email, ids};
use axum::http::StatusCode;
use chrono::Utc;
use flare_delivery::events::{DeliveryEvent, EventKind, record};
use serde_json::{Value, json};
use uuid::Uuid;

async fn count(api: &Api) -> i64 {
    sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&api.test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn an_email_reads_back_in_the_shape_resend_uses() {
    let api = Api::new().await;
    let sent = api
        .post(
            "/emails",
            email(json!({"cc": "bob@example.org", "replyTo": "help@example.com", "tags": [{"name": "plan", "value": "pro"}]})),
            200,
        )
        .await;
    let id = sent["id"].as_str().unwrap();
    let found = api.get(&format!("/emails/{id}")).await;
    assert_eq!(found["object"], "email");
    assert_eq!(found["id"], id);
    assert_eq!(found["from"], "Acme <team@example.com>");
    assert_eq!(found["to"], json!(["ada@example.org"]));
    assert_eq!(found["cc"], json!(["bob@example.org"]));
    assert_eq!(found["bcc"], Value::Null);
    assert_eq!(found["reply_to"], json!(["help@example.com"]));
    assert_eq!(found["subject"], "Hello");
    assert_eq!(found["html"], "<p>Hi Ada</p>");
    assert_eq!(found["text"], Value::Null);
    assert_eq!(found["scheduled_at"], Value::Null);
    assert_eq!(found["last_event"], "queued");
    assert_eq!(found["tags"], json!([{"name": "plan", "value": "pro"}]));
    assert_eq!(found["message_id"], format!("<{id}@example.com>"));
    assert_eq!(found["recipients"].as_array().unwrap().len(), 2);
    let listed = api.get("/emails").await;
    assert_eq!(listed["object"], "list");
    assert_eq!(listed["has_more"], false);
    assert_eq!(listed["data"][0]["id"], id);
    assert!(listed["data"][0].get("html").is_none());
}

#[tokio::test]
async fn a_repeated_idempotency_key_sends_once() {
    let api = Api::new().await;
    let headers = [("idempotency-key", "order-1")];
    let send = |subject: &str| {
        let body = email(json!({ "subject": subject }));
        let api = &api;
        async move {
            api.test
                .call_with(&api.router, "POST", "/emails", Some(body), &headers)
                .await
        }
    };
    let (first, second) = tokio::join!(send("Receipt"), send("Receipt"));
    assert_eq!(first.expect(200)["id"], second.expect(200)["id"]);
    assert_eq!(count(&api).await, 1);
    let reused = send("Another").await.expect(409);
    assert_eq!(reused["name"], "invalid_idempotent_request");
}

#[tokio::test]
async fn batches_are_strict_unless_asked_to_be_permissive() {
    let api = Api::new().await;
    let batch = json!([email(json!({})), email(json!({"to": "nobody"}))]);
    let strict = api.call("POST", "/emails/batch", Some(batch.clone())).await;
    assert_eq!(strict.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(count(&api).await, 0);
    let permissive = api
        .test
        .call_with(
            &api.router,
            "POST",
            "/emails/batch",
            Some(batch.clone()),
            &[("x-batch-validation", "permissive")],
        )
        .await
        .expect(200);
    assert_eq!(permissive["data"].as_array().unwrap().len(), 1);
    assert_eq!(permissive["errors"][0]["index"], 1);
    assert!(permissive["errors"][0]["message"].is_string());
    assert_eq!(count(&api).await, 1);
    api.test
        .call_with(
            &api.router,
            "POST",
            "/emails/batch",
            Some(batch),
            &[("x-batch-validation", "maybe")],
        )
        .await
        .expect(422);
}

#[tokio::test]
async fn lists_filter_and_page_in_both_directions() {
    let api = Api::new().await;
    let invoice = api
        .send(json!({"subject": "Invoice 100% due", "to": "bob@example.org", "tags": [{"name": "kind", "value": "bill"}]}))
        .await
        .to_string();
    let mut others = Vec::new();
    for index in 0..4 {
        others.push(
            api.send(json!({"subject": format!("News {index}")}))
                .await
                .to_string(),
        );
    }
    others.reverse();
    for query in [
        "to=BOB@example.org",
        "subject=100%25%20due",
        "q=invoice",
        "q=bob@",
        "tag=kind:bill",
        "tag=kind",
    ] {
        assert_eq!(
            ids(&api.get(&format!("/emails?{query}")).await),
            [invoice.as_str()],
            "{query}"
        );
    }
    assert!(ids(&api.get("/emails?subject=100_").await).is_empty());
    assert!(ids(&api.get("/emails?status=delivered").await).is_empty());
    assert_eq!(ids(&api.get("/emails?status=queued").await).len(), 5);
    let domain = api.test.domain_id;
    assert_eq!(
        ids(&api
            .get(&format!("/emails?domain_id={domain}&from=team@example.com"))
            .await)
        .len(),
        5
    );
    assert!(ids(&api.get("/emails?created_before=2020-01-01T00:00:00Z").await).is_empty());
    let first = api.get("/emails?limit=2").await;
    assert_eq!(ids(&first), others[..2]);
    assert_eq!(first["has_more"], true);
    let next = api
        .get(&format!("/emails?limit=2&after={}", others[1]))
        .await;
    assert_eq!(ids(&next), others[2..]);
    let back = api
        .get(&format!("/emails?limit=2&before={}", others[2]))
        .await;
    assert_eq!(ids(&back), others[..2]);
    api.call("GET", "/emails?limit=0", None).await.expect(422);
}

#[tokio::test]
async fn scheduled_emails_move_and_cancel() {
    let api = Api::new().await;
    let id = api.send(json!({"scheduled_at": "in 2 hours"})).await;
    let path = format!("/emails/{id}");
    assert_eq!(api.get(&path).await["last_event"], "scheduled");
    let moved = api
        .call(
            "PATCH",
            &path,
            Some(json!({"scheduled_at": "2099-01-01T00:00:00Z"})),
        )
        .await;
    assert_eq!(moved.status, StatusCode::UNPROCESSABLE_ENTITY);
    let moved = api
        .call("PATCH", &path, Some(json!({"scheduledAt": "in 1 day"})))
        .await
        .expect(200);
    assert_eq!(moved, json!({"object": "email", "id": id}));
    let canceled = api.post(&format!("{path}/cancel"), json!({}), 200).await;
    assert_eq!(canceled, json!({"object": "email", "id": id}));
    assert_eq!(api.get(&path).await["last_event"], "canceled");
}

#[tokio::test]
async fn dry_runs_and_checks_send_nothing() {
    let api = Api::new().await;
    let dry = api
        .post("/emails?dry_run=true", email(json!({})), 200)
        .await;
    assert_eq!(dry["dry_run"], true);
    assert_eq!(dry["recipients"][0]["address"], "ada@example.org");
    assert!(dry.get("id").is_none());
    let error = api
        .post("/emails?dry_run=true", email(json!({"to": "nobody"})), 422)
        .await;
    assert_eq!(error["statusCode"], 422);
    let clean = api
        .post("/emails/check", email(json!({"html": "<p>Hi Ada, your report for November is ready to read in your account.</p>", "text": "Hi Ada, your report for November is ready to read in your account."})), 200)
        .await;
    let spam = api
        .post("/emails/check", email(json!({"from": "no-reply@example.com", "subject": "ACT NOW!!! 100% FREE", "html": "<script>x</script><a href=\"http://bit.ly/x\">https://bank.com</a>"})), 200)
        .await;
    assert_eq!(clean["object"], "email_check");
    assert!(
        clean["score"].as_i64() > spam["score"].as_i64(),
        "{clean} {spam}"
    );
    assert!(spam["findings"][0]["fix"].is_string());
    let missing = api
        .post("/emails/check", json!({"from": "team@example.com", "to": "ada@example.org", "template": {"id": "welcome"}}), 404)
        .await;
    assert_eq!(missing["name"], "not_found");
    assert_eq!(count(&api).await, 0);
    let events: i64 = sqlx::query_scalar("select count(*) from event_outbox")
        .fetch_one(&api.test.app.db)
        .await
        .unwrap();
    assert_eq!(events, 0);
}

#[tokio::test]
async fn an_email_can_be_sent_again_with_its_files() {
    let api = Api::new().await;
    let id = api
        .send(json!({"cc": "bob@example.org", "attachments": [{"filename": "a.txt", "content": "aGVsbG8="}]}))
        .await;
    let again = api
        .post(
            &format!("/emails/{id}/resend"),
            json!({"to": "eve@example.org"}),
            200,
        )
        .await;
    assert_ne!(again["id"], json!(id));
    let copy = api
        .get(&format!("/emails/{}", again["id"].as_str().unwrap()))
        .await;
    assert_eq!(copy["to"], json!(["eve@example.org"]));
    assert_eq!(copy["cc"], Value::Null);
    assert_eq!(copy["html"], "<p>Hi Ada</p>");
    let url = copy["attachments"][0]["download_url"].as_str().unwrap();
    assert_eq!(&api.open(url).await.bytes[..], b"hello");
    api.execute("update messages set request = request - 'html'")
        .await;
    let gone = api
        .post(&format!("/emails/{id}/resend"), json!({}), 422)
        .await;
    assert!(gone["hint"].as_str().unwrap().contains("store_content"));
}

#[tokio::test]
async fn attachment_links_are_signed_and_never_render() {
    let api = Api::new().await;
    let id = api
        .send(json!({"attachments": [{"filename": "page.html", "content": "PGgxPkhpPC9oMT4=", "content_type": "text/html"}, {"filename": "b.txt", "content": "Yg=="}]}))
        .await;
    let listed = api.get(&format!("/emails/{id}/attachments")).await;
    assert_eq!(listed["object"], "list");
    let file = &listed["data"][0];
    assert_eq!(file["filename"], "page.html");
    assert_eq!(file["size"], 11);
    assert_eq!(file["content_type"], "text/html");
    let single = api
        .get(&format!(
            "/emails/{id}/attachments/{}",
            file["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(single["object"], "attachment");
    let url = single["download_url"].as_str().unwrap();
    let download = api.open(url).await;
    assert_eq!(download.status, StatusCode::OK);
    assert_eq!(&download.bytes[..], b"<h1>Hi</h1>");
    let disposition = download.headers["content-disposition"].to_str().unwrap();
    assert!(disposition.starts_with("attachment"), "{disposition}");
    assert_eq!(download.headers["x-content-type-options"], "nosniff");
    let (base, token) = url.rsplit_once('/').unwrap();
    let flipped = if token.starts_with('A') { "B" } else { "A" };
    let forged = api.open(&format!("{base}/{flipped}{}", &token[1..])).await;
    assert_eq!(forged.status, StatusCode::NOT_FOUND);
    let share = api
        .post(&format!("/emails/{id}/share"), json!({}), 200)
        .await;
    let share_token = share["url"].as_str().unwrap().rsplit('/').next().unwrap();
    let swapped = api.open(&format!("{base}/{share_token}")).await;
    assert_eq!(swapped.status, StatusCode::NOT_FOUND);
    api.call(
        "GET",
        &format!("/emails/{id}/attachments/{}", Uuid::new_v4()),
        None,
    )
    .await
    .expect(404);
}

#[tokio::test]
async fn shared_previews_cannot_run_scripts() {
    let api = Api::new().await;
    let id = api
        .send(json!({"subject": "<b>Hi</b>", "html": "<script>alert(1)</script><a href=\"https://example.com\">x</a>"}))
        .await;
    let path = format!("/emails/{id}/share");
    let shared = api.post(&path, json!({"expires_in": "10m"}), 200).await;
    assert_eq!(shared["object"], "email");
    let url = shared["url"].as_str().unwrap();
    let page = api.open(url).await;
    assert_eq!(page.status, StatusCode::OK);
    let html = String::from_utf8_lossy(&page.bytes).into_owned();
    assert!(html.contains("&lt;b&gt;Hi&lt;/b&gt;") && !html.contains("<script>"));
    assert!(html.contains("sandbox=\"allow-popups allow-popups-to-escape-sandbox\""));
    let policy = page.headers["content-security-policy"].to_str().unwrap();
    assert!(policy.starts_with("default-src 'none'") && !policy.contains("script-src"));
    let content = api.open(&format!("{url}/content")).await;
    let policy = content.headers["content-security-policy"].to_str().unwrap();
    assert!(policy.starts_with("sandbox ") && policy.contains("default-src 'none'"));
    assert!(!policy.contains("allow-scripts") && !policy.contains("allow-same-origin"));
    assert!(String::from_utf8_lossy(&content.bytes).contains("noopener noreferrer"));
    let brief = api.post(&path, json!({"expires_in": "1s"}), 200).await;
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let expired = api.open(brief["url"].as_str().unwrap()).await;
    assert!(expired.status.is_client_error());
    assert!(!String::from_utf8_lossy(&expired.bytes).contains("<iframe"));
    for expires_in in ["3 days", "0s", "soon"] {
        api.post(&path, json!({ "expires_in": expires_in }), 422)
            .await;
    }
    let unknown = api.open(&format!("{url}x")).await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn the_timeline_merges_every_source_in_order() {
    let api = Api::new().await;
    let id = api.send(json!({})).await;
    let tenant = api.test.tenant();
    let attempt: Uuid = sqlx::query_scalar(
        "insert into transport_attempts(org_id, environment_id, message_id, ordinal, provider, status, recipients, started_at, finished_at)
         values ($1, $2, $3, 1, 'direct', 'accepted', '[]', now() + interval '1 second', now() + interval '3 seconds') returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    sqlx::query(
        "insert into smtp_exchanges(org_id, environment_id, message_id, attempt_id, destination, host, outcome, steps, duration_ms, created_at)
         values ($1, $2, $3, $4, 'example.org', 'mx.example.org', 'accepted',
            '[{\"name\": \"EHLO\", \"code\": 250, \"reply\": \"ok\", \"ms\": 10}, {\"name\": \"DATA\", \"code\": 250, \"reply\": \"queued\", \"ms\": 20}]',
            500, now() + interval '2500 milliseconds')",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .bind(attempt)
    .execute(&api.test.app.db)
    .await
    .unwrap();
    let timeline = api.get(&format!("/emails/{id}/timeline")).await;
    let entries = timeline["data"].as_array().unwrap();
    let kinds: Vec<&str> = entries
        .iter()
        .map(|entry| entry["type"].as_str().unwrap())
        .filter(|kind| !kind.starts_with("email."))
        .collect();
    assert_eq!(
        kinds,
        [
            "attempt.started",
            "smtp.step",
            "smtp.step",
            "attempt.finished"
        ],
        "{timeline}"
    );
    assert_eq!(
        entries
            .iter()
            .find(|entry| entry["type"] == "smtp.step")
            .unwrap()["summary"],
        "EHLO (mx.example.org) 250 ok"
    );
    let content = api.get(&format!("/emails/{id}/content")).await;
    assert!(content["raw"].as_str().unwrap().contains("DKIM-Signature"));
}

#[tokio::test]
async fn the_timeline_names_who_opened_and_with_what() {
    let api = Api::new().await;
    let id = api.send(json!({})).await;
    let phone =
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148";
    sqlx::query(
        "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
         select org_id, environment_id, id, 'tracking', kind || $2, kind, 'ada@example.org', data
         from messages, (values
            ('opened', jsonb_build_object('open', jsonb_build_object('userAgent', $3::text))),
            ('clicked', '{\"click\": {\"userAgent\": \"curl/8\", \"link\": \"https://acme.com\"}, \"automated\": true}')
         ) as event(kind, data) where id = $1",
    )
    .bind(id)
    .bind(id.to_string())
    .bind(phone)
    .execute(&api.test.app.db)
    .await
    .unwrap();
    let timeline = api.get(&format!("/emails/{id}/timeline")).await;
    let entry = |kind: &str| {
        let entries = timeline["data"].as_array().unwrap();
        entries.iter().find(|entry| entry["type"] == kind).unwrap()
    };
    let opened = entry("email.opened");
    assert_eq!(opened["summary"], "Opened in Apple Mail on iOS");
    assert_eq!(opened["data"]["open"]["device"], "mobile");
    assert_eq!(opened["data"]["open"]["actor"], "person");
    let clicked = entry("email.clicked");
    assert_eq!(
        clicked["summary"],
        "Link clicked by a machine, not a person: https://acme.com"
    );
}

#[tokio::test]
async fn the_timeline_says_that_captured_mail_never_left() {
    let api = Api::new().await;
    let id = api.send(json!({})).await;
    let sent = DeliveryEvent {
        tenant: api.test.tenant(),
        message_id: id,
        recipient: None,
        kind: EventKind::Sent,
        source: "test".into(),
        source_id: id.to_string(),
        occurred_at: Utc::now(),
        data: json!({}),
    };
    record(&api.test.app, sent).await.unwrap();
    let summary = async || {
        let timeline = api.get(&format!("/emails/{id}/timeline")).await;
        let entries = timeline["data"].as_array().unwrap();
        let sent = entries.iter().find(|entry| entry["type"] == "email.sent");
        sent.unwrap()["summary"].as_str().unwrap().to_owned()
    };
    assert!(summary().await.contains("nothing left this server"));
    sqlx::query("update messages set sandbox = false where id = $1")
        .bind(id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    assert!(summary().await.contains("mail server"));
}

#[tokio::test]
async fn limited_keys_and_other_tenants_see_nothing() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let id = api
        .send(json!({"scheduled_at": "in 1 hour", "attachments": [{"filename": "a.txt", "content": "aGk="}]}))
        .await;
    let attachment = api.get(&format!("/emails/{id}/attachments")).await["data"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let (_, sender) = api
        .test
        .create_key(
            api.test.tenant(),
            "sending_access",
            Some(api.test.domain_id),
        )
        .await;
    let other_domain = api.test.create_domain(api.test.tenant(), "other.com").await;
    let (_, other_sender) = api
        .test
        .create_key(api.test.tenant(), "sending_access", Some(other_domain))
        .await;
    let reads = [
        ("GET", format!("/emails/{id}"), None),
        (
            "PATCH",
            format!("/emails/{id}"),
            Some(json!({"scheduled_at": "in 2 hours"})),
        ),
        ("POST", format!("/emails/{id}/cancel"), Some(json!({}))),
        ("POST", format!("/emails/{id}/resend"), Some(json!({}))),
        ("POST", format!("/emails/{id}/share"), Some(json!({}))),
        ("GET", format!("/emails/{id}/content"), None),
        ("GET", format!("/emails/{id}/timeline"), None),
        ("GET", format!("/emails/{id}/attachments"), None),
        (
            "GET",
            format!("/emails/{id}/attachments/{attachment}"),
            None,
        ),
        ("GET", format!("/test-inbox/{id}"), None),
    ];
    for (method, path, body) in reads {
        let foreign = api
            .call_as(&stranger.key, method, &path, body.clone())
            .await;
        assert_eq!(foreign.status, StatusCode::NOT_FOUND, "{method} {path}");
        let limited = api.call_as(&sender, method, &path, body).await;
        assert_eq!(limited.status, StatusCode::UNAUTHORIZED, "{method} {path}");
        assert_eq!(limited.json["name"], "restricted_api_key");
    }
    let listed = api.call_as(&stranger.key, "GET", "/emails", None).await;
    assert!(ids(&listed.expect(200)).is_empty());
    assert_eq!(
        api.get(&format!("/emails/{id}")).await["last_event"],
        "scheduled"
    );
    api.call_as(&sender, "POST", "/emails", Some(email(json!({}))))
        .await
        .expect(200);
    api.call_as(&other_sender, "POST", "/emails", Some(email(json!({}))))
        .await
        .expect(403);
    api.call_as(
        &other_sender,
        "POST",
        "/emails/check",
        Some(email(json!({}))),
    )
    .await
    .expect(403);
}

#[tokio::test]
async fn emails_canceled_by_the_existing_engine_are_reported_and_finished() {
    let api = Api::new().await;
    let id = api
        .send(json!({"scheduled_at": "in 1 hour"}))
        .await
        .to_string();
    sqlx::query("update messages set status = 'canceled' where id = $1::uuid")
        .bind(&id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let email = api.get(&format!("/emails/{id}")).await;
    assert_eq!(email["last_event"], "canceled");
    assert!(ids(&api.get("/emails?status=scheduled").await).is_empty());
    let finished: bool = sqlx::query_scalar(
        "select delivery_finished_at is not null from messages where id = $1::uuid",
    )
    .bind(&id)
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    assert!(finished);
    sqlx::query("update messages set status = 'failed', last_event = 'sent' where id = $1::uuid")
        .bind(&id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    assert_eq!(
        api.get(&format!("/emails/{id}")).await["last_event"],
        "failed"
    );
}

#[tokio::test]
async fn a_held_email_says_why_in_the_list() {
    let api = Api::new().await;
    let id = api.send(json!({})).await.to_string();
    assert!(api.get("/emails").await["data"][0]["hold_reason"].is_null());
    api.execute("update messages set status = 'held', hold_reason = 'capacity'")
        .await;
    let listed = api.get("/emails").await["data"][0].clone();
    assert_eq!(listed["status"], "held");
    assert_eq!(listed["hold_reason"], "capacity");
    let email = api.get(&format!("/emails/{id}")).await;
    assert_eq!(email["hold_reason"], "capacity");
}

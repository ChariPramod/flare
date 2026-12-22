use crate::support::{Fixture, id, letter};
use axum::{body::Body, http::Request};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::testing::dkim_pair;
use rsa::{Pkcs1v15Sign, RsaPrivateKey, pkcs8::DecodePrivateKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tower::ServiceExt;
use uuid::Uuid;

const RAW: &str = "From: Ada <ada@example.org>\r\nTo: support@example.com\r\nSubject: Refund\r\nMessage-ID: <1@a>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHello\r\n--b\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename=\"a b.csv\"\r\n\r\n1,2\r\n--b--\r\n";

fn sign(content: &[u8]) -> String {
    let key = RsaPrivateKey::from_pkcs8_pem(&dkim_pair().private_pem).unwrap();
    let signature = key.sign(Pkcs1v15Sign::new::<Sha256>(), &Sha256::digest(content));
    STANDARD.encode(signature.unwrap())
}

async fn configured(extra: &[(&str, &str)]) -> Fixture {
    let public = format!(
        "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
        dkim_pair().public_key
    );
    let mut env = vec![("POSTAL_WEBHOOK_PUBLIC_KEY", public.as_str())];
    env.extend(extra);
    let fixture = Fixture::with_env(&env).await;
    receiving(&fixture, "verified").await;
    fixture
}

async fn receiving(fixture: &Fixture, status: &str) {
    sqlx::query("update domains set checked_at = now(), records = $2 where id = $1")
        .bind(fixture.test.domain_id)
        .bind(json!([{"type": "MX", "name": "example.com", "value": "mx.example.net", "purpose": "receiving",
            "required": false, "status": status}]))
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
}

fn message(postal_id: Value, raw: &str) -> Value {
    json!({"id": postal_id, "rcpt_to": "Support@example.com", "mail_from": "ada@example.org",
        "message": STANDARD.encode(raw), "base64": true, "size": raw.len()})
}

async fn post(fixture: &Fixture, domain_id: Uuid, body: &str, signature: &str) -> (u16, Value) {
    let request = Request::builder()
        .method("POST")
        .uri(format!("/v1/inbound/postal/{domain_id}"))
        .header("content-type", "application/json")
        .header("x-postal-signature-256", signature)
        .body(Body::from(body.to_owned()))
        .unwrap();
    let response = flare_inbox::public_router()
        .with_state(fixture.test.app.clone())
        .oneshot(request)
        .await
        .unwrap();
    let status = response.status().as_u16();
    let bytes = axum::body::to_bytes(response.into_body(), 100_000)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn postal(fixture: &Fixture, body: &Value) -> (u16, Value) {
    let body = body.to_string();
    let signature = sign(body.as_bytes());
    post(fixture, fixture.test.domain_id, &body, &signature).await
}

#[tokio::test]
async fn postal_mail_is_kept_once_and_read_back() {
    let fixture = configured(&[]).await;
    let (numbered, named) = (message(json!(7), RAW), message(json!("7"), RAW));
    let (first, second) = tokio::join!(postal(&fixture, &numbered), postal(&fixture, &named));
    assert_eq!((first.0, second.0), (201, 201));
    assert_eq!(first.1["id"], second.1["id"]);
    assert_ne!(first.1["duplicate"], second.1["duplicate"]);
    let path = format!("/v1/inbound/{}", id(&first.1));
    fixture
        .call("GET", &format!("{path}/body"), None)
        .await
        .expect(409);
    fixture.run_jobs().await;
    let (status, again) = postal(&fixture, &message(json!(7), RAW)).await;
    assert_eq!((status, &again["status"]), (201, &json!("parsed")));
    let (status, _) = postal(&fixture, &message(json!(7), &RAW.replace("Hello", "Other"))).await;
    assert_eq!(status, 409);

    let listed = fixture.get("/v1/inbound").await;
    assert_eq!(listed["data"].as_array().unwrap().len(), 1);
    assert_eq!(listed["data"][0]["rcpt_to"], "support@example.com");
    assert_eq!(listed["data"][0]["subject"], "Refund");
    assert_eq!(
        fixture.get("/v1/inbound?page=2&limit=1").await["data"],
        json!([])
    );
    let read = fixture.get(&path).await;
    assert_eq!(read["postal_id"], "7");
    assert_eq!(read["attempts"][0]["status"], "parsed");
    assert_eq!(read["forwards"], json!([]));
    assert_eq!(read["attachments"][0]["filename"], "a b.csv");
    for hidden in ["raw_key", "body_key", "content_hash"] {
        assert!(read.get(hidden).is_none(), "{hidden}");
    }
    let body = fixture.get(&format!("{path}/body")).await;
    assert_eq!(body["text"], "Hello");
    assert_eq!(body["reply_to"], json!(["ada@example.org"]));
    let raw = fixture.get(&format!("{path}/raw")).await;
    assert_eq!(raw["content"], STANDARD.encode(RAW));
    assert_eq!(raw["content_type"], "message/rfc822");
    let file = format!(
        "{path}/attachments/{}",
        read["attachments"][0]["id"].as_str().unwrap()
    );
    assert_eq!(fixture.get(&file).await["content"], STANDARD.encode("1,2"));
    let binary = fixture
        .call("GET", &format!("{file}?format=binary"), None)
        .await;
    assert_eq!(binary.status, 200);
    let header = |name: &str| binary.headers[name].to_str().unwrap().to_owned();
    assert_eq!(header("cache-control"), "no-store");
    assert_eq!(header("x-content-type-options"), "nosniff");
    assert_eq!(header("content-type"), "text/csv");
    assert_eq!(
        header("content-disposition"),
        "attachment; filename=\"a b.csv\"; filename*=UTF-8''a%20b.csv"
    );
    for (path, status) in [
        (format!("{file}?format=xml"), 400),
        (format!("{path}/raw?format=xml"), 400),
        (format!("{path}/attachments/nope"), 400),
        (format!("{path}/attachments/{}", Uuid::new_v4()), 404),
        ("/v1/inbound/nope".into(), 400),
        (format!("/v1/inbound/{}/raw", Uuid::new_v4()), 404),
        ("/v1/inbound?limit=101".into(), 400),
        ("/v1/inbound?page=0".into(), 400),
    ] {
        fixture.call("GET", &path, None).await.expect(status);
    }
}

#[tokio::test]
async fn forged_or_malformed_postal_mail_is_refused() {
    let fixture = configured(&[]).await;
    let domain_id = fixture.test.domain_id;
    let good = message(json!("a"), RAW);
    let signature = sign(good.to_string().as_bytes());
    let tampered = message(json!("b"), RAW).to_string();
    assert_eq!(
        post(&fixture, domain_id, &tampered, &signature).await.0,
        401
    );
    assert_eq!(
        post(&fixture, domain_id, &good.to_string(), "").await.0,
        401
    );
    assert_eq!(post(&fixture, domain_id, "{", &signature).await.0, 400);
    for (field, value) in [
        ("id", json!("")),
        ("id", json!("x".repeat(201))),
        ("id", json!(-1)),
        ("rcpt_to", json!("nobody")),
        ("mail_from", json!("Ada <ada@example.org>")),
        ("message", json!("not base64!")),
        ("message", json!("aGk")),
        ("base64", json!(false)),
        ("size", json!(3)),
        ("size", json!(26 * 1024 * 1024)),
        ("extra", json!(1)),
    ] {
        let mut body = good.clone();
        body[field] = value;
        assert_eq!(postal(&fixture, &body).await.0, 422, "{field}");
    }
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        0
    );
    let unconfigured = Fixture::new().await;
    assert_eq!(postal(&unconfigured, &good).await.0, 503);
}

#[tokio::test]
async fn only_a_verified_receiving_domain_takes_new_postal_mail() {
    let fixture = configured(&[]).await;
    let (status, accepted) = postal(&fixture, &message(json!("kept"), RAW)).await;
    assert_eq!(status, 201);
    let mut elsewhere = message(json!("new"), RAW);
    elsewhere["rcpt_to"] = "support@other.com".into();
    assert_eq!(postal(&fixture, &elsewhere).await.0, 403);
    let body = message(json!("new"), RAW).to_string();
    let signature = sign(body.as_bytes());
    assert_eq!(
        post(&fixture, Uuid::new_v4(), &body, &signature).await.0,
        403
    );
    for change in [
        "update domains set receiving = false",
        "update domains set receiving = true, checked_at = now() - interval '24 hours'",
        "update domains set checked_at = now(), records = '[]'",
        "update domains set status = 'failed'",
    ] {
        sqlx::query(change)
            .execute(&fixture.test.app.db)
            .await
            .unwrap();
        assert_eq!(
            postal(&fixture, &message(json!("new"), RAW)).await.0,
            403,
            "{change}"
        );
        let (status, retried) = postal(&fixture, &message(json!("kept"), RAW)).await;
        assert_eq!((status, &retried["id"]), (201, &accepted["id"]));
    }
}

#[tokio::test]
async fn postal_mail_counts_toward_the_daily_limit() {
    let fixture = configured(&[("INBOUND_DAILY_MESSAGES", "1")]).await;
    assert_eq!(postal(&fixture, &message(json!(1), RAW)).await.0, 201);
    assert_eq!(postal(&fixture, &message(json!(2), RAW)).await.0, 503);
    assert_eq!(postal(&fixture, &message(json!(1), RAW)).await.0, 201);
    assert_eq!(fixture.count("select messages from inbound_usage").await, 1);
}

fn rule(fixture: &Fixture, changes: Value) -> Value {
    let mut rule = json!({"domain_id": fixture.test.domain_id, "recipient": "Support@example.com",
        "sender": "Acme <relay@example.com>", "destinations": ["Ops@example.org"]});
    rule.as_object_mut()
        .unwrap()
        .extend(changes.as_object().unwrap().clone());
    rule
}

#[tokio::test]
async fn forwarding_rules_are_checked_added_and_replaced() {
    let fixture = Fixture::new().await;
    let path = "/v1/forwarding-rules";
    let created = fixture
        .call("POST", path, Some(rule(&fixture, json!({}))))
        .await
        .expect(201);
    assert_eq!(created["recipient"], "support@example.com");
    assert_eq!(created["destinations"], json!(["ops@example.org"]));
    assert_eq!(created["enabled"], true);
    let one = format!("{path}/{}", id(&created));
    let replaced = fixture
        .call(
            "PUT",
            &one,
            Some(rule(&fixture, json!({"recipient": null, "enabled": false}))),
        )
        .await
        .expect(200);
    assert_eq!(replaced["recipient"], Value::Null);
    assert_eq!(replaced["enabled"], false);
    assert_eq!(fixture.get(path).await, json!([replaced]));
    let other = fixture
        .test
        .create_domain(fixture.test.tenant(), "other.com")
        .await;
    let many: Vec<String> = (0..11).map(|n| format!("u{n}@example.org")).collect();
    for (changes, status) in [
        (json!({"recipient": "a@other.com"}), 422),
        (json!({"recipient": "*@example.com"}), 422),
        (json!({"destinations": []}), 422),
        (json!({"destinations": many}), 422),
        (json!({"destinations": ["loop@example.com"]}), 422),
        (json!({"destinations": ["Ops <ops@example.org>"]}), 422),
        (json!({"sender": "nobody"}), 422),
        (json!({"extra": 1}), 422),
        (json!({"enabled": null}), 422),
        (json!({"sender": "a@stranger.com"}), 403),
        (json!({"domain_id": Uuid::new_v4()}), 403),
    ] {
        let body = rule(&fixture, changes);
        for (method, path) in [("POST", path), ("PUT", one.as_str())] {
            fixture
                .call(method, path, Some(body.clone()))
                .await
                .expect(status);
        }
    }
    let moved = json!({"domain_id": other, "recipient": null});
    for (path, changes, status) in [
        (one.clone(), moved, 404),
        (format!("{path}/{}", Uuid::new_v4()), json!({}), 404),
        (format!("{path}/nope"), json!({}), 400),
    ] {
        fixture
            .call("PUT", &path, Some(rule(&fixture, changes)))
            .await
            .expect(status);
    }
    assert_eq!(
        fixture
            .count("select count(*) from audit_logs where action like 'forwarding_rule.%'")
            .await,
        2
    );
}

#[tokio::test]
async fn others_cannot_read_received_mail_or_change_rules() {
    let fixture = Fixture::new().await;
    let raw = letter("ada@example.org", "Hi", "1@a", "", "Hello");
    let email = fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let created = fixture
        .call(
            "POST",
            "/v1/forwarding-rules",
            Some(rule(&fixture, json!({}))),
        )
        .await
        .expect(201);
    let one = format!("/v1/forwarding-rules/{}", id(&created));
    let stranger = fixture.second_organization().await;
    let (_, key) = fixture.test.create_key(stranger, "full_access", None).await;
    for path in ["", "/body", "/raw"] {
        let path = format!("/v1/inbound/{email}{path}");
        fixture.call_as(&key, "GET", &path, None).await.expect(404);
    }
    for path in ["/v1/inbound", "/v1/forwarding-rules"] {
        let seen = fixture.call_as(&key, "GET", path, None).await.expect(200);
        let rows = seen.get("data").unwrap_or(&seen);
        assert_eq!(rows, &json!([]));
    }
    fixture
        .call_as(&key, "PUT", &one, Some(rule(&fixture, json!({}))))
        .await
        .expect(403);
    let tenant = fixture.test.tenant();
    let (_, sender) = fixture
        .test
        .create_key(tenant, "sending_access", None)
        .await;
    for (method, path) in [
        ("GET", "/v1/inbound".to_owned()),
        ("GET", format!("/v1/inbound/{email}/raw")),
        ("GET", "/v1/forwarding-rules".into()),
        ("PUT", one),
    ] {
        fixture
            .call_as(&sender, method, &path, Some(rule(&fixture, json!({}))))
            .await
            .expect(403);
    }
}

use crate::shared::Api;
use axum::{
    Extension, Router,
    routing::{get, post},
};
use flare_core::{Principal, crypto::sha256_hex, testing::TestResponse};
use serde_json::{Value, json};
use uuid::Uuid;

const ROUTE: &str = "/v1/browser-transfers";
const WEB: &str = "http://localhost:3000";
const BODY: &str = r#"{"subject":"Hello 🌅"}"#;

async fn who(Extension(principal): Extension<Principal>, body: String) -> String {
    json!({"role": principal.role.as_str(), "body": body}).to_string()
}

struct Transfers {
    api: Api,
    files: Router,
    message: Uuid,
}

impl Transfers {
    async fn new() -> Self {
        let api = Api::new().await;
        let files = api.test.authenticated(
            Router::new()
                .route("/v1/emails", post(who).get(who))
                .route("/v1/emails/{id}", get(who).patch(who))
                .route("/v1/emails/{id}/source", get(who))
                .route("/v1/inbound/{id}/raw", get(who))
                .route("/v1/environments", get(who)),
        );
        let message = Uuid::new_v4();
        api.execute(&format!(
            "insert into messages(id, org_id, environment_id, domain_id, request, envelope_from, status)
             values ('{message}', '{}', '{}', '{}', '{{}}', 'a@example.com', 'canceled')",
            api.test.org_id, api.test.development, api.test.domain_id
        ))
        .await;
        Self {
            api,
            files,
            message,
        }
    }

    fn detail(&self) -> Value {
        json!({"operation": "email.detail", "message_id": self.message})
    }

    async fn ask(&self, input: Value, origin: &str) -> TestResponse {
        self.api
            .call_in(
                &self.api.owner(),
                "POST",
                ROUTE,
                Some(input),
                &[("origin", origin)],
            )
            .await
    }

    async fn token(&self, input: Value) -> String {
        let granted = self.ask(input, WEB).await;
        assert_eq!(granted.headers["cache-control"], "no-store");
        text(&granted.expect(201)["token"])
    }

    async fn redeem(
        &self,
        token: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
        extra: &[(&str, &str)],
    ) -> TestResponse {
        let bearer = format!("Bearer {token}");
        let mut headers = vec![("authorization", bearer.as_str())];
        if !extra.iter().any(|(name, _)| *name == "origin") {
            headers.push(("origin", WEB));
        }
        headers.extend_from_slice(extra);
        self.api
            .test
            .call_with(&self.files, method, path, body, &headers)
            .await
    }
}

fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

fn send(key: &str) -> Value {
    json!({"operation": "email.send", "body_sha256": sha256_hex(BODY), "body_bytes": BODY.len(), "idempotency_key": key})
}

#[tokio::test]
async fn a_grant_names_the_exact_download() {
    let t = Transfers::new().await;
    let granted = t.ask(t.detail(), WEB).await.expect(201);
    let path = format!("/v1/emails/{}", t.message);
    assert_eq!(granted["url"], format!("http://localhost:4000{path}"));
    assert_eq!(granted["method"], "GET");
    let expires: chrono::DateTime<chrono::Utc> = text(&granted["expires_at"]).parse().unwrap();
    let left = (expires - chrono::Utc::now()).num_seconds();
    assert!((295..=300).contains(&left), "{left}");
    let token = text(&granted["token"]);
    for _ in 0..2 {
        let answer = t.redeem(&token, "GET", &path, None, &[]).await;
        assert_eq!(answer.headers["cache-control"], "no-store");
        assert_eq!(answer.expect(200)["role"], "owner");
    }
    t.api
        .execute("update sessions set expires_at = now() + interval '45 seconds'")
        .await;
    let short = t.ask(t.detail(), WEB).await.expect(201);
    let expires: chrono::DateTime<chrono::Utc> = text(&short["expires_at"]).parse().unwrap();
    assert!((expires - chrono::Utc::now()).num_seconds() <= 45);
}

#[tokio::test]
async fn a_token_fits_one_request_only() {
    let t = Transfers::new().await;
    let token = t.token(t.detail()).await;
    let path = format!("/v1/emails/{}", t.message);
    let other = format!("/v1/emails/{}", Uuid::new_v4());
    for (method, path, status, code) in [
        ("GET", "/v1/environments", 401, "browser_transfer_invalid"),
        ("GET", "/v1/emails", 401, "browser_transfer_invalid"),
        ("PATCH", &path, 401, "browser_transfer_invalid"),
        ("POST", "/v1/emails", 403, "browser_transfer_forbidden"),
        ("GET", &other, 403, "browser_transfer_forbidden"),
        (
            "GET",
            &format!("{path}/source"),
            403,
            "browser_transfer_forbidden",
        ),
        (
            "GET",
            &format!("{path}?extra=1"),
            403,
            "browser_transfer_forbidden",
        ),
    ] {
        let refused = t
            .redeem(&token, method, path, None, &[])
            .await
            .expect(status);
        assert_eq!(refused["code"], code, "{method} {path}");
    }
    for origin in [
        "null",
        "http://localhost:3000/",
        "http://localhost:3000.evil.test",
    ] {
        t.redeem(&token, "GET", &path, None, &[("origin", origin)])
            .await
            .expect(403);
        t.ask(t.detail(), origin).await.expect(403);
    }
    t.redeem(&token, "GET", &path, Some(json!({})), &[])
        .await
        .expect(403);
    let stranger = Uuid::new_v4().to_string();
    t.redeem(&token, "GET", &path, None, &[("x-org-id", &stranger)])
        .await
        .expect(403);
}

#[tokio::test]
async fn a_send_is_bound_to_its_bytes_and_its_key() {
    let t = Transfers::new().await;
    let token = t.token(send("key-1")).await;
    let body: Value = serde_json::from_str(BODY).unwrap();
    let key = ("idempotency-key", "key-1");
    let post = async |body: Value, extra: &[(&str, &str)]| {
        t.redeem(&token, "POST", "/v1/emails", Some(body), extra)
            .await
            .status
            .as_u16()
    };
    let length = BODY.len().to_string();
    assert_eq!(post(body.clone(), &[key]).await, 200);
    assert_eq!(
        post(body.clone(), &[key, ("content-length", &length)]).await,
        200
    );
    assert_eq!(post(json!({"subject": "Hello"}), &[key]).await, 403);
    assert_eq!(
        post(body.clone(), &[("idempotency-key", "key-2")]).await,
        403
    );
    assert_eq!(post(body.clone(), &[]).await, 403);
    for extra in [
        ("idempotency-key", "key-1"),
        ("content-type", "application/json"),
        ("content-encoding", "gzip"),
        ("content-length", "0"),
        ("transfer-encoding", "gzip"),
    ] {
        assert_eq!(post(body.clone(), &[key, extra]).await, 403, "{extra:?}");
    }
}

#[tokio::test]
async fn every_use_checks_the_session_again() {
    let t = Transfers::new().await;
    let path = format!("/v1/emails/{}", t.message);
    let read = t.token(t.detail()).await;
    let write = t.token(send("key-1")).await;
    let body: Value = serde_json::from_str(BODY).unwrap();
    let key = [("idempotency-key", "key-1")];
    t.api
        .execute("update memberships set role = 'viewer'")
        .await;
    let seen = t.redeem(&read, "GET", &path, None, &[]).await.expect(200);
    assert_eq!(seen["role"], "viewer");
    t.redeem(&write, "POST", "/v1/emails", Some(body), &key)
        .await
        .expect(403);
    t.ask(send("key-2"), WEB).await.expect(403);
    t.ask(t.detail(), WEB).await.expect(201);
    t.api
        .execute("update sessions set revoked_at = now()")
        .await;
    t.redeem(&read, "GET", &path, None, &[]).await.expect(403);
    t.api.execute("update sessions set revoked_at = null").await;
    t.redeem(&read, "GET", &path, None, &[]).await.expect(200);
    t.api.execute("delete from memberships").await;
    t.redeem(&read, "GET", &path, None, &[]).await.expect(403);
}

#[tokio::test]
async fn forged_and_expired_tokens_are_invalid() {
    let t = Transfers::new().await;
    let path = format!("/v1/emails/{}", t.message);
    let token = t.token(t.detail()).await;
    let secret = t.api.test.app.config.jwt_secret.clone();
    let part = token.split('.').nth(1).unwrap();
    let claims: Value = serde_json::from_slice(
        &base64::Engine::decode(&base64::engine::general_purpose::URL_SAFE_NO_PAD, part).unwrap(),
    )
    .unwrap();
    let sign = |typ: &str, change: Value| {
        let mut claims = claims.clone();
        for (name, value) in change.as_object().unwrap() {
            claims[name] = value.clone();
        }
        let header = jsonwebtoken::Header {
            typ: Some(typ.into()),
            ..Default::default()
        };
        let key = jsonwebtoken::EncodingKey::from_secret(secret.as_bytes()).unwrap();
        format!(
            "fbt_{}",
            jsonwebtoken::encode(&header, &claims, &key).unwrap()
        )
    };
    let kind = "flare-browser-transfer+jwt";
    t.redeem(&sign(kind, json!({})), "GET", &path, None, &[])
        .await
        .expect(200);
    let now = chrono::Utc::now().timestamp();
    for forged in [
        format!("{token}x"),
        "fbt_".into(),
        "fbt_a.b.c".into(),
        format!("fbt_{}", t.api.test.session_token()),
        sign("JWT", json!({})),
        sign(kind, json!({"aud": "flare-dashboard"})),
        sign(kind, json!({"extra": 1})),
        sign(kind, json!({"iat": now - 300, "exp": now})),
        sign(kind, json!({"iat": now, "exp": now + 301})),
        sign(kind, json!({"iat": now + 60, "exp": now + 90})),
        "fbt_".to_owned() + &"a".repeat(9000),
    ] {
        let refused = t.redeem(&forged, "GET", &path, None, &[]).await.expect(401);
        assert_eq!(refused["code"], "browser_transfer_invalid");
    }
    let bare = token.trim_start_matches("fbt_");
    t.api
        .call_in(
            &crate::shared::Session {
                token: bare.into(),
                ..t.api.owner()
            },
            "GET",
            "/v1/environments",
            None,
            &[],
        )
        .await
        .expect(401);
}

#[tokio::test]
async fn grants_need_a_session_a_resource_and_a_small_strict_request() {
    let t = Transfers::new().await;
    let id = t.message;
    for invalid in [
        json!({"operation": "email.detail", "message_id": id, "url": "https://evil.test"}),
        json!({"operation": "email.send", "message_id": id}),
        json!({"operation": "other", "message_id": id}),
        json!({"operation": "email.detail", "message_id": "nope"}),
        json!({"operation": "email.detail", "message_id": id.simple().to_string()}),
        json!({"operation": "email.send", "body_sha256": "A".repeat(64), "body_bytes": 2, "idempotency_key": "k"}),
        json!({"operation": "email.send", "body_sha256": "a".repeat(64), "body_bytes": 1, "idempotency_key": "k"}),
        json!({"operation": "email.send", "body_sha256": "a".repeat(64), "body_bytes": 41943041, "idempotency_key": "k"}),
        json!({"operation": "email.send", "body_sha256": "a".repeat(64), "body_bytes": 2, "idempotency_key": "a b"}),
        json!({"operation": "email.detail", "message_id": id, "x": "y".repeat(4096)}),
    ] {
        t.ask(invalid, WEB).await.expect(400);
    }
    let unknown = Uuid::new_v4();
    for missing in [
        json!({"operation": "email.source", "message_id": unknown}),
        json!({"operation": "inbound.body", "message_id": id}),
        json!({"operation": "inbound.raw", "message_id": unknown}),
        json!({"operation": "inbound.attachment", "message_id": unknown, "attachment_id": unknown}),
    ] {
        t.ask(missing, WEB).await.expect(404);
    }
    let production = crate::shared::Session {
        environment_id: t.api.test.production.to_string(),
        ..t.api.owner()
    };
    t.api
        .call_in(
            &production,
            "POST",
            ROUTE,
            Some(t.detail()),
            &[("origin", WEB)],
        )
        .await
        .expect(404);
    let key = format!("Bearer {}", t.api.test.key);
    let refused = t
        .api
        .with_headers(
            "POST",
            ROUTE,
            Some(t.detail()),
            &[("authorization", &key), ("origin", WEB)],
        )
        .await
        .expect(403);
    assert_eq!(refused["code"], "browser_transfer_forbidden");
    let repeated = [("origin", WEB), ("origin", WEB)];
    t.api
        .call_in(&t.api.owner(), "POST", ROUTE, Some(t.detail()), &repeated)
        .await
        .expect(403);
}

#[tokio::test]
async fn preflights_answer_only_for_the_exact_transfer_requests() {
    let api = Api::new().await;
    let ask = async |api: &Api, path: &str, method: &str, headers: &str, origin: &str| {
        api.with_headers(
            "OPTIONS",
            path,
            None,
            &[
                ("authorization", ""),
                ("origin", origin),
                ("access-control-request-method", method),
                ("access-control-request-headers", headers),
            ],
        )
        .await
    };
    let id = Uuid::new_v4();
    let usual = "authorization, content-type, Idempotency-Key";
    for (path, method) in [
        (ROUTE.to_owned(), "POST"),
        ("/v1/emails".to_owned(), "POST"),
        (format!("/v1/emails/{id}/source"), "GET"),
        (format!("/v1/inbound/{id}/raw?format=binary"), "GET"),
    ] {
        let answer = ask(&api, &path, method, usual, WEB).await;
        assert_eq!(answer.status.as_u16(), 204, "{path}");
        assert_eq!(answer.headers["access-control-allow-origin"], WEB);
        assert_eq!(answer.headers["access-control-allow-methods"], method);
        assert_eq!(answer.headers["access-control-max-age"], "300");
        assert!(
            !answer
                .headers
                .contains_key("access-control-allow-credentials")
        );
        for (headers, origin) in [("x-other", WEB), (usual, "https://evil.test")] {
            assert_eq!(
                ask(&api, &path, method, headers, origin).await.status,
                403,
                "{path}"
            );
        }
    }
    for (path, method) in [
        ("/v1/emails".to_owned(), "GET"),
        (format!("/v1/emails/{id}"), "PATCH"),
        (format!("/v1/inbound/{id}/raw"), "GET"),
        ("/v1/operator/session".to_owned(), "POST"),
    ] {
        let answer = ask(&api, &path, method, usual, WEB).await;
        assert_eq!(answer.status.as_u16(), 404, "{method} {path}");
    }
    let insecure = Api::with_env(&[("PUBLIC_API_URL", "http://api.example.test")]).await;
    let closed = ask(&insecure, ROUTE, "POST", usual, WEB).await;
    assert_eq!(closed.status.as_u16(), 503);
    let ordinary = ask(&insecure, "/v1/emails", "POST", usual, WEB).await;
    assert_eq!(ordinary.status.as_u16(), 404);
}

use crate::shared::Api;
use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{HeaderMap, Request, Response},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::Utc;
use flare_core::crypto::{hmac_sha256, sha256_hex};
use serde_json::json;
use std::net::SocketAddr;
use tower::ServiceExt;

const KEY: [u8; 32] = [9; 32];
const TARGET: &str = "/v1/auth/login";
const BODY: &str = r#"{ "password": "fixture", "email": "user@example.test" }"#;
const BOUND: [&str; 7] = [
    "authorization",
    "x-org-id",
    "x-environment-id",
    "idempotency-key",
    "content-type",
    "traceparent",
    "x-flare-inbox-authorization",
];

fn secret() -> String {
    format!("fdp_{}", STANDARD.encode(KEY))
}

async fn api() -> Api {
    Api::with_env(&[
        ("FLARE_DASHBOARD_PROXY_SECRET", &secret()),
        ("AUTH_RATE_LIMIT", "0.001"),
        ("AUTH_RATE_BURST", "3"),
    ])
    .await
}

struct Signed {
    method: &'static str,
    target: &'static str,
    body: &'static str,
    headers: Vec<(&'static str, String)>,
}

impl Signed {
    fn login(nonce: u8) -> Self {
        Self::at(nonce, "192.0.2.12", 0)
    }

    fn at(nonce: u8, address: &str, late: i64) -> Self {
        let mut signed = Self {
            method: "POST",
            target: TARGET,
            body: BODY,
            headers: vec![("content-type", "application/json".into())],
        };
        signed.sign(&format!("{nonce:032x}"), address, late);
        signed
    }

    fn sign(&mut self, nonce: &str, address: &str, late: i64) {
        let timestamp = Utc::now().timestamp() - late;
        let given = |name: &str| {
            self.headers
                .iter()
                .find(|(known, _)| *known == name)
                .map_or("", |(_, value)| value)
        };
        let mut fields = vec![
            json!("flare-dashboard-forwarding"),
            json!(1),
            json!(self.method),
            json!(self.target),
            json!(self.body.len()),
            json!(sha256_hex(self.body)),
        ];
        fields.extend(BOUND.iter().map(|name| json!(given(name))));
        fields.extend([json!(address), json!(timestamp), json!(nonce)]);
        let message = serde_json::to_vec(&fields).unwrap();
        let signature = URL_SAFE_NO_PAD.encode(hmac_sha256(&KEY, &[&message]));
        self.headers.extend([
            ("x-flare-proxy-version", "1".into()),
            ("x-flare-proxy-timestamp", timestamp.to_string()),
            ("x-flare-proxy-nonce", nonce.into()),
            ("x-flare-proxy-client-ip", address.into()),
            ("x-flare-proxy-signature", signature),
        ]);
    }

    fn set(mut self, name: &'static str, value: &str) -> Self {
        self.headers.retain(|(known, _)| *known != name);
        self.headers.push((name, value.into()));
        self
    }

    fn add(mut self, name: &'static str, value: &str) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    async fn send(&self, api: &Api) -> (u16, HeaderMap) {
        let mut request = Request::builder().method(self.method).uri(self.target);
        for (name, value) in &self.headers {
            request = request.header(*name, value);
        }
        let mut request = request.body(Body::from(self.body)).unwrap();
        let peer: SocketAddr = "127.0.0.1:9".parse().unwrap();
        request.extensions_mut().insert(ConnectInfo(peer));
        let response: Response<Body> = api.router.clone().oneshot(request).await.unwrap();
        (response.status().as_u16(), response.headers().clone())
    }
}

#[tokio::test]
async fn a_proof_works_once_and_names_the_address_to_limit() {
    let api = api().await;
    let signed = Signed::login(1);
    assert_eq!(signed.send(&api).await.0, 401);
    let (status, headers) = signed.send(&api).await;
    assert_eq!(
        (status, &headers["x-flare-proxy-error"]),
        (401, &"invalid-proof".parse().unwrap())
    );
    let bucket: String = api.value("select key from rate_buckets").await;
    assert_eq!(bucket, format!("auth:{}", sha256_hex("192.0.2.12")));
    for nonce in 2..4 {
        Signed::login(nonce).send(&api).await;
    }
    assert_eq!(Signed::login(4).send(&api).await.0, 429);
    let raced = Signed::at(6, "192.0.2.14", 0);
    let (first, second) = tokio::join!(raced.send(&api), raced.send(&api));
    let accepted = [&first.1, &second.1]
        .iter()
        .filter(|headers| !headers.contains_key("x-flare-proxy-error"))
        .count();
    assert_eq!(accepted, 1);
    let other = Signed::at(5, "192.0.2.13", 0).send(&api).await;
    assert_eq!(other.0, 401);
    assert!(!other.1.contains_key("x-flare-proxy-error"));
}

#[tokio::test]
async fn unsigned_clients_cannot_choose_their_address() {
    let api = api().await;
    let mut unsigned = Signed::login(1);
    unsigned.headers = vec![
        ("content-type", "application/json".into()),
        ("x-forwarded-for", "192.0.2.12".into()),
        ("x-flare-client-ip", "192.0.2.12".into()),
    ];
    assert_eq!(unsigned.send(&api).await.0, 401);
    let bucket: String = api.value("select key from rate_buckets").await;
    assert_eq!(bucket, format!("auth:{}", sha256_hex("127.0.0.1")));
}

#[tokio::test]
async fn a_proof_is_not_a_sign_in() {
    let api = api().await;
    let mut signed = Signed::login(1);
    signed.method = "GET";
    signed.target = "/v1/environments";
    signed.body = "";
    signed.headers.clear();
    signed.sign(&"a".repeat(32), "192.0.2.12", 0);
    let (status, headers) = signed.send(&api).await;
    assert_eq!(status, 401);
    assert!(!headers.contains_key("x-flare-proxy-error"));
}

#[tokio::test]
async fn altered_incomplete_and_ambiguous_proofs_are_refused() {
    let api = api().await;
    let fresh = || Signed::login(1);
    let changed = [
        fresh().set("content-type", "application/json; charset=utf-8"),
        fresh().set("authorization", "Bearer other"),
        fresh().set("x-org-id", "other"),
        fresh().set("x-environment-id", "other"),
        fresh().set("idempotency-key", "other"),
        fresh().set("traceparent", "other"),
        fresh().set("x-flare-inbox-authorization", "Bearer other"),
        fresh().set("x-flare-proxy-version", "2"),
        fresh().set("x-flare-proxy-client-ip", "192.0.2.99"),
        fresh().set("x-flare-proxy-nonce", &"b".repeat(32)),
        fresh().set("x-flare-proxy-timestamp", "01"),
        fresh().set("x-flare-proxy-signature", "short"),
        fresh().add("x-flare-proxy-future", "1"),
        fresh().add("content-type", "application/json"),
        fresh().add("x-flare-proxy-nonce", "b"),
        fresh().add("content-encoding", "gzip"),
        fresh().add("content-length", "0"),
        fresh().add("content-length", "056"),
        fresh()
            .add("content-length", &BODY.len().to_string())
            .add("transfer-encoding", "chunked"),
        fresh()
            .add("transfer-encoding", "chunked")
            .add("transfer-encoding", "chunked"),
        Signed {
            body: r#"{ "password": "changed", "email": "user@example.test" }"#,
            ..fresh()
        },
        Signed {
            method: "PUT",
            ..fresh()
        },
        Signed {
            target: "/v1/auth/login?a=1",
            ..fresh()
        },
        Signed::at(1, "192.0.2.12", 62),
        Signed::at(1, "192.0.2.12", -62),
        Signed::at(1, "192.0.2.12,1.1.1.1", 0),
        Signed::at(1, "fe80::1%en0", 0),
        Signed::at(1, "nowhere", 0),
    ];
    for (index, signed) in changed.iter().enumerate() {
        let (status, headers) = signed.send(&api).await;
        assert_eq!(status, 401, "case {index}");
        assert_eq!(headers["x-flare-proxy-error"], "invalid-proof", "{index}");
    }
    for name in ["x-flare-proxy-future", "x-flare-inbox-authorization"] {
        let mut lone = fresh();
        lone.headers = vec![(name, "present".into())];
        assert_eq!(lone.send(&api).await.0, 401);
    }
    let kept: i64 = api
        .value(
            "select (select count(*) from one_time_tokens) + (select count(*) from rate_buckets)",
        )
        .await;
    assert_eq!(kept, 0);
    let ambiguous = ["/a/../v1/auth/login", "//v1/auth/login", "/v1/%zz"];
    for (index, target) in ambiguous.into_iter().enumerate() {
        let mut signed = fresh();
        signed.target = target;
        signed.headers.truncate(1);
        signed.sign(&format!("{index:032x}"), "192.0.2.12", 0);
        assert_eq!(signed.send(&api).await.0, 401, "{target}");
    }
}

#[tokio::test]
async fn a_nonce_is_remembered_for_as_long_as_its_proof_lives() {
    let api = api().await;
    Signed::at(1, "192.0.2.12", -58).send(&api).await;
    let left: i64 = api
        .value("select extract(epoch from expires_at - now())::bigint from one_time_tokens")
        .await;
    assert!((115..=121).contains(&left), "{left}");
    api.execute("alter table one_time_tokens rename to away")
        .await;
    let (status, headers) = Signed::login(2).send(&api).await;
    assert_eq!(
        (
            status,
            &headers["x-flare-proxy-error"],
            &headers["retry-after"]
        ),
        (503, &"unavailable".parse().unwrap(), &"1".parse().unwrap())
    );
}

#[tokio::test]
async fn the_secret_is_needed_and_must_be_well_formed() {
    let api = Api::new().await;
    assert_eq!(Signed::login(1).send(&api).await.0, 503);
    for bad in ["fdp_bad", "session-secret", &STANDARD.encode(KEY)] {
        let mut config = (*api.test.app.config).clone();
        config
            .env
            .insert("FLARE_DASHBOARD_PROXY_SECRET".into(), bad.into());
        let app = flare_core::App {
            config: config.into(),
            ..api.test.app.clone()
        };
        assert!(flare_identity::forwarding::Forwarding::new(app).is_err());
    }
}

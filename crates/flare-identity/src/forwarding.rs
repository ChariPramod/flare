use crate::{
    input::{unauthorized, unavailable},
    one_time::{self, Purpose},
};
use anyhow::{Context, ensure};
use axum::{
    body::{Body, Bytes, to_bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, uri::PathAndQuery},
    middleware::Next,
    response::{IntoResponse, Response},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::Utc;
use flare_core::{
    ApiError, App,
    client::VerifiedAddress,
    config::Config,
    crypto::{hmac_matches, sha256_hex},
};
use serde_json::{Value, json};
use std::net::IpAddr;
use url::Url;

const SKEW_SECONDS: i64 = 60;
const MAX_TARGET: usize = 8192;
const MAX_ADDRESS: usize = 45;
const PROOF_PREFIX: &str = "x-flare-proxy-";
const VERSION: &str = "x-flare-proxy-version";
const TIMESTAMP: &str = "x-flare-proxy-timestamp";
const NONCE: &str = "x-flare-proxy-nonce";
const CLIENT_IP: &str = "x-flare-proxy-client-ip";
const SIGNATURE: &str = "x-flare-proxy-signature";
const PROOF: [&str; 5] = [VERSION, TIMESTAMP, NONCE, CLIENT_IP, SIGNATURE];
const MAX_PROOF: usize = 128;
const INBOX_AUTHORIZATION: &str = "x-flare-inbox-authorization";
const BOUND: [(&str, usize); 7] = [
    ("authorization", 8192),
    ("x-org-id", 128),
    ("x-environment-id", 128),
    ("idempotency-key", 256),
    ("content-type", 256),
    ("traceparent", 128),
    (INBOX_AUTHORIZATION, 8192),
];

#[derive(Clone)]
pub struct Forwarding {
    app: App,
    key: Option<[u8; 32]>,
}

impl Forwarding {
    pub fn new(app: App) -> anyhow::Result<Self> {
        let key = secret(&app.config)?;
        Ok(Self { app, key })
    }
}

fn secret(config: &Config) -> anyhow::Result<Option<[u8; 32]>> {
    let Some(secret) = config.env.get("FLARE_DASHBOARD_PROXY_SECRET") else {
        return Ok(None);
    };
    parse_secret(secret).map(Some)
}

fn parse_secret(secret: &str) -> anyhow::Result<[u8; 32]> {
    secret
        .strip_prefix("fdp_")
        .and_then(|encoded| STANDARD.decode(encoded).ok())
        .and_then(|key| key.try_into().ok())
        .context("FLARE_DASHBOARD_PROXY_SECRET must use fdp_ and encode 32 random bytes")
}

fn reserved(name: &HeaderName) -> bool {
    name.as_str().starts_with(PROOF_PREFIX) || name == INBOX_AUTHORIZATION
}

#[derive(Debug, PartialEq)]
struct Proof {
    address: IpAddr,
    nonce: String,
    lifetime: i64,
}

fn text<'a>(headers: &'a HeaderMap, name: &str, most: usize) -> anyhow::Result<&'a str> {
    let mut values = headers.get_all(name).iter();
    let Some(value) = values.next() else {
        return Ok("");
    };
    ensure!(values.next().is_none(), "a header is repeated");
    let value = value.to_str()?;
    ensure!(
        value.len() <= most && value.bytes().all(|byte| (b' '..=b'~').contains(&byte)),
        "a header is not allowed"
    );
    ensure!(value.trim() == value, "a header is padded");
    Ok(value)
}

fn check_target(target: &str) -> anyhow::Result<()> {
    let escapes = target
        .match_indices('%')
        .all(|(index, _)| matches!(target.as_bytes().get(index + 1..index + 3), Some(pair) if pair.iter().all(u8::is_ascii_hexdigit)));
    ensure!(
        target.starts_with('/')
            && !target.starts_with("//")
            && target.len() <= MAX_TARGET
            && escapes
            && !target
                .bytes()
                .any(|byte| byte <= b' ' || matches!(byte, b'#' | b'\\' | 127)),
        "the target is ambiguous"
    );
    let url = Url::parse(&format!("https://dashboard-forwarding.invalid{target}"))?;
    ensure!(
        url[url::Position::BeforePath..] == *target,
        "the target is ambiguous"
    );
    Ok(())
}

fn check_framing(headers: &HeaderMap, body: &Bytes) -> anyhow::Result<()> {
    let length = text(headers, "content-length", MAX_PROOF)?;
    let framing = text(headers, "transfer-encoding", MAX_PROOF)?;
    let encoding = text(headers, "content-encoding", MAX_PROOF)?;
    ensure!(
        matches!(encoding, "" | "identity"),
        "the body is compressed"
    );
    ensure!(
        length.is_empty() || length == body.len().to_string(),
        "the body has another length"
    );
    ensure!(
        framing.is_empty() || (framing == "chunked" && length.is_empty()),
        "the body framing is ambiguous"
    );
    Ok(())
}

fn verify(
    key: &[u8; 32],
    method: &Method,
    target: &str,
    headers: &HeaderMap,
    body: &Bytes,
    now: i64,
) -> anyhow::Result<Proof> {
    ensure!(
        headers
            .keys()
            .filter(|name| name.as_str().starts_with(PROOF_PREFIX))
            .all(|name| PROOF.contains(&name.as_str())),
        "a proof header is not known"
    );
    let bound: Vec<&str> = BOUND
        .iter()
        .map(|(name, most)| text(headers, name, *most))
        .collect::<anyhow::Result<_>>()?;
    let proof = |name| text(headers, name, MAX_PROOF);
    let (written, nonce, address) = (proof(TIMESTAMP)?, proof(NONCE)?, proof(CLIENT_IP)?);
    let timestamp: i64 = written.parse()?;
    ensure!(
        proof(VERSION)? == "1" && timestamp >= 0 && timestamp.to_string() == written,
        "the proof has another version"
    );
    ensure!(
        nonce.len() == 32
            && nonce
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')),
        "the nonce is not valid"
    );
    ensure!(
        (now - timestamp).abs() <= SKEW_SECONDS,
        "the proof is out of date"
    );
    ensure!(address.len() <= MAX_ADDRESS, "the address is not valid");
    let ip: IpAddr = address.parse()?;
    let known = [
        Method::GET,
        Method::HEAD,
        Method::POST,
        Method::PUT,
        Method::PATCH,
        Method::DELETE,
        Method::OPTIONS,
    ];
    ensure!(known.contains(method), "the method is not known");
    let bodyless = matches!(*method, Method::GET | Method::HEAD | Method::OPTIONS);
    ensure!(!bodyless || body.is_empty(), "the request has a body");
    check_target(target)?;
    check_framing(headers, body)?;
    let mut fields: Vec<Value> = vec![
        "flare-dashboard-forwarding".into(),
        1.into(),
        method.as_str().into(),
        target.into(),
        body.len().into(),
        sha256_hex(body).into(),
    ];
    fields.extend(bound.into_iter().map(Value::from));
    fields.extend([json!(address), json!(timestamp), json!(nonce)]);
    let message = serde_json::to_vec(&fields)?;
    let signature = URL_SAFE_NO_PAD.decode(proof(SIGNATURE)?)?;
    ensure!(
        hmac_matches(key, &[&message], &signature),
        "the signature does not match"
    );
    Ok(Proof {
        address: ip,
        nonce: nonce.to_owned(),
        lifetime: timestamp + SKEW_SECONDS - now + 1,
    })
}

fn refused(error: ApiError, reason: &'static str) -> Response {
    let mut response = error.into_response();
    response.headers_mut().insert(
        HeaderName::from_static("x-flare-proxy-error"),
        HeaderValue::from_static(reason),
    );
    response
}

fn closed() -> Response {
    refused(
        unavailable("Dashboard forwarding unavailable"),
        "unavailable",
    )
}

fn invalid() -> Response {
    refused(
        unauthorized(
            "invalid_forwarding_proof",
            "Invalid dashboard forwarding proof",
        ),
        "invalid-proof",
    )
}

pub async fn middleware(
    State(Forwarding { app, key }): State<Forwarding>,
    request: Request,
    next: Next,
) -> Response {
    if !request.headers().keys().any(reserved) {
        return next.run(request).await;
    }
    let Some(key) = key else {
        return closed();
    };
    let (mut parts, body) = request.into_parts();
    let Ok(body) = to_bytes(body, app.config.body_limit_bytes).await else {
        return ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "validation_error",
            "The request body is too large or could not be read.",
        )
        .into_response();
    };
    let target = parts.uri.path_and_query().map_or("", PathAndQuery::as_str);
    let now = Utc::now().timestamp();
    let proof = match verify(&key, &parts.method, target, &parts.headers, &body, now) {
        Ok(proof) => proof,
        Err(error) => {
            tracing::debug!(%error, "dashboard forwarding refused");
            return invalid();
        }
    };
    match one_time::claim(
        &app.db,
        Purpose::DashboardProof,
        &proof.nonce,
        "",
        proof.lifetime,
    )
    .await
    {
        Ok(true) => {}
        Ok(false) => return invalid(),
        Err(error) => {
            tracing::error!(%error, "the forwarding nonce could not be stored");
            return closed();
        }
    }
    parts
        .extensions
        .insert(VerifiedAddress(proof.address.to_canonical()));
    next.run(Request::from_parts(parts, Body::from(body))).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_proof_of_the_dashboard_is_accepted() {
        let headers: HeaderMap = [
            ("authorization", "Bearer session-fixture"),
            ("x-org-id", "org-fixture"),
            ("x-environment-id", "env-fixture"),
            ("idempotency-key", "submission-fixture"),
            ("content-type", "application/json"),
            (
                "traceparent",
                "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01",
            ),
            (INBOX_AUTHORIZATION, "Bearer inbox-fixture"),
            (VERSION, "1"),
            (TIMESTAMP, "1800000000"),
            (NONCE, "0123456789abcdef0123456789abcdef"),
            (CLIENT_IP, "2001:db8::25"),
            (SIGNATURE, "u183rV61C5EXk3jzNzIwXssT02tAlsQ6ihFPG8b4J7M"),
        ]
        .into_iter()
        .map(|(name, value)| {
            (
                HeaderName::from_static(name),
                HeaderValue::from_static(value),
            )
        })
        .collect();
        let accepted = |at| {
            verify(
                &[7; 32],
                &Method::POST,
                "/v1/email?cursor=a%2Fb&limit=20",
                &headers,
                &Bytes::from("{ \"subject\": \"Bonjour 🌅\" }"),
                at,
            )
        };
        let proof = accepted(1_800_000_000).unwrap();
        assert_eq!(proof.address, "2001:db8::25".parse::<IpAddr>().unwrap());
        assert_eq!(proof.lifetime, 61);
        assert_eq!(accepted(1_800_000_060).unwrap().lifetime, 1);
        assert_eq!(accepted(1_799_999_940).unwrap().lifetime, 121);
        assert!(accepted(1_800_000_061).is_err() && accepted(1_799_999_939).is_err());
    }
}

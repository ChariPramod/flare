use crate::shared::{Api, PASSWORD, won};
use axum::{
    Form, Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flare_core::testing::{TestResponse, dkim_pair};
use rsa::{
    RsaPrivateKey, pkcs1::EncodeRsaPrivateKey, pkcs8::DecodePrivateKey, traits::PublicKeyParts,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::net::TcpListener;
use url::Url;

const CLIENT: &str = "flare-client";
const SECRET: &str = "flare-client-secret";

#[derive(Default)]
struct Book {
    issuer: String,
    challenge: String,
    nonce: String,
    change: Value,
    algorithm: Option<jsonwebtoken::Algorithm>,
    codes: Vec<String>,
}

type Shared = Arc<Mutex<Book>>;

async fn discovery(State(book): State<Shared>) -> Json<Value> {
    let issuer = book.lock().unwrap().issuer.clone();
    Json(json!({
        "issuer": issuer,
        "authorization_endpoint": format!("{issuer}/authorize?tenant=1"),
        "token_endpoint": format!("{issuer}/token"),
        "jwks_uri": format!("{issuer}/keys"),
    }))
}

async fn keys() -> Json<Value> {
    let key = RsaPrivateKey::from_pkcs8_pem(&dkim_pair().private_pem).unwrap();
    let encode = |number: Vec<u8>| URL_SAFE_NO_PAD.encode(number);
    Json(json!({"keys": [{
        "kty": "RSA", "kid": "one", "use": "sig", "alg": "RS256",
        "n": encode(key.n().to_bytes_be()), "e": encode(key.e().to_bytes_be()),
    }]}))
}

async fn token(
    State(book): State<Shared>,
    Form(form): Form<HashMap<String, String>>,
) -> Result<Json<Value>, StatusCode> {
    let mut book = book.lock().unwrap();
    let verifier = URL_SAFE_NO_PAD.encode(Sha256::digest(&form["code_verifier"]));
    let known = book.codes.iter().position(|code| *code == form["code"]);
    let trusted = form["client_id"] == CLIENT
        && form["client_secret"] == SECRET
        && form["grant_type"] == "authorization_code"
        && form["redirect_uri"] == "http://localhost:4000/v1/auth/oidc/callback"
        && verifier == book.challenge;
    let (Some(index), true) = (known, trusted) else {
        return Err(StatusCode::BAD_REQUEST);
    };
    book.codes.remove(index);
    let now = chrono::Utc::now().timestamp();
    let mut claims = json!({
        "iss": book.issuer, "sub": "person-1", "aud": CLIENT, "iat": now, "exp": now + 60,
        "nonce": book.nonce, "email": "Owner@example.com", "email_verified": true,
    });
    for (name, value) in book.change.as_object().into_iter().flatten() {
        claims[name] = value.clone();
    }
    let (algorithm, key) = match book.algorithm {
        Some(algorithm) => (
            algorithm,
            jsonwebtoken::EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        ),
        None => (
            jsonwebtoken::Algorithm::RS256,
            jsonwebtoken::EncodingKey::from_rsa_der(
                RsaPrivateKey::from_pkcs8_pem(&dkim_pair().private_pem)
                    .unwrap()
                    .to_pkcs1_der()
                    .unwrap()
                    .as_bytes(),
            ),
        ),
    };
    let header = jsonwebtoken::Header {
        kid: Some("one".into()),
        ..jsonwebtoken::Header::new(algorithm)
    };
    let id_token = jsonwebtoken::encode(&header, &claims, &key).unwrap();
    Ok(Json(
        json!({"token_type": "Bearer", "access_token": "x", "id_token": id_token}),
    ))
}

struct Sso {
    api: Api,
    book: Shared,
}

struct Started {
    state: String,
    cookie: String,
}

impl Sso {
    async fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let issuer = format!("http://{}", listener.local_addr().unwrap());
        let book = Shared::default();
        book.lock().unwrap().issuer = issuer.clone();
        let provider = Router::new()
            .route("/.well-known/openid-configuration", get(discovery))
            .route("/keys", get(keys))
            .route("/token", post(token))
            .with_state(book.clone());
        tokio::spawn(async move { axum::serve(listener, provider).await });
        let api = Api::with_env(&[
            ("OIDC_ISSUER", &issuer),
            ("OIDC_CLIENT_ID", CLIENT),
            ("OIDC_CLIENT_SECRET", SECRET),
        ])
        .await;
        Self { api, book }
    }

    async fn start(&self) -> Started {
        let answer = self.api.public("GET", "/v1/auth/oidc", json!({})).await;
        assert_eq!(answer.status.as_u16(), 302);
        let cookie = answer.headers["set-cookie"].to_str().unwrap().to_owned();
        assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"));
        assert!(cookie.contains("Path=/v1/auth/oidc") && !cookie.contains("Secure"));
        let url = Url::parse(answer.headers["location"].to_str().unwrap()).unwrap();
        let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(query["tenant"], "1");
        assert_eq!(query["scope"], "openid email profile");
        assert_eq!(query["code_challenge_method"], "S256");
        let mut book = self.book.lock().unwrap();
        book.challenge = query["code_challenge"].clone();
        book.nonce = query["nonce"].clone();
        book.codes.push("provider-code".into());
        Started {
            state: query["state"].clone(),
            cookie: cookie.split(';').next().unwrap().to_owned(),
        }
    }

    async fn finish(&self, started: &Started) -> TestResponse {
        self.callback(&started.state, &started.cookie).await
    }

    async fn callback(&self, state: &str, cookie: &str) -> TestResponse {
        self.api
            .with_headers(
                "GET",
                &format!("/v1/auth/oidc/callback?code=provider-code&state={state}"),
                None,
                &[("authorization", ""), ("cookie", cookie)],
            )
            .await
    }

    async fn code(&self) -> String {
        let done = self.finish(&self.start().await).await;
        assert_eq!(done.status.as_u16(), 302, "{:?}", done.json);
        assert!(
            done.headers["set-cookie"]
                .to_str()
                .unwrap()
                .contains("1970")
        );
        done.headers["location"]
            .to_str()
            .unwrap()
            .strip_prefix("http://localhost:3000/login?code=")
            .unwrap()
            .to_owned()
    }

    async fn exchange(&self, body: Value) -> TestResponse {
        self.api.public("POST", "/v1/auth/exchange", body).await
    }
}

#[tokio::test]
async fn a_verified_person_signs_in_once() {
    let sso = Sso::new().await;
    let config = sso
        .api
        .public("GET", "/v1/auth/config", json!({}))
        .await
        .expect(200);
    assert_eq!(
        config,
        json!({"oidc_url": "http://localhost:4000/v1/auth/oidc"})
    );
    let code = sso.code().await;
    let issued = sso.exchange(json!({"code": code})).await.expect(201);
    assert_eq!(issued["user"]["email"], "owner@example.com");
    sso.exchange(json!({"code": code})).await.expect(401);
    sso.exchange(json!({"code": "short"})).await.expect(400);
    let raced = json!({"code": sso.code().await});
    let (first, second) = tokio::join!(sso.exchange(raced.clone()), sso.exchange(raced));
    assert_eq!(won(&[first, second], 201), 1);
    sso.api
        .execute("update users set email = 'renamed@example.com'")
        .await;
    let code = sso.code().await;
    let again = sso.exchange(json!({"code": code})).await.expect(201);
    assert_eq!(again["user"]["id"], issued["user"]["id"]);
    let links: i64 = sso.api.value("select count(*) from oidc_identities").await;
    assert_eq!(links, 1);
    let stored: i64 = sso
        .api
        .value(&format!(
            "select count(*) from one_time_tokens where token_hash = '{code}' or payload like '%{code}%'"
        ))
        .await;
    assert_eq!(stored, 0);
}

#[tokio::test]
async fn the_state_belongs_to_one_browser_and_one_use() {
    let sso = Sso::new().await;
    let started = sso.start().await;
    sso.callback(&started.state, "").await.expect(401);
    sso.callback(&started.state, "flare_oidc_state=other")
        .await
        .expect(401);
    sso.callback("other", "flare_oidc_state=other")
        .await
        .expect(401);
    assert_eq!(sso.finish(&started).await.status.as_u16(), 302);
    sso.finish(&started).await.expect(401);
    let raced = sso.start().await;
    let (first, second) = tokio::join!(sso.finish(&raced), sso.finish(&raced));
    assert_eq!(won(&[first, second], 302), 1);
    let late = sso.start().await;
    sso.api
        .execute("update one_time_tokens set expires_at = now()")
        .await;
    sso.finish(&late).await.expect(401);
    sso.api
        .public("GET", "/v1/auth/oidc/callback", json!({}))
        .await
        .expect(400);
}

#[tokio::test]
async fn identities_that_are_not_proven_are_refused() {
    let sso = Sso::new().await;
    let now = chrono::Utc::now().timestamp();
    for change in [
        json!({"email_verified": false}),
        json!({"email_verified": "true"}),
        json!({"email": null}),
        json!({"nonce": "other"}),
        json!({"aud": "someone-else"}),
        json!({"aud": [CLIENT, "someone-else"]}),
        json!({"azp": "someone-else"}),
        json!({"iss": "https://evil.test"}),
        json!({"exp": now - 60}),
    ] {
        sso.book.lock().unwrap().change = change.clone();
        let refused = sso.finish(&sso.start().await).await;
        assert_eq!(refused.status.as_u16(), 401, "{change}");
    }
    sso.book.lock().unwrap().change = json!({});
    sso.book.lock().unwrap().algorithm = Some(jsonwebtoken::Algorithm::HS256);
    sso.finish(&sso.start().await).await.expect(401);
    sso.book.lock().unwrap().algorithm = None;
    sso.book.lock().unwrap().change = json!({"email": "nobody@example.com"});
    sso.finish(&sso.start().await).await.expect(403);
    let links: i64 = sso.api.value("select count(*) from oidc_identities").await;
    assert_eq!(links, 0);
}

#[tokio::test]
async fn single_sign_on_does_not_replace_the_second_factor() {
    let sso = Sso::new().await;
    sso.api.set_password(PASSWORD).await;
    let secret = flare_identity::totp::new_secret();
    let sealed = sso
        .api
        .test
        .app
        .cipher
        .encrypt(&secret, &format!("mfa:{}", sso.api.test.user_id))
        .unwrap();
    sso.api
        .execute(&format!("update users set mfa_secret = '{sealed}'"))
        .await;
    let code = sso.code().await;
    sso.exchange(json!({"code": code})).await.expect(401);
    sso.exchange(json!({"code": code, "mfa_code": "000000"}))
        .await
        .expect(401);
    let step = chrono::Utc::now().timestamp() / 30;
    let mfa = flare_identity::totp::code(&secret, step).unwrap();
    sso.exchange(json!({"code": code, "mfa_code": mfa}))
        .await
        .expect(201);
    let next = flare_identity::totp::code(&secret, step + 1).unwrap();
    sso.exchange(json!({"code": code, "mfa_code": next}))
        .await
        .expect(401);
}

#[tokio::test]
async fn sign_in_says_so_when_there_is_no_provider() {
    let api = Api::new().await;
    api.public("GET", "/v1/auth/oidc", json!({}))
        .await
        .expect(400);
    let config = api
        .public("GET", "/v1/auth/config", json!({}))
        .await
        .expect(200);
    assert_eq!(config, json!({"oidc_url": null}));
    let sso = Sso::new().await;
    sso.book.lock().unwrap().issuer = "https://evil.test".into();
    sso.api
        .public("GET", "/v1/auth/oidc", json!({}))
        .await
        .expect(503);
}

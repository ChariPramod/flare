use crate::input::{bad, unavailable};
use anyhow::{Context, Result, ensure};
use flare_core::{ApiError, App};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation, decode, decode_header,
    jwk::{Jwk, JwkSet, PublicKeyUse},
};
use reqwest::{Client, redirect::Policy};
use serde::{
    Deserialize, Deserializer,
    de::{DeserializeOwned, Error},
};
use serde_json::Value;
use std::time::Duration;
use subtle::ConstantTimeEq;
use url::{Host, Url};

const TIMEOUT: Duration = Duration::from_secs(10);
const LEEWAY_SECONDS: u64 = 30;
const MAX_ANSWER: usize = 1024 * 1024;
const ALGORITHMS: &[Algorithm] = &[
    Algorithm::RS256,
    Algorithm::RS384,
    Algorithm::RS512,
    Algorithm::PS256,
    Algorithm::PS384,
    Algorithm::PS512,
    Algorithm::ES256,
    Algorithm::ES384,
    Algorithm::EdDSA,
];

#[derive(Deserialize)]
struct Metadata {
    issuer: String,
    #[serde(deserialize_with = "endpoint")]
    authorization_endpoint: Url,
    #[serde(deserialize_with = "endpoint")]
    token_endpoint: Url,
    #[serde(deserialize_with = "endpoint")]
    jwks_uri: Url,
}

fn endpoint<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Url, D::Error> {
    let url: Url = String::deserialize(deserializer)?
        .parse()
        .map_err(D::Error::custom)?;
    check_transport(&url).map_err(D::Error::custom)?;
    Ok(url)
}

pub struct Provider {
    http: Client,
    client_id: String,
    client_secret: String,
    metadata: Metadata,
}

pub struct SignIn<'a> {
    pub code: Option<&'a str>,
    pub issuer: Option<&'a str>,
    pub redirect_uri: &'a str,
    pub verifier: &'a str,
    pub nonce: &'a str,
}

pub struct Person {
    pub issuer: String,
    pub subject: String,
    pub email: Option<String>,
    pub email_verified: bool,
}

#[derive(Deserialize)]
struct Tokens {
    id_token: String,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: String,
    aud: Value,
    azp: Option<String>,
    #[serde(rename = "iat")]
    _iat: i64,
    nonce: Option<String>,
    email: Option<Value>,
    email_verified: Option<Value>,
}

fn check_transport(url: &Url) -> Result<()> {
    let loopback = match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && loopback),
        "the OIDC provider must use HTTPS"
    );
    Ok(())
}

async fn answer<T: DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T> {
    let mut response = request
        .send()
        .await
        .map_err(reqwest::Error::without_url)?
        .error_for_status()
        .map_err(reqwest::Error::without_url)?;
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(reqwest::Error::without_url)?
    {
        ensure!(
            body.len() + chunk.len() <= MAX_ANSWER,
            "the answer is too large"
        );
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body)
        .ok()
        .context("the answer is not the expected JSON")
}

impl Provider {
    pub async fn discover(app: &App) -> flare_core::Result<Self> {
        let setting = |name| app.config.env.get(name).cloned();
        let (Some(issuer), Some(client_id), Some(client_secret)) = (
            setting("OIDC_ISSUER"),
            setting("OIDC_CLIENT_ID"),
            setting("OIDC_CLIENT_SECRET"),
        ) else {
            return Err(bad("OIDC is not configured"));
        };
        Self::load(&issuer, client_id, client_secret)
            .await
            .map_err(|source| ApiError {
                source: Some(source.context("OIDC discovery failed")),
                ..unavailable("The single sign-on provider cannot be reached. Try again.")
            })
    }

    async fn load(issuer: &str, client_id: String, client_secret: String) -> Result<Self> {
        let expected = Url::parse(issuer).context("OIDC_ISSUER is not a URL")?;
        check_transport(&expected)?;
        let http = Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .timeout(TIMEOUT)
            .build()?;
        let address = format!(
            "{}/.well-known/openid-configuration",
            expected.as_str().trim_end_matches('/')
        );
        let metadata: Metadata = answer(http.get(address)).await?;
        ensure!(
            Url::parse(&metadata.issuer).is_ok_and(|issuer| issuer == expected),
            "the provider names another issuer"
        );
        Ok(Self {
            http,
            client_id,
            client_secret,
            metadata,
        })
    }

    pub fn authorization_url(
        &self,
        redirect_uri: &str,
        state: &str,
        nonce: &str,
        challenge: &str,
    ) -> Url {
        let mut url = self.metadata.authorization_endpoint.clone();
        url.query_pairs_mut().extend_pairs([
            ("client_id", self.client_id.as_str()),
            ("response_type", "code"),
            ("redirect_uri", redirect_uri),
            ("scope", "openid email profile"),
            ("state", state),
            ("nonce", nonce),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ]);
        url
    }

    pub async fn redeem(&self, sign_in: &SignIn<'_>) -> Result<Person> {
        ensure!(
            sign_in
                .issuer
                .is_none_or(|issuer| issuer == self.metadata.issuer),
            "the answer comes from another issuer"
        );
        let code = sign_in.code.context("the provider sent no code")?;
        let request = self.http.post(self.metadata.token_endpoint.clone()).form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", sign_in.redirect_uri),
            ("client_id", &self.client_id),
            ("client_secret", &self.client_secret),
            ("code_verifier", sign_in.verifier),
        ]);
        let tokens: Tokens = answer(request).await?;
        let keys: JwkSet = answer(self.http.get(self.metadata.jwks_uri.clone())).await?;
        self.verify(&tokens.id_token, &keys, sign_in.nonce)
    }

    fn verify(&self, token: &str, keys: &JwkSet, nonce: &str) -> Result<Person> {
        let header = decode_header(token)?;
        ensure!(
            ALGORITHMS.contains(&header.alg),
            "the ID token uses a refused algorithm"
        );
        let mut validation = Validation::new(header.alg);
        validation.leeway = LEEWAY_SECONDS;
        validation.validate_nbf = true;
        validation.set_issuer(&[&self.metadata.issuer]);
        validation.set_audience(&[&self.client_id]);
        validation.set_required_spec_claims(&["exp", "iss", "aud", "sub"]);
        let signs = |key: &&Jwk| {
            !matches!(
                &key.common.public_key_use,
                Some(PublicKeyUse::Encryption | PublicKeyUse::Other(_))
            ) && match &header.kid {
                Some(kid) => key.common.key_id.as_ref() == Some(kid),
                None => true,
            }
        };
        let claims: Claims = keys
            .keys
            .iter()
            .filter(signs)
            .filter_map(|key| DecodingKey::from_jwk(key).ok())
            .find_map(|key| decode(token, &key, &validation).ok())
            .context("the ID token is not valid")?
            .claims;
        let several = claims
            .aud
            .as_array()
            .is_some_and(|audience| audience.len() > 1);
        ensure!(
            match &claims.azp {
                Some(party) => *party == self.client_id,
                None => !several,
            },
            "the ID token is for another party"
        );
        let given = claims.nonce.unwrap_or_default();
        ensure!(
            bool::from(given.as_bytes().ct_eq(nonce.as_bytes())),
            "the ID token has another nonce"
        );
        Ok(Person {
            issuer: claims.iss,
            subject: claims.sub,
            email: claims
                .email
                .and_then(|email| email.as_str().map(str::to_owned)),
            email_verified: claims.email_verified == Some(Value::Bool(true)),
        })
    }
}

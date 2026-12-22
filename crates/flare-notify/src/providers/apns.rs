use super::{Call, Message, address, credential};
use crate::{failure::Failure, integrations::Integration};
use base64::{Engine, engine::general_purpose::STANDARD};
use dashmap::DashMap;
use flare_core::{App, crypto::sha256_hex};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use serde_json::{Value, json};
use std::sync::LazyLock;
use uuid::Uuid;

const TOKEN_LIFE: i64 = 1800;

static TOKENS: LazyLock<DashMap<String, (i64, String)>> = LazyLock::new(DashMap::new);

fn wrong_key() -> Failure {
    Failure::fatal(
        "invalid_credentials",
        "The `privateKey` must be the content of the .p8 file from Apple.",
    )
}

fn signing_key(pem: &str) -> Result<EncodingKey, Failure> {
    let encoded: String = pem
        .replace("\\n", "\n")
        .lines()
        .map(str::trim)
        .filter(|line| !line.starts_with("-----"))
        .collect();
    let der = STANDARD.decode(encoded).map_err(|_| wrong_key())?;
    Ok(EncodingKey::from_ec_der(&der))
}

fn header(value: &str) -> Result<HeaderValue, Failure> {
    HeaderValue::from_str(value).map_err(|_| {
        Failure::fatal(
            "invalid_credentials",
            "The Apple Push integration holds a value that can't be sent.",
        )
    })
}

fn message_id(execution_id: Uuid, token: &str) -> String {
    let digest = sha256_hex(format!("{execution_id}/{token}"));
    u128::from_str_radix(&digest[..32], 16)
        .map_or(execution_id, Uuid::from_u128)
        .to_string()
}

fn provider_token(integration: &Integration) -> Result<String, Failure> {
    let team = credential(integration, "teamId")?;
    let key_id = credential(integration, "keyId")?;
    let pem = credential(integration, "privateKey")?;
    let name = sha256_hex(format!("{team}/{key_id}/{pem}"));
    let now = chrono::Utc::now().timestamp();
    let fresh = TOKENS
        .get(&name)
        .filter(|token| now - token.0 < TOKEN_LIFE)
        .map(|token| token.1.clone());
    if let Some(token) = fresh {
        return Ok(token);
    }
    let head = Header {
        kid: Some(key_id.to_owned()),
        ..Header::new(Algorithm::ES256)
    };
    let claims = json!({"iss": team, "iat": now});
    let token =
        jsonwebtoken::encode(&head, &claims, &signing_key(pem)?).map_err(|_| wrong_key())?;
    TOKENS.retain(|_, token| now - token.0 < TOKEN_LIFE);
    TOKENS.insert(name, (now, token.clone()));
    Ok(token)
}

pub fn notification(
    app: &App,
    integration: &Integration,
    message: &Message,
    token: &str,
    execution_id: Uuid,
) -> Result<Call, Failure> {
    if token.is_empty() || !token.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(Failure::fatal(
            "invalid_device_token",
            "An Apple device token has only hexadecimal digits.",
        ));
    }
    let sandbox = integration
        .credentials
        .get("sandbox")
        .is_some_and(|value| value == "true");
    let host = if sandbox {
        "https://api.sandbox.push.apple.com"
    } else {
        "https://api.push.apple.com"
    };
    let mut url = address(app, "APNS_API_URL", host)?;
    url.set_path(&format!("/3/device/{token}"));
    let jwt = provider_token(integration)?;
    let mut authorization = header(&format!("bearer {jwt}"))?;
    authorization.set_sensitive(true);
    let id = message_id(execution_id, token);
    let headers = HeaderMap::from_iter([
        (AUTHORIZATION, authorization),
        (CONTENT_TYPE, HeaderValue::from_static("application/json")),
        (
            HeaderName::from_static("apns-topic"),
            header(credential(integration, "bundleId")?)?,
        ),
        (
            HeaderName::from_static("apns-push-type"),
            HeaderValue::from_static("alert"),
        ),
        (HeaderName::from_static("apns-id"), header(&id)?),
    ]);
    let mut body = json!({"aps": {"alert": {"title": message.title, "body": message.body}, "sound": "default"}});
    if let (Some(body), Value::Object(data)) = (body.as_object_mut(), &message.data) {
        for (name, value) in data.iter().filter(|(name, _)| *name != "aps") {
            body.insert(name.clone(), value.clone());
        }
    }
    Ok(Call {
        url,
        headers,
        body: body.to_string(),
    })
}

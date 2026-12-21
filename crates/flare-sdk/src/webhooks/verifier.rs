use super::WebhookEvent;
use crate::error::{Error, Result};
use base64::{Engine, engine::general_purpose::STANDARD};
use hmac::{Hmac, Mac};
use reqwest::header::HeaderMap;
use sha2::Sha256;
use std::time::{SystemTime, UNIX_EPOCH};

const TOLERANCE_SECONDS: u64 = 300;

#[derive(Clone)]
pub struct Verifier {
    key: Hmac<Sha256>,
}

impl Verifier {
    pub fn new(signing_secret: &str) -> Result<Self> {
        let encoded = signing_secret
            .strip_prefix("whsec_")
            .unwrap_or(signing_secret);
        let key = STANDARD
            .decode(encoded)
            .ok()
            .filter(|key| !key.is_empty())
            .and_then(|key| Hmac::new_from_slice(&key).ok())
            .ok_or_else(|| Error::Configuration("the signing secret is malformed".into()))?;
        Ok(Self { key })
    }

    pub fn new_secret() -> String {
        format!("whsec_{}", STANDARD.encode(rand::random::<[u8; 32]>()))
    }

    fn mac(&self, id: &str, timestamp: u64, body: &[u8]) -> Hmac<Sha256> {
        self.key
            .clone()
            .chain_update(format!("{id}.{timestamp}."))
            .chain_update(body)
    }

    pub fn sign(&self, id: &str, timestamp: u64, body: &[u8]) -> String {
        let signature = self.mac(id, timestamp, body).finalize().into_bytes();
        format!("v1,{}", STANDARD.encode(signature))
    }

    pub fn verify(&self, headers: &HeaderMap, body: &[u8]) -> Result<WebhookEvent> {
        let header = |name: &str| {
            ["svix", "webhook"]
                .iter()
                .find_map(|family| headers.get(format!("{family}-{name}")))
                .and_then(|value| value.to_str().ok())
        };
        let id = header("id").ok_or(Error::Signature("the id header is missing"))?;
        let timestamp: u64 = header("timestamp")
            .and_then(|value| value.parse().ok())
            .ok_or(Error::Signature("the timestamp header is missing"))?;
        let signatures =
            header("signature").ok_or(Error::Signature("the signature header is missing"))?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |elapsed| elapsed.as_secs());
        if now.abs_diff(timestamp) > TOLERANCE_SECONDS {
            return Err(Error::Signature("the timestamp is too old or too new"));
        }
        let authentic = signatures
            .split(' ')
            .filter_map(|signature| signature.strip_prefix("v1,"))
            .filter_map(|signature| STANDARD.decode(signature).ok())
            .any(|signature| {
                self.mac(id, timestamp, body)
                    .verify_slice(&signature)
                    .is_ok()
            });
        if !authentic {
            return Err(Error::Signature("no signature matches"));
        }
        serde_json::from_slice(body).map_err(Error::Decode)
    }
}

use aes_gcm::{
    Aes256Gcm, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};

const TAG_LENGTH: usize = 16;

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    rand::rng().fill_bytes(&mut bytes);
    bytes
}

pub fn sha256_hex(value: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(value.as_ref()))
}

pub fn hmac_sha256(key: &[u8], parts: &[&[u8]]) -> Vec<u8> {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac accepts any key length");
    for part in parts {
        mac.update(part);
    }
    mac.finalize().into_bytes().to_vec()
}

pub fn hmac_matches(key: &[u8], parts: &[&[u8]], signature: &[u8]) -> bool {
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac accepts any key length");
    for part in parts {
        mac.update(part);
    }
    mac.verify_slice(signature).is_ok()
}

pub struct ApiKeyToken {
    pub token: String,
    pub hash: String,
    pub prefix: String,
}

pub fn new_api_key() -> ApiKeyToken {
    let token = format!("fl_{}", URL_SAFE_NO_PAD.encode(random_bytes::<32>()));
    ApiKeyToken {
        hash: sha256_hex(&token),
        prefix: token[..11].to_owned(),
        token,
    }
}

pub fn new_webhook_secret() -> String {
    format!("whsec_{}", STANDARD.encode(random_bytes::<32>()))
}

#[derive(Clone)]
pub struct Cipher(Aes256Gcm);

impl Cipher {
    pub fn from_base64(key: &str) -> Result<Self> {
        let bytes = STANDARD
            .decode(key)
            .context("encryption key must be base64")?;
        ensure!(bytes.len() == 32, "encryption key must be 32 bytes");
        Ok(Self(Aes256Gcm::new_from_slice(&bytes)?))
    }

    pub fn encrypt(&self, value: &str, scope: &str) -> Result<String> {
        let iv = random_bytes::<12>();
        let payload = Payload {
            msg: value.as_bytes(),
            aad: scope.as_bytes(),
        };
        let mut data = self
            .0
            .encrypt(Nonce::from_slice(&iv), payload)
            .map_err(|_| anyhow::anyhow!("encryption failed"))?;
        let tag = data.split_off(data.len() - TAG_LENGTH);
        Ok(format!(
            "v1.{}.{}.{}",
            URL_SAFE_NO_PAD.encode(iv),
            URL_SAFE_NO_PAD.encode(tag),
            URL_SAFE_NO_PAD.encode(data)
        ))
    }

    pub fn decrypt(&self, value: &str, scope: &str) -> Result<String> {
        let parts: Vec<&str> = value.split('.').collect();
        let ["v1", iv, tag, data] = parts[..] else {
            bail!("invalid encrypted value");
        };
        let iv = URL_SAFE_NO_PAD.decode(iv)?;
        ensure!(iv.len() == 12, "invalid encrypted value");
        let mut message = URL_SAFE_NO_PAD.decode(data)?;
        message.extend(URL_SAFE_NO_PAD.decode(tag)?);
        let payload = Payload {
            msg: &message,
            aad: scope.as_bytes(),
        };
        let plain = self
            .0
            .decrypt(Nonce::from_slice(&iv), payload)
            .map_err(|_| anyhow::anyhow!("decryption failed"))?;
        Ok(String::from_utf8(plain)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    const FROM_NODE: &str = "v1.AAAAAAAAAAAAAAAA.r3YSrhJOQqgNySFcHnPKmA.fdnUstBIrt9xhcdafEmwuA";

    #[test]
    fn round_trips_and_binds_the_scope() {
        let cipher = Cipher::from_base64(KEY).unwrap();
        let sealed = cipher.encrypt("secret", "org/env").unwrap();
        assert_eq!(cipher.decrypt(&sealed, "org/env").unwrap(), "secret");
        assert!(cipher.decrypt(&sealed, "org/other").is_err());
    }

    #[test]
    fn rejects_malformed_values() {
        let cipher = Cipher::from_base64(KEY).unwrap();
        for value in ["", "v1.a.b", "v2.a.b.c", "v1.AA.AA.AA"] {
            assert!(cipher.decrypt(value, "org/env").is_err());
        }
    }

    #[test]
    fn reads_values_sealed_by_the_typescript_api() {
        let cipher = Cipher::from_base64(KEY).unwrap();
        assert_eq!(
            cipher.decrypt(FROM_NODE, "org/env").unwrap(),
            "sealed-by-node!!"
        );
    }

    #[test]
    fn api_keys_have_the_flare_shape() {
        let key = new_api_key();
        assert!(key.token.starts_with("fl_"));
        assert_eq!(key.token.len(), 46);
        assert_eq!(key.prefix, key.token[..11]);
        assert_eq!(key.hash, sha256_hex(&key.token));
    }
}

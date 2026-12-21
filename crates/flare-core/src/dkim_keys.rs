use anyhow::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use rsa::{
    RsaPrivateKey,
    pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey, LineEnding},
    rand_core::OsRng,
};

const BITS: usize = 2048;

#[derive(Clone)]
pub struct DkimPair {
    pub private_pem: String,
    pub public_key: String,
}

impl DkimPair {
    pub fn generate_rsa() -> Result<Self> {
        Self::describe(&RsaPrivateKey::new(&mut OsRng, BITS)?)
    }

    pub fn from_private_pem(pem: &str) -> Result<Self> {
        Self::describe(&RsaPrivateKey::from_pkcs8_pem(pem)?)
    }

    fn describe(key: &RsaPrivateKey) -> Result<Self> {
        Ok(Self {
            private_pem: key.to_pkcs8_pem(LineEnding::LF)?.to_string(),
            public_key: STANDARD.encode(key.to_public_key().to_public_key_der()?.as_bytes()),
        })
    }
}

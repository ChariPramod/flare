use base64::{Engine, engine::general_purpose::STANDARD};
use rsa::{
    Pkcs1v15Sign, RsaPublicKey, pkcs1::DecodeRsaPublicKey, pkcs8::DecodePublicKey,
    traits::PublicKeyParts,
};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use x509_parser::parse_x509_certificate;

const SMALLEST_MODULUS: usize = 1024 / 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hash {
    Sha1,
    Sha256,
}

pub fn is_signed(pem: &str, hash: Hash, content: &[u8], signature: &[u8]) -> bool {
    let Some(key) = public_key(pem.trim()).filter(|key| key.size() >= SMALLEST_MODULUS) else {
        return false;
    };
    match hash {
        Hash::Sha1 => key.verify(
            Pkcs1v15Sign::new::<Sha1>(),
            &Sha1::digest(content),
            signature,
        ),
        Hash::Sha256 => key.verify(
            Pkcs1v15Sign::new::<Sha256>(),
            &Sha256::digest(content),
            signature,
        ),
    }
    .is_ok()
}

fn public_key(pem: &str) -> Option<RsaPublicKey> {
    let (label, rest) = pem.strip_prefix("-----BEGIN ")?.split_once("-----")?;
    let (encoded, _) = rest.split_once("-----END ")?;
    let encoded: String = encoded.split_ascii_whitespace().collect();
    let der = STANDARD.decode(encoded).ok()?;
    match label {
        "CERTIFICATE" => {
            let (_, certificate) = parse_x509_certificate(&der).ok()?;
            RsaPublicKey::from_public_key_der(certificate.public_key().raw).ok()
        }
        "PUBLIC KEY" => RsaPublicKey::from_public_key_der(&der).ok(),
        "RSA PUBLIC KEY" => RsaPublicKey::from_pkcs1_der(&der).ok(),
        _ => None,
    }
}

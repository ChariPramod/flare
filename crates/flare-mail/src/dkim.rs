use anyhow::{Context, Result, anyhow};
use mail_auth::{
    crypto::{DkimKey, Ed25519Key, RsaKey, Sha256},
    dkim::DkimSigner,
    headers::HeaderWriter,
};
use rustls_pki_types::{PrivateKeyDer, pem::PemObject};

const SIGNED_HEADERS: &[&str] = &[
    "From",
    "Sender",
    "Reply-To",
    "Subject",
    "To",
    "Cc",
    "MIME-Version",
    "Content-Type",
    "Content-Transfer-Encoding",
    "Content-ID",
    "Content-Description",
    "In-Reply-To",
    "References",
    "List-Id",
    "List-Help",
    "List-Unsubscribe",
    "List-Unsubscribe-Post",
    "List-Subscribe",
    "List-Post",
    "List-Owner",
    "List-Archive",
];

pub struct SigningKey<'a> {
    pub domain: &'a str,
    pub selector: &'a str,
    pub private_pem: &'a str,
}

fn header_names(raw: &[u8]) -> Vec<String> {
    let end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .unwrap_or(raw.len());
    String::from_utf8_lossy(&raw[..end])
        .split("\r\n")
        .filter(|line| !line.starts_with([' ', '\t']))
        .filter_map(|line| line.split_once(':'))
        .map(|(name, _)| name.trim().to_ascii_lowercase())
        .collect()
}

fn private_key(pem: &str) -> Result<DkimKey> {
    let der =
        PrivateKeyDer::from_pem_slice(pem.as_bytes()).context("DKIM private key is not PEM")?;
    if let Ok(key) = Ed25519Key::from_pkcs8_maybe_unchecked_der(der.secret_der()) {
        return Ok(key.into());
    }
    let key = RsaKey::<Sha256>::from_key_der(der)
        .map_err(|error| anyhow!("{error}"))
        .context("DKIM private key is invalid")?;
    Ok(key.into())
}

pub fn sign(raw: &[u8], key: &SigningKey<'_>) -> Result<Vec<u8>> {
    sign_all(raw, std::slice::from_ref(key))
}

pub fn sign_all(raw: &[u8], keys: &[SigningKey<'_>]) -> Result<Vec<u8>> {
    let present = header_names(raw);
    let headers: Vec<&str> = SIGNED_HEADERS
        .iter()
        .copied()
        .filter(|name| present.contains(&name.to_ascii_lowercase()))
        .collect();
    let mut body_hash = None;
    let mut signatures = String::new();
    for key in keys {
        let signer = DkimSigner::from_key(private_key(key.private_pem)?)
            .domain(key.domain)
            .selector(key.selector)
            .headers(headers.iter().copied());
        let body_hash = body_hash.get_or_insert_with(|| signer.compute_body_hash(raw));
        let signature = signer
            .sign_with_body_hash(raw, body_hash)
            .map_err(|error| anyhow!("{error}"))
            .context("DKIM signing failed")?;
        signatures.push_str(&signature.to_header());
    }
    Ok([signatures.as_bytes(), raw].concat())
}

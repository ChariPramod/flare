use anyhow::{Context, Result};
use mail_auth::{
    crypto::{RsaKey, Sha256},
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

pub fn sign(raw: &[u8], key: &SigningKey<'_>) -> Result<Vec<u8>> {
    let present = header_names(raw);
    let headers: Vec<&str> = SIGNED_HEADERS
        .iter()
        .copied()
        .filter(|name| present.contains(&name.to_ascii_lowercase()))
        .collect();
    let der = PrivateKeyDer::from_pem_slice(key.private_pem.as_bytes())
        .context("DKIM private key is not PEM")?;
    let private = RsaKey::<Sha256>::from_key_der(der)
        .map_err(|error| anyhow::anyhow!("{error}"))
        .context("DKIM private key is invalid")?;
    let signature = DkimSigner::from_key(private)
        .domain(key.domain)
        .selector(key.selector)
        .headers(headers)
        .sign(raw)
        .map_err(|error| anyhow::anyhow!("{error}"))
        .context("DKIM signing failed")?
        .to_header();
    let mut signed = Vec::with_capacity(signature.len() + raw.len());
    signed.extend_from_slice(signature.as_bytes());
    signed.extend_from_slice(raw);
    Ok(signed)
}

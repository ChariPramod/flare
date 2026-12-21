use super::{admission::Plan, claim::Claim};
use anyhow::{Context, Result};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::App;
use flare_mail::dkim::{self, SigningKey};
use std::{ops::Range, str::from_utf8};

struct Content<'a> {
    signatures: &'a [u8],
    unsigned: &'a [u8],
    date: Range<usize>,
}

fn header_length(raw: &[u8]) -> usize {
    let mut length = 0;
    while let Some(found) = raw[length..].windows(2).position(|pair| pair == b"\r\n") {
        length += found + 2;
        if !matches!(raw.get(length), Some(b' ' | b'\t')) {
            return length;
        }
    }
    raw.len()
}

fn is_named(header: &[u8], name: &[u8]) -> bool {
    header.get(name.len()) == Some(&b':') && header[..name.len()].eq_ignore_ascii_case(name)
}

impl<'a> Content<'a> {
    fn read(raw: &'a [u8]) -> Self {
        let mut signed = 0;
        while is_named(&raw[signed..], b"dkim-signature") {
            signed += header_length(&raw[signed..]);
        }
        let (signatures, unsigned) = raw.split_at(signed);
        let mut date = 0..0;
        let mut start = 0;
        while start < unsigned.len() && !unsigned[start..].starts_with(b"\r\n") {
            let end = start + header_length(&unsigned[start..]);
            if is_named(&unsigned[start..], b"date") {
                date = start..end;
                break;
            }
            start = end;
        }
        Self {
            signatures,
            unsigned,
            date,
        }
    }

    fn is_signed_with(&self, selector: &str) -> bool {
        from_utf8(self.signatures).is_ok_and(|signatures| {
            signatures
                .split(';')
                .any(|tag| tag.trim().strip_prefix("s=") == Some(selector))
        })
    }

    fn is_dated(&self, date: DateTime<Utc>) -> bool {
        from_utf8(&self.unsigned[self.date.clone()])
            .ok()
            .and_then(|header| header.split_once(':'))
            .and_then(|(_, value)| DateTime::parse_from_rfc2822(value.trim()).ok())
            .is_some_and(|written| written.timestamp() == date.timestamp())
    }

    fn dated(&self, date: DateTime<Utc>) -> Vec<u8> {
        let header = format!("Date: {}\r\n", date.to_rfc2822());
        let before = &self.unsigned[..self.date.start];
        let after = &self.unsigned[self.date.end..];
        [before, header.as_bytes(), after].concat()
    }
}

pub async fn load(app: &App, claim: &Claim, plan: &Plan) -> Result<Bytes> {
    let key = plan
        .mime_key
        .as_deref()
        .context("the message content is gone")?;
    let raw = app.store.get(key, app.config.mime_max_bytes).await?;
    let content = Content::read(&raw);
    let domain = &plan.domain;
    if content.is_signed_with(&domain.dkim_selector) && content.is_dated(plan.date) {
        return Ok(raw);
    }
    let scope = format!("{}/{}", claim.tenant.org_id, claim.tenant.environment_id);
    let private_pem = app.cipher.decrypt(&domain.dkim_private_cipher, &scope)?;
    let key = SigningKey {
        domain: &domain.name,
        selector: &domain.dkim_selector,
        private_pem: &private_pem,
    };
    Ok(dkim::sign(&content.dated(plan.date), &key)?.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    const RAW: &str = "DKIM-Signature: v=1; a=rsa-sha256; s=old; d=example.com;\r\n\tb=aGk=;\r\n\
        Message-ID: <1@example.com>\r\nDate: Sun, 20 Dec 2026 10:00:00 +0000\r\nSubject: Hi\r\n\r\n\
        Date: in the body\r\n";

    #[test]
    fn the_date_is_replaced_in_place() {
        let content = Content::read(RAW.as_bytes());
        assert!(content.is_signed_with("old"));
        assert!(!content.is_signed_with("new"));
        let written = "2026-12-20T10:00:00.4Z".parse().unwrap();
        assert!(content.is_dated(written));
        let later = "2026-12-24T08:30:00Z".parse().unwrap();
        assert!(!content.is_dated(later));
        let dated = String::from_utf8(content.dated(later)).unwrap();
        assert_eq!(
            dated,
            "Message-ID: <1@example.com>\r\nDate: Thu, 24 Dec 2026 08:30:00 +0000\r\nSubject: Hi\r\n\r\n\
             Date: in the body\r\n"
        );
    }

    #[test]
    fn a_message_without_headers_gets_a_date() {
        let content = Content::read(b"\r\nDate: no header\r\n");
        let date = "2026-12-24T08:30:00Z".parse().unwrap();
        assert!(!content.is_dated(date));
        assert!(!content.is_signed_with(""));
        let dated = content.dated(date);
        assert!(dated.ends_with(b"+0000\r\n\r\nDate: no header\r\n"));
        assert_eq!(Content::read(b"").dated(date).len(), 39);
    }
}

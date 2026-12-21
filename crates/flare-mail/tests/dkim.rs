use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::testing::dkim_pair;
use flare_mail::{
    address::Mailbox,
    dkim::{SigningKey, sign, sign_all},
    mime::{Message, build},
};
use mail_auth::{
    AuthenticatedMessage, DkimResult, DnsCache, MessageAuthenticator, NoCache, Parameters,
    ResolverCache, TxtRecord,
    dkim::{DomainKey, generate::DkimKeyPair},
    dns::TxtRecordParser,
    hickory_resolver::config::{ResolverConfig, ResolverOpts},
};
use std::{borrow::Borrow, collections::HashMap, hash::Hash, time::Instant};

#[test]
fn signature_covers_sender_headers_but_not_message_id_or_date() {
    let pair = dkim_pair();
    let raw = b"From: a@example.com\r\nTo: b@example.org\r\nSubject: Hi\r\nDate: Sat, 19 Dec 2026 10:00:00 +0000\r\nMessage-ID: <x@example.com>\r\n\r\nHello\r\n";
    let signed = sign(
        raw,
        &SigningKey {
            domain: "example.com",
            selector: "flaretest",
            private_pem: &pair.private_pem,
        },
    )
    .unwrap();
    let text = String::from_utf8(signed).unwrap();
    assert!(text.starts_with("DKIM-Signature: "));
    assert!(text.ends_with("Hello\r\n"));
    let header = text
        .split("\r\nFrom:")
        .next()
        .unwrap()
        .replace("\r\n\t", "");
    assert!(header.contains("s=flaretest"));
    let signed_names = header
        .split("h=")
        .nth(1)
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let mut names: Vec<&str> = signed_names.split(':').collect();
    names.sort_unstable();
    assert_eq!(names, ["From", "Subject", "To"]);
}

type Keys = HashMap<Box<str>, TxtRecord>;

struct Published(Keys);

impl ResolverCache<Box<str>, TxtRecord> for Published {
    fn get<Q>(&self, name: &Q) -> Option<TxtRecord>
    where
        Box<str>: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        self.0.get(name).cloned()
    }

    fn remove<Q>(&self, _: &Q) -> Option<TxtRecord>
    where
        Box<str>: Borrow<Q>,
        Q: Hash + Eq + ?Sized,
    {
        None
    }

    fn insert(&self, _: Box<str>, _: TxtRecord, _: Instant) {}
}

impl DnsCache for Published {
    type Txt = Self;
    type Mx = NoCache;
    type Ipv4 = NoCache;
    type Ipv6 = NoCache;
    type Ptr = NoCache;

    fn txt(&self) -> Option<&Self::Txt> {
        Some(self)
    }

    fn mx(&self) -> Option<&Self::Mx> {
        None
    }

    fn ipv4(&self) -> Option<&Self::Ipv4> {
        None
    }

    fn ipv6(&self) -> Option<&Self::Ipv6> {
        None
    }

    fn ptr(&self) -> Option<&Self::Ptr> {
        None
    }
}

async fn passing(raw: &[u8], keys: &Published) -> Vec<bool> {
    let config = ResolverConfig::from_parts(None, vec![], vec![]);
    let authenticator = MessageAuthenticator::new(config, ResolverOpts::default()).unwrap();
    let message = AuthenticatedMessage::parse(raw).unwrap();
    let outputs = authenticator
        .verify_dkim(Parameters::new(&message).with_cache(keys))
        .await;
    outputs
        .iter()
        .map(|output| matches!(output.result(), DkimResult::Pass))
        .collect()
}

#[tokio::test]
async fn rsa_and_ed25519_signatures_verify_together() {
    let rsa = dkim_pair();
    let ed25519 = DkimKeyPair::generate_ed25519().unwrap();
    let ed25519_pem = format!(
        "-----BEGIN PRIVATE KEY-----\n{}\n-----END PRIVATE KEY-----\n",
        STANDARD.encode(ed25519.private_key())
    );
    let sender = Mailbox::parse("Zoë <zoe@example.com>").unwrap();
    let raw = build(&Message {
        message_id: "1@example.com",
        date: Default::default(),
        from: &sender,
        to: std::slice::from_ref(&sender),
        cc: &[],
        reply_to: &[],
        subject: "Déjà vu",
        html: Some("<p>One\ntwo</p>\n"),
        text: Some("One\n.\ntwo\rthree\n"),
        headers: &Default::default(),
        files: &[],
    })
    .unwrap();
    let lines = String::from_utf8(raw.clone()).unwrap().replace("\r\n", "");
    assert!(!lines.contains(['\r', '\n']), "{lines:?}");
    let key = |selector, private_pem| SigningKey {
        domain: "example.com",
        selector,
        private_pem,
    };
    let signed = sign_all(
        &raw,
        &[key("rsa", &rsa.private_pem), key("ed", &ed25519_pem)],
    )
    .unwrap();
    let published = [
        ("rsa", format!("v=DKIM1; p={}", rsa.public_key)),
        (
            "ed",
            format!("v=DKIM1; k=ed25519; p={}", ed25519.encoded_public_key()),
        ),
    ];
    let keys = Published(
        published
            .iter()
            .map(|(selector, text)| {
                let name = format!("{selector}._domainkey.example.com.");
                let record = DomainKey::parse(text.as_bytes()).unwrap();
                (name.into_boxed_str(), TxtRecord::from(record))
            })
            .collect(),
    );
    assert_eq!(passing(&signed, &keys).await, [true, true]);
    let tampered = String::from_utf8(signed).unwrap().replace("One", "Two");
    assert_eq!(passing(tampered.as_bytes(), &keys).await, [false, false]);
    assert!(sign(&raw, &key("bad", "not a key")).is_err());
}

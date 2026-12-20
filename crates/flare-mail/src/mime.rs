use crate::address::Mailbox;
use anyhow::{Context, Result};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use mail_builder::{
    MessageBuilder,
    headers::{address::Address, content_type::ContentType, raw::Raw, text::Text},
    mime::MimePart,
};
use std::collections::BTreeMap;

#[derive(Clone, Debug)]
pub struct File {
    pub filename: String,
    pub content_type: String,
    pub content_id: Option<String>,
    pub content: Bytes,
}

pub struct Message<'a> {
    pub message_id: &'a str,
    pub date: DateTime<Utc>,
    pub from: &'a Mailbox,
    pub to: &'a [Mailbox],
    pub cc: &'a [Mailbox],
    pub reply_to: &'a [Mailbox],
    pub subject: &'a str,
    pub html: Option<&'a str>,
    pub text: Option<&'a str>,
    pub headers: &'a BTreeMap<String, String>,
    pub files: &'a [File],
}

pub fn guess_content_type(filename: &str) -> String {
    mime_guess::from_path(filename)
        .first_or_octet_stream()
        .to_string()
}

fn addresses(mailboxes: &[Mailbox]) -> Address<'_> {
    Address::new_list(mailboxes.iter().map(address).collect())
}

fn address(mailbox: &Mailbox) -> Address<'_> {
    Address::new_address(mailbox.name.as_deref(), mailbox.address.as_str())
}

fn file_part(file: &File) -> MimePart<'_> {
    let disposition = if file.content_id.is_some() {
        "inline"
    } else {
        "attachment"
    };
    let part = MimePart::new(file.content_type.as_str(), file.content.as_ref()).header(
        "Content-Disposition",
        ContentType::new(disposition).attribute("filename", file.filename.as_str()),
    );
    match &file.content_id {
        Some(id) => part.cid(id.trim_matches(['<', '>'])),
        None => part,
    }
}

fn group<'a>(kind: &'static str, mut parts: Vec<MimePart<'a>>) -> MimePart<'a> {
    if parts.len() == 1 {
        parts.remove(0)
    } else {
        MimePart::new(kind, parts)
    }
}

fn body<'a>(message: &Message<'a>) -> MimePart<'a> {
    let (inline, attached): (Vec<&File>, Vec<&File>) = message
        .files
        .iter()
        .partition(|file| file.content_id.is_some() && message.html.is_some());
    let mut alternatives = Vec::new();
    if let Some(text) = message.text {
        alternatives.push(MimePart::new("text/plain", text));
    }
    if let Some(html) = message.html {
        let mut related = vec![MimePart::new("text/html", html)];
        related.extend(inline.into_iter().map(file_part));
        alternatives.push(group("multipart/related", related));
    }
    if alternatives.is_empty() {
        alternatives.push(MimePart::new("text/plain", ""));
    }
    let mut parts = vec![group("multipart/alternative", alternatives)];
    parts.extend(attached.into_iter().map(file_part));
    group("multipart/mixed", parts)
}

pub fn build(message: &Message<'_>) -> Result<Vec<u8>> {
    let mut builder = MessageBuilder::new()
        .message_id(message.message_id)
        .date(message.date.timestamp())
        .from(address(message.from))
        .to(addresses(message.to))
        .subject(message.subject);
    if !message.cc.is_empty() {
        builder = builder.cc(addresses(message.cc));
    }
    if !message.reply_to.is_empty() {
        builder = builder.reply_to(addresses(message.reply_to));
    }
    for (name, value) in message.headers {
        builder = if value.is_ascii() {
            builder.header(name.as_str(), Raw::new(value.as_str()))
        } else {
            builder.header(name.as_str(), Text::new(value.as_str()))
        };
    }
    builder = builder.body(body(message));
    builder
        .write_to_vec()
        .map(without_lone_returns)
        .context("could not build the message")
}

fn without_lone_returns(raw: Vec<u8>) -> Vec<u8> {
    let lone = |index: usize| raw[index] == b'\r' && raw.get(index + 1) != Some(&b'\n');
    if !(0..raw.len()).any(lone) {
        return raw;
    }
    let mut fixed = Vec::with_capacity(raw.len() + 16);
    for (index, byte) in raw.iter().enumerate() {
        fixed.push(*byte);
        if lone(index) {
            fixed.push(b'\n');
        }
    }
    fixed
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_parser::MessageParser;

    #[test]
    fn builds_a_message_that_parses_back() {
        let from = Mailbox::parse("Zoë, Inc. <team@example.com>").unwrap();
        let to = [Mailbox::parse("user@example.org").unwrap()];
        let headers = BTreeMap::from([
            ("X-Plain".to_owned(), "<https://example.com/u>".to_owned()),
            ("X-Unicode".to_owned(), "déjà vu".to_owned()),
        ]);
        let files = [
            File {
                filename: "invoice.pdf".into(),
                content_type: guess_content_type("invoice.pdf"),
                content_id: None,
                content: Bytes::from_static(b"%PDF-1"),
            },
            File {
                filename: "logo.png".into(),
                content_type: "image/png".into(),
                content_id: Some("<logo>".into()),
                content: Bytes::from_static(b"png"),
            },
        ];
        let raw = build(&Message {
            message_id: "abc@example.com",
            date: DateTime::from_timestamp(1_800_000_000, 0).unwrap(),
            from: &from,
            to: &to,
            cc: &[],
            reply_to: &[],
            subject: "Héllo",
            html: Some("<p>Hi</p>"),
            text: Some("Hi"),
            headers: &headers,
            files: &files,
        })
        .unwrap();
        let parsed = MessageParser::default().parse(&raw).unwrap();
        assert_eq!(parsed.subject(), Some("Héllo"));
        assert_eq!(parsed.message_id(), Some("abc@example.com"));
        assert_eq!(parsed.body_html(0).unwrap(), "<p>Hi</p>");
        assert_eq!(parsed.body_text(0).unwrap().trim(), "Hi");
        let text = String::from_utf8_lossy(&raw);
        assert!(text.contains("multipart/related"));
        assert!(text.contains("Content-ID: <logo>"));
        assert!(text.contains("inline; filename=\"logo.png\""));
        let pdf = parsed
            .attachments()
            .find(|part| part.attachment_name() == Some("invoice.pdf"))
            .unwrap();
        assert_eq!(pdf.content_type().unwrap().subtype(), Some("pdf"));
        assert!(text.contains("X-Plain: <https://example.com/u>"));
        assert!(!text.contains("Zoë"));
    }
}

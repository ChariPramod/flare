use crate::limits::Limits;
use bytes::Bytes;
use flare_mail::address::Mailbox;
use mail_parser::{HeaderForm, Message, MessageParser, MessagePart, PartKind};
use serde_json::{Value, json};
use std::{borrow::Cow, collections::HashSet};

const MAX_PARTS: usize = 1000;
const MAX_LINE: usize = 998;
const MAX_FILENAME: usize = 255;
const MAX_ADDRESSES: usize = 500;
const MAX_REFERENCES: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Unreadable(pub &'static str);

#[derive(Clone, Debug)]
pub struct Attached {
    pub filename: String,
    pub content_type: String,
    pub content_id: Option<String>,
    pub disposition: Option<&'static str>,
    pub content: Bytes,
}

#[derive(Clone, Debug)]
pub struct Incoming {
    pub subject: String,
    pub sender_address: Option<String>,
    pub sender_name: Option<String>,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub reply_to: Vec<String>,
    pub received_for: Vec<String>,
    pub message_id: Option<String>,
    pub references: Vec<String>,
    pub html: Option<String>,
    pub text: Option<String>,
    pub headers: Value,
    pub attachments: Vec<Attached>,
    pub forwarded: bool,
    pub automatic: bool,
    pub bulk: bool,
}

pub fn parse(raw: &[u8], limits: &Limits) -> Result<Incoming, Unreadable> {
    if header_size(raw) > limits.header_bytes {
        return Err(Unreadable("The message headers are larger than the limit"));
    }
    let parser = MessageParser::new()
        .max_parts(MAX_PARTS)
        .max_header_size(limits.header_bytes);
    let message = parser
        .parse(raw)
        .or_else(|| parser.parse_owned([b"\r\n", raw].concat()))
        .ok_or(Unreadable("The message could not be read"))?;
    let attachments = attachments(&message, limits)?;
    let header = |name: &str| {
        message
            .headers()
            .get(name)
            .map(|header| clean(&String::from_utf8_lossy(header.raw_value())).to_lowercase())
    };
    let sender = message.from().and_then(|list| list.first());
    Ok(Incoming {
        subject: truncate(
            &clean(message.subject().unwrap_or_default()).replace(['\r', '\n'], " "),
            MAX_LINE,
        ),
        sender_address: sender
            .and_then(|mailbox| mailbox.address())
            .and_then(address),
        sender_name: sender
            .and_then(|mailbox| mailbox.name())
            .map(|name| truncate(&clean(name).replace(['\r', '\n'], " "), MAX_LINE))
            .filter(|name| !name.trim().is_empty()),
        to: unique(message.all_to().flat_map(|list| list.mailboxes())),
        cc: unique(message.all_cc().flat_map(|list| list.mailboxes())),
        reply_to: unique(
            message
                .reply_to()
                .into_iter()
                .flat_map(|list| list.mailboxes()),
        ),
        received_for: received_for(&message),
        message_id: message.message_id().and_then(identifier),
        references: references(&message),
        html: body(message.html_body(), PartKind::Html),
        text: body(message.text_body(), PartKind::Text),
        headers: header_lines(&message),
        attachments,
        forwarded: header("x-flare-forwarded").is_some(),
        automatic: header("auto-submitted").is_some_and(|value| value.trim() != "no"),
        bulk: header("list-id").is_some()
            || header("precedence")
                .is_some_and(|value| matches!(value.trim(), "bulk" | "junk" | "list")),
    })
}

pub fn header_size(raw: &[u8]) -> usize {
    let blank = |separator: &[u8]| {
        raw.windows(separator.len())
            .position(|window| window == separator)
    };
    match (blank(b"\r\n\r\n"), blank(b"\n\n")) {
        (Some(left), Some(right)) => left.min(right),
        (Some(size), None) | (None, Some(size)) => size,
        (None, None) => raw.len(),
    }
}

fn clean(value: &str) -> String {
    value.replace('\0', "")
}

pub fn truncate(value: &str, bytes: usize) -> String {
    value[..value.floor_char_boundary(bytes)].to_owned()
}

fn address(value: &str) -> Option<String> {
    Mailbox::parse(value).ok().map(|mailbox| mailbox.address)
}

fn unique<'m>(mailboxes: impl Iterator<Item = mail_parser::Mailbox<'m>>) -> Vec<String> {
    let mut seen = HashSet::new();
    mailboxes
        .filter_map(|mailbox| mailbox.address().and_then(address))
        .filter(|address| seen.insert(address.clone()))
        .take(MAX_ADDRESSES)
        .collect()
}

fn received_for(message: &Message<'_>) -> Vec<String> {
    let mut seen = HashSet::new();
    message
        .all_received()
        .filter_map(|received| received.for_().and_then(address))
        .filter(|address| seen.insert(address.clone()))
        .collect()
}

fn identifier(value: &str) -> Option<String> {
    let value = clean(value);
    let value = value.trim().trim_matches(['<', '>']);
    (!value.is_empty() && value.len() <= MAX_LINE && !value.contains(char::is_whitespace))
        .then(|| format!("<{value}>"))
}

fn references(message: &Message<'_>) -> Vec<String> {
    let lists = [message.references(), message.in_reply_to()];
    let mut seen = HashSet::new();
    let mut newest_first: Vec<String> = lists
        .into_iter()
        .flatten()
        .flat_map(|list| list.iter())
        .filter_map(identifier)
        .collect();
    newest_first.reverse();
    newest_first.retain(|id| seen.insert(id.clone()));
    newest_first.truncate(MAX_REFERENCES);
    newest_first.reverse();
    newest_first
}

fn body<'m>(
    parts: impl Iterator<Item = MessagePart<'m>>,
    kind: PartKind<'static>,
) -> Option<String> {
    let texts: Vec<Cow<'m, str>> = parts
        .filter(|part| std::mem::discriminant(&part.kind()) == std::mem::discriminant(&kind))
        .filter_map(|part| part.text())
        .collect();
    (!texts.is_empty()).then(|| clean(&texts.join("\n")))
}

fn header_lines(message: &Message<'_>) -> Value {
    message
        .headers()
        .iter()
        .filter(|header| !header.raw_name().eq_ignore_ascii_case("bcc"))
        .map(|header| {
            let name = clean(header.raw_name());
            let value = clean(&String::from_utf8_lossy(header.raw_value()));
            json!({"key": name.to_lowercase(), "line": format!("{name}: {value}")})
        })
        .collect()
}

pub fn decoded_headers(lines: &Value) -> serde_json::Map<String, Value> {
    let mut headers = serde_json::Map::new();
    for line in lines.as_array().into_iter().flatten() {
        let (Some(key), Some(line)) = (line["key"].as_str(), line["line"].as_str()) else {
            continue;
        };
        let value = line.split_once(':').map_or("", |(_, value)| value);
        let parsed = HeaderForm::Text.parse(value.as_bytes());
        let value = parsed.value().as_text().unwrap_or_default().to_owned();
        match headers.get_mut(key) {
            Some(Value::String(existing)) => {
                existing.push('\n');
                existing.push_str(&value);
            }
            _ => {
                headers.insert(key.to_owned(), Value::String(value));
            }
        }
    }
    headers
}

fn attachments(message: &Message<'_>, limits: &Limits) -> Result<Vec<Attached>, Unreadable> {
    let root = message.root().root_part().message().id();
    let parts: Vec<MessagePart<'_>> = message
        .parts()
        .filter(|part| part.message().id() == root && !part.is_multipart())
        .filter(|part| !(part.is_text() && (part.in_text_body() || part.in_html_body())))
        .collect();
    let total: usize = parts.iter().map(MessagePart::decoded_len).sum();
    if parts.len() > limits.attachments || total > limits.attachment_bytes {
        return Err(Unreadable(
            "The attachments are larger or more numerous than the limit",
        ));
    }
    Ok(parts
        .iter()
        .enumerate()
        .map(|(index, part)| attached(part, index + 1))
        .collect())
}

fn attached(part: &MessagePart<'_>, number: usize) -> Attached {
    let content_type = part.content_type().map_or_else(
        || "application/octet-stream".to_owned(),
        |kind| {
            let subtype = kind.subtype().unwrap_or("octet-stream");
            clean(&format!("{}/{subtype}", kind.ctype())).to_lowercase()
        },
    );
    let filename = part
        .attachment_name()
        .map(|name| name.replace(['\r', '\n', '\0', '/', '\\'], "_"))
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| {
            let extension = if part.is_message() { ".eml" } else { "" };
            format!("attachment-{number}{extension}")
        });
    let disposition = part.content_disposition().and_then(|disposition| {
        ["inline", "attachment"]
            .into_iter()
            .find(|name| disposition.ctype().eq_ignore_ascii_case(name))
    });
    Attached {
        filename: truncate(&filename, MAX_FILENAME),
        content_type: truncate(&content_type, MAX_FILENAME),
        content_id: part
            .content_id()
            .map(|id| clean(id).trim_matches(['<', '>']).to_owned())
            .filter(|id| !id.is_empty() && id.len() <= MAX_FILENAME),
        disposition,
        content: Bytes::from(part.decoded().into_owned()),
    }
}

pub fn display(name: Option<&str>, address: &str) -> String {
    match name {
        Some(name) if name.contains(['<', '>', '@', '"', '\\']) => {
            let escaped = name.replace('\\', "\\\\").replace('"', "\\\"");
            format!("\"{escaped}\" <{address}>")
        }
        Some(name) => format!("{name} <{address}>"),
        None => address.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: Limits = Limits {
        message_bytes: 1_000_000,
        attachment_bytes: 100_000,
        attachments: 10,
        header_bytes: 4096,
        daily_messages: 1,
        daily_bytes: 1,
    };

    const MIXED: &str = concat!(
        "Received: from mx.example.net by mx.flare.test for <alias@example.com>; Mon, 4 May 2026 10:00:00 +0000\r\n",
        "From: =?UTF-8?B?QWRhIEzDs3ZlbGFjZQ==?= <Ada@Example.org>\r\n",
        "To: Support <support@example.com>, undisclosed, support@example.com\r\n",
        "Cc: team@example.net\r\n",
        "Reply-To: replies@example.org\r\n",
        "Bcc: hidden@example.org\r\n",
        "Subject: =?ISO-8859-1?Q?R=E9sum=E9?=\r\n\tattached\r\n",
        "Message-ID: <m1@example.org>\r\n",
        "References: <a@example.org> <b@example.org>\r\n",
        "In-Reply-To: <b@example.org>\r\n",
        "MIME-Version: 1.0\r\n",
        "Content-Type: multipart/mixed; boundary=\"mix\"\r\n\r\n",
        "--mix\r\nContent-Type: multipart/alternative; boundary=\"alt\"\r\n\r\n",
        "--alt\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=E9\r\n",
        "--alt\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>caf\u{e9} <img src=\"cid:logo\"></p>\r\n--alt--\r\n",
        "--mix\r\nContent-Type: image/png\r\nContent-ID: <logo>\r\nContent-Disposition: inline; filename=\"../logo.png\"\r\nContent-Transfer-Encoding: base64\r\n\r\ncG5n\r\n",
        "--mix\r\nContent-Type: message/rfc822\r\n\r\nFrom: old@example.org\r\nSubject: Older\r\n\r\nInner\r\n",
        "--mix--\r\n",
    );

    #[test]
    fn reads_a_multipart_message() {
        let parsed = parse(MIXED.as_bytes(), &LIMITS).unwrap();
        assert_eq!(parsed.subject, "Résumé attached");
        assert_eq!(parsed.sender_address.as_deref(), Some("ada@example.org"));
        assert_eq!(parsed.sender_name.as_deref(), Some("Ada Lóvelace"));
        assert_eq!(parsed.to, ["support@example.com"]);
        assert_eq!(parsed.cc, ["team@example.net"]);
        assert_eq!(parsed.reply_to, ["replies@example.org"]);
        assert_eq!(parsed.received_for, ["alias@example.com"]);
        assert_eq!(parsed.message_id.as_deref(), Some("<m1@example.org>"));
        assert_eq!(parsed.references, ["<a@example.org>", "<b@example.org>"]);
        assert_eq!(parsed.text.as_deref().map(str::trim), Some("café"));
        assert!(parsed.html.unwrap().contains("cid:logo"));
        let files: Vec<_> = parsed
            .attachments
            .iter()
            .map(|file| (file.filename.as_str(), file.content_type.as_str()))
            .collect();
        assert_eq!(
            files,
            [
                (".._logo.png", "image/png"),
                ("attachment-2.eml", "message/rfc822")
            ]
        );
        assert_eq!(parsed.attachments[0].content_id.as_deref(), Some("logo"));
        assert_eq!(parsed.attachments[0].disposition, Some("inline"));
        assert_eq!(parsed.attachments[0].content.as_ref(), b"png");
        assert!(parsed.attachments[1].content.starts_with(b"From: old@"));
        let headers = decoded_headers(&parsed.headers);
        assert_eq!(headers["subject"], "Résumé attached");
        assert!(!headers.contains_key("bcc"));
    }

    #[test]
    fn tolerates_damaged_messages() {
        let bare = parse(b"just some words", &LIMITS).unwrap();
        assert_eq!(bare.sender_address, None);
        assert_eq!(bare.message_id, None);
        assert!(bare.text.unwrap().contains("just some words"));
        let charset = parse(
            b"From: not an address\r\nSubject: =?x-unknown?Q?=FF=FE?=\r\nContent-Type: text/plain; charset=klingon\r\n\r\n\xff\xfe ok\0",
            &LIMITS,
        )
        .unwrap();
        assert_eq!(charset.sender_address, None);
        assert!(charset.text.unwrap().ends_with(" ok"));
        let unclosed = parse(
            b"Content-Type: multipart/mixed; boundary=x\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nhello",
            &LIMITS,
        )
        .unwrap();
        assert_eq!(unclosed.text.as_deref(), Some("hello"));
    }

    #[test]
    fn enforces_limits() {
        let huge = format!("X-Long: {}\r\n\r\nhi", "a".repeat(5000));
        assert!(parse(huge.as_bytes(), &LIMITS).is_err());
        let heavy = format!(
            "Content-Type: application/pdf\r\n\r\n{}",
            "a".repeat(100_001)
        );
        assert!(parse(heavy.as_bytes(), &LIMITS).is_err());
    }

    #[test]
    fn display_names_survive_parsing() {
        for name in ["Ada", "Acme, Inc.", "a \"b\" <c@d.example>"] {
            let shown = display(Some(name), "a@example.com");
            let parsed = Mailbox::parse(&shown).unwrap();
            assert_eq!(parsed.name.as_deref(), Some(name));
        }
    }
}

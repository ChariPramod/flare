use async_trait::async_trait;
use axum::http::{HeaderMap, StatusCode};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use flare_core::{
    ApiError, App, Result,
    auth::{Authenticated, authenticate_token},
    cause::{self, caused_by},
};
use flare_delivery::Submission;
use flare_mail::{
    address::Mailbox,
    smtp_server::{Handler, Reply, Session},
};
use mail_parser::{AddressList, Header, HeaderForm, Message, MessageParser, PartKind, PartRole};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, net::IpAddr};

const IDEMPOTENCY_HEADER: &str = "resend-idempotency-key";
const USERNAMES: &[&str] = &["resend", "flare"];
const REPLACED_HEADERS: &[&str] = &[
    "from",
    "to",
    "cc",
    "bcc",
    "reply-to",
    "sender",
    "subject",
    "date",
    "message-id",
    "mime-version",
    "return-path",
    "received",
    "dkim-signature",
    IDEMPOTENCY_HEADER,
];
const REPLACED_PREFIXES: &[&str] = &["content-", "x-flare-", "resent-", "arc-"];

pub struct SubmissionHandler {
    app: App,
}

#[derive(Clone)]
pub struct Account {
    key: String,
}

impl SubmissionHandler {
    pub fn new(app: App) -> Self {
        Self { app }
    }

    async fn authorize(&self, key: &str, address: IpAddr) -> Result<Authenticated> {
        if !key.starts_with("fl_") {
            return Err(refused("The password must be a Flare API key."));
        }
        authenticate_token(
            &self.app,
            key,
            &HeaderMap::new(),
            Some(address.to_canonical()),
        )
        .await
    }

    async fn accept(
        &self,
        key: &str,
        peer: IpAddr,
        from: &str,
        to: &[String],
        raw: &[u8],
    ) -> Result<String> {
        let Authenticated {
            principal,
            rate_limit,
            rate_burst,
            ..
        } = self.authorize(key, peer).await?;
        let decision = self
            .app
            .limiter
            .take(principal.actor_id(), rate_limit, rate_burst);
        if !decision.allowed {
            return Err(ApiError::too_many(
                "rate_limit_exceeded",
                format!("Too many requests. You can make {rate_limit} requests per second."),
                decision.reset_seconds,
            ));
        }
        let Converted {
            requests,
            idempotency_key,
        } = convert(from, to, raw, self.app.config.body_limit_bytes)?;
        let submission = Submission {
            batch: requests.len() > 1,
            defaults: true,
            idempotency_key,
            ..Submission::default()
        };
        let outcome = caused_by(
            cause::of(&principal),
            flare_delivery::submit(&self.app, &principal, requests, submission),
        )
        .await?;
        let ids: Vec<String> = outcome
            .data
            .iter()
            .map(|accepted| accepted.id.to_string())
            .collect();
        Ok(ids.join(" "))
    }
}

#[async_trait]
impl Handler for SubmissionHandler {
    type Account = Account;

    async fn sign_in(
        &self,
        user: &str,
        password: &str,
        peer: IpAddr,
    ) -> Result<Option<Account>, Reply> {
        if !USERNAMES.contains(&user) {
            return Ok(None);
        }
        match self.authorize(password, peer).await {
            Ok(_) => Ok(Some(Account {
                key: password.to_owned(),
            })),
            Err(error) if error.status.is_server_error() => {
                let mut answer = reply(error);
                (answer.code, answer.enhanced_code) = (454, "4.7.0");
                Err(answer)
            }
            Err(error) => {
                tracing::debug!(%error, "SMTP sign-in refused");
                Ok(None)
            }
        }
    }

    async fn recipient(&self, _: &Session<Account>, _: &str, to: &str) -> Result<(), Reply> {
        Mailbox::parse(to).map(|_| ()).map_err(|error| Reply {
            code: 553,
            enhanced_code: "5.1.3",
            text: error.to_string(),
        })
    }

    async fn message(
        &self,
        session: &Session<Account>,
        from: &str,
        to: &[String],
        raw: Bytes,
    ) -> Result<String, Reply> {
        let accepted = match &session.account {
            Some(account) => {
                self.accept(&account.key, session.peer.ip(), from, to, &raw)
                    .await
            }
            None => Err(refused("Authenticate before sending.")),
        };
        accepted.map_err(reply)
    }
}

fn refused(message: &str) -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, "validation_error", message)
}

fn reply(error: ApiError) -> Reply {
    let (code, enhanced_code) = match error.status {
        StatusCode::TOO_MANY_REQUESTS => (452, "4.7.0"),
        StatusCode::UNAUTHORIZED => (535, "5.7.8"),
        StatusCode::PAYLOAD_TOO_LARGE => (552, "5.3.4"),
        _ if error.name == "required_tls_unavailable" => (451, "4.7.0"),
        status if status.is_server_error() => (451, "4.3.0"),
        _ => (550, "5.7.1"),
    };
    if let Some(source) = &error.source {
        tracing::error!(error = %format!("{source:#}"), "SMTP submission failed");
    }
    Reply {
        code,
        enhanced_code,
        text: error.message,
    }
}

struct Converted {
    requests: Vec<Value>,
    idempotency_key: Option<String>,
}

fn convert(
    envelope_from: &str,
    envelope_to: &[String],
    raw: &[u8],
    max_copied_bytes: usize,
) -> Result<Converted> {
    let message = MessageParser::default()
        .parse(raw)
        .ok_or_else(|| ApiError::validation("The message could not be read."))?;
    let from = sender(&message, envelope_from)?;
    let mut hidden = envelope_to
        .iter()
        .map(|address| parse("RCPT TO", address).map(|mailbox| mailbox.address))
        .collect::<Result<Vec<_>>>()?;
    let mut seen = HashSet::new();
    hidden.retain(|address| seen.insert(address.clone()));
    let to = visible(message.headers().all_to(), &mut hidden);
    let cc = visible(message.headers().all_cc(), &mut hidden);
    let (to, cc) = if to.is_empty() {
        (cc, Vec::new())
    } else {
        (to, cc)
    };
    if to.is_empty() && hidden.len() > 1 && raw.len() * hidden.len() > max_copied_bytes {
        return Err(ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "validation_error",
            format!(
                "The message is too large to send {} separate copies to hidden recipients. Put one address in To, or link to the files.",
                hidden.len()
            ),
        ));
    }

    let mut request = content(&message);
    request.insert("from".into(), from.into());
    request.insert("cc".into(), cc.into());
    let request = |to: Vec<String>, bcc: Vec<String>| {
        let mut request = request.clone();
        request.insert("to".into(), to.into());
        request.insert("bcc".into(), bcc.into());
        Value::Object(request)
    };
    let requests = if to.is_empty() {
        hidden
            .into_iter()
            .map(|address| request(vec![address], Vec::new()))
            .collect()
    } else {
        vec![request(to, hidden)]
    };
    Ok(Converted {
        requests,
        idempotency_key: header_text(&message, IDEMPOTENCY_HEADER),
    })
}

fn parse(field: &str, address: &str) -> Result<Mailbox> {
    Mailbox::parse(address)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` address. {error}")))
}

fn sender(message: &Message<'_>, envelope_from: &str) -> Result<String> {
    let senders: Vec<String> = message
        .headers()
        .all_from()
        .flat_map(|list| formatted(list).collect::<Vec<_>>())
        .collect();
    let [from] = senders.as_slice() else {
        return Err(ApiError::validation(
            "The message needs exactly one From address.",
        ));
    };
    if parse("From", from)?.address != parse("MAIL FROM", envelope_from)?.address {
        return Err(ApiError::validation(
            "The envelope sender must match the From header.",
        ));
    }
    Ok(from.clone())
}

fn formatted(list: AddressList<'_>) -> impl Iterator<Item = String> {
    list.mailboxes().filter_map(|mailbox| {
        let address = mailbox.address()?;
        Some(match mailbox.name().filter(|name| !name.is_empty()) {
            Some(name) => {
                let name = name.replace('\\', "\\\\").replace('"', "\\\"");
                format!("\"{name}\" <{address}>")
            }
            None => address.to_owned(),
        })
    })
}

fn visible<'m>(
    lists: impl Iterator<Item = AddressList<'m>>,
    hidden: &mut Vec<String>,
) -> Vec<String> {
    lists
        .flat_map(|list| formatted(list).collect::<Vec<_>>())
        .filter(|mailbox| {
            let Ok(Mailbox { address, .. }) = Mailbox::parse(mailbox) else {
                return false;
            };
            let before = hidden.len();
            hidden.retain(|other| *other != address);
            hidden.len() < before
        })
        .collect()
}

fn text_value(header: Header<'_>) -> Option<String> {
    let parsed = header.parse_as(HeaderForm::Text);
    parsed.value().as_text().map(str::to_owned)
}

fn header_text(message: &Message<'_>, name: &str) -> Option<String> {
    message.headers().get(name).and_then(text_value)
}

fn custom_headers(message: &Message<'_>) -> Map<String, Value> {
    message
        .headers()
        .iter()
        .filter(|header| {
            let name = header.raw_name().to_ascii_lowercase();
            !REPLACED_HEADERS.contains(&name.as_str())
                && !REPLACED_PREFIXES
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
        })
        .filter_map(|header| {
            let name = header.raw_name().to_owned();
            Some((name, Value::String(text_value(header)?)))
        })
        .collect()
}

fn content(message: &Message<'_>) -> Map<String, Value> {
    let has_html = message
        .html_body()
        .any(|part| matches!(part.kind(), PartKind::Html));
    let has_text = message
        .text_body()
        .any(|part| matches!(part.kind(), PartKind::Text));
    let html = has_html.then(|| message.html_bodies().collect::<String>());
    let text = (has_text || !has_html).then(|| message.text_bodies().collect::<String>());
    let reply_to: Vec<String> = message
        .headers()
        .reply_to()
        .into_iter()
        .flat_map(formatted)
        .collect();
    let attachments: Vec<Value> = message
        .root()
        .parts()
        .filter(|part| matches!(part.role(), PartRole::Attachment | PartRole::MediaBody))
        .map(|part| {
            let kind = part
                .content_type()
                .map(|kind| format!("{}/{}", kind.ctype(), kind.subtype().unwrap_or("plain")));
            let forwarded = matches!(part.kind(), PartKind::Message(_));
            let fallback = if forwarded {
                "message.eml"
            } else {
                "attachment"
            };
            json!({
                "filename": part.attachment_name().unwrap_or(fallback),
                "content": STANDARD.encode(part.decoded()),
                "content_type": kind,
                "content_id": part.content_id(),
            })
        })
        .collect();
    let body = json!({
        "reply_to": reply_to,
        "subject": message.subject().unwrap_or_default(),
        "text": text,
        "html": html,
        "headers": custom_headers(message),
        "attachments": attachments,
    });
    match body {
        Value::Object(fields) => fields,
        _ => Map::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn converted(to: &[&str], raw: &str) -> Result<Converted> {
        let to: Vec<String> = to.iter().map(|address| (*address).to_owned()).collect();
        let raw = raw.replace('\n', "\r\n");
        convert("team@example.com", &to, raw.as_bytes(), 1000)
    }

    #[test]
    fn recipients_missing_from_the_headers_become_bcc() {
        let message = "From: \"Acme, Inc.\" <Team@example.com>\nTo: Ann <a@example.org>, absent@example.org\nCc: c@example.org\nBcc: hidden@example.org\nSubject: =?utf-8?q?H=C3=A9llo?=\nX-Entity-Ref-ID: 42\nResend-Idempotency-Key: order/1\nReceived: by x\n\nHello\n";
        let result = converted(
            &[
                "a@example.org",
                "C@example.org",
                "hidden@example.org",
                "a@example.org",
            ],
            message,
        )
        .unwrap();
        assert_eq!(result.idempotency_key.as_deref(), Some("order/1"));
        let [request] = result.requests.as_slice() else {
            panic!("one request expected");
        };
        assert_eq!(request["from"], "\"Acme, Inc.\" <Team@example.com>");
        assert_eq!(request["to"], json!(["\"Ann\" <a@example.org>"]));
        assert_eq!(request["cc"], json!(["c@example.org"]));
        assert_eq!(request["bcc"], json!(["hidden@example.org"]));
        assert_eq!(request["subject"], "Héllo");
        assert_eq!(request["headers"], json!({"X-Entity-Ref-ID": "42"}));
        assert_eq!(request["text"], "Hello\r\n");
        assert_eq!(request["html"], Value::Null);
        flare_delivery::EmailRequest::parse(request.clone()).unwrap();
    }

    #[test]
    fn hidden_recipients_without_a_visible_one_are_sent_separately() {
        let message = "From: team@example.com\nTo: undisclosed-recipients:;\nSubject: Hi\n\nHello";
        let result = converted(&["a@example.org", "b@example.org"], message).unwrap();
        let to: Vec<&Value> = result
            .requests
            .iter()
            .map(|request| &request["to"])
            .collect();
        assert_eq!(to, [&json!(["a@example.org"]), &json!(["b@example.org"])]);
        for request in result.requests {
            assert_eq!(request["bcc"], json!([]));
        }
    }

    #[test]
    fn a_message_with_only_cc_is_one_email() {
        let message = "From: team@example.com\nCc: Ann <a@example.org>\nSubject: Hi\n\nHello";
        for (to, bcc) in [
            (&["a@example.org"][..], json!([])),
            (
                &["b@example.org", "a@example.org", "c@example.org"],
                json!(["b@example.org", "c@example.org"]),
            ),
        ] {
            let result = converted(to, message).unwrap();
            let [request] = result.requests.as_slice() else {
                panic!("one request expected");
            };
            assert_eq!(request["to"], json!(["\"Ann\" <a@example.org>"]));
            assert_eq!(request["cc"], json!([]));
            assert_eq!(request["bcc"], bcc);
            flare_delivery::EmailRequest::parse(request.clone()).unwrap();
        }
    }

    #[test]
    fn large_messages_are_not_copied_for_every_hidden_recipient() {
        let body = "x".repeat(600);
        let hidden = format!("From: team@example.com\nSubject: Hi\n\n{body}");
        let refused = converted(&["a@example.org", "b@example.org"], &hidden).err();
        let refused = reply(refused.unwrap());
        assert_eq!((refused.code, refused.enhanced_code), (552, "5.3.4"));
        assert!(converted(&["a@example.org"], &hidden).is_ok());
        let visible = format!("To: a@example.org\n{hidden}");
        let one = converted(&["a@example.org", "b@example.org"], &visible).unwrap();
        assert_eq!(one.requests.len(), 1);
    }

    #[test]
    fn forged_or_ambiguous_senders_are_refused() {
        for message in [
            "From: other@example.com\nSubject: x\n\nHi",
            "From: team@example.com, other@example.com\nSubject: x\n\nHi",
            "From: team@example.com\nFrom: other@example.com\nSubject: x\n\nHi",
            "Subject: x\n\nHi",
        ] {
            assert!(converted(&["a@example.org"], message).is_err(), "{message}");
        }
    }

    #[test]
    fn every_part_of_a_message_is_kept() {
        let message = "From: team@example.com\nTo: a@example.org\nSubject: x\nContent-Type: multipart/mixed; boundary=m\n\n--m\nContent-Type: multipart/related; boundary=r\n\n--r\nContent-Type: text/html\n\n<img src=\"cid:logo\">\n--r\nContent-Type: image/png\nContent-ID: <logo>\nContent-Disposition: inline; filename=logo.png\nContent-Transfer-Encoding: base64\n\naGk=\n--r--\n--m\nContent-Type: application/pdf\nContent-Disposition: attachment; filename=\"a b.pdf\"\nContent-Transfer-Encoding: base64\n\naGk=\n--m\nContent-Type: message/rfc822\n\nSubject: inner\n\nInner\n--m--\n";
        let result = converted(&["a@example.org"], message).unwrap();
        let request = &result.requests[0];
        assert_eq!(request["text"], Value::Null);
        assert_eq!(request["html"], "<img src=\"cid:logo\">");
        let files = request["attachments"].as_array().unwrap();
        assert_eq!(files.len(), 3);
        assert_eq!(files[0]["content_id"], "logo");
        assert_eq!(files[1]["filename"], "a b.pdf");
        assert_eq!(files[1]["content"], "aGk=");
        assert_eq!(files[2]["filename"], "message.eml");
        assert_eq!(files[2]["content_type"], "message/rfc822");
        flare_delivery::EmailRequest::parse(request.clone()).unwrap();
    }
}

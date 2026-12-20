use super::{Classification, classify};
use mail_parser::{Message, MessageParser, MessagePart};
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

const MAX_RECIPIENTS: usize = 200;
const MAX_DIAGNOSTIC: usize = 2_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Delivery,
    Complaint,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Failed,
    Delayed,
    Delivered,
    Relayed,
    Expanded,
    Complained,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Recipient {
    pub address: String,
    pub action: Action,
    pub status: Option<String>,
    pub diagnostic: Option<String>,
}

impl Recipient {
    pub fn classify(&self) -> Classification {
        let diagnostic = self.diagnostic.as_deref().unwrap_or_default();
        let code = REPLY_CODE
            .captures(diagnostic)
            .and_then(|found| found[1].parse().ok());
        classify(code, self.status.as_deref(), diagnostic)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Report {
    pub kind: Kind,
    pub original_message_id: Option<String>,
    pub recipients: Vec<Recipient>,
}

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("valid pattern")
}

static REPLY_CODE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?:^|[^\d.])([245]\d\d)(?:[ \-]|$)"));
static STATUS_CODE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?:^|[^\d.])([245]\.\d{1,3}\.\d{1,3})(?:[^\d.]|\.\s|\.?$)"));
static MESSAGE_ID: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?im)^[>\s]*message-id:\s*<([^<>\s]+)>"));
static ORIGINAL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?im)^\W{2,}.*(copy of (the|your) message|original message|returned message|message headers|message follows).*$",
    )
});
static ADDRESS_LINE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?im)^[ \t>*]*<?([^\s<>@:;,"()]+@[a-z0-9.\-]+\.[a-z0-9\-]+)>?:?"#));
static ANY_ADDRESS: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?i)([^\s<>@:;,"'()\[\]]+@[a-z0-9.\-]+\.[a-z0-9\-]+)"#));
static BOUNCE_SUBJECT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)undeliver|deliver\w* (status|fail|problem|error|delay|has)|fail\w* (notice|delivery)|returned mail|mail (delivery|system) (fail|error|system)|could ?n.t be delivered|delivery incomplete|not delivered|message delayed|non remis|unzustellbar|no entregado",
    )
});
static DELAY: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)\bdelay(ed)?\b|will (be retried|retry|continue|keep trying)|not yet been delivered|still being retried|temporary (problem|failure)|no action is required",
    )
});

type Fields = Vec<(String, String)>;

fn blocks(text: &str) -> Vec<Fields> {
    let mut blocks = vec![Fields::new()];
    for line in text.lines() {
        let Some(block) = blocks.last_mut() else {
            break;
        };
        if line.trim().is_empty() {
            if !block.is_empty() {
                blocks.push(Fields::new());
            }
        } else if line.starts_with([' ', '\t']) {
            if let Some((_, value)) = block.last_mut() {
                value.push(' ');
                value.push_str(line.trim());
            }
        } else if let Some((name, value)) = line.split_once(':') {
            block.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
        }
    }
    blocks
}

fn field<'a>(fields: &'a Fields, name: &str) -> Option<&'a str> {
    fields
        .iter()
        .find(|(found, value)| found == name && !value.is_empty())
        .map(|(_, value)| value.as_str())
}

fn typed_address(value: &str) -> Option<String> {
    let value = value.split_once(';').map_or(value, |(_, rest)| rest);
    bare_address(value)
}

fn bare_address(value: &str) -> Option<String> {
    let value = value.trim().trim_matches(['<', '>']).trim();
    let odd = |character: char| character.is_whitespace() || character.is_control();
    (value.contains('@') && !value.contains(odd)).then(|| value.to_ascii_lowercase())
}

fn clean(text: &str) -> Option<String> {
    let words = text
        .split(|character: char| character.is_whitespace() || character.is_control())
        .filter(|word| !word.is_empty());
    let text = words.collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then(|| text.chars().take(MAX_DIAGNOSTIC).collect())
}

fn status_in(text: &str) -> Option<String> {
    STATUS_CODE
        .captures(text)
        .map(|found| found[1].to_owned())
}

pub fn parse(raw: &[u8]) -> Option<Report> {
    let message = MessageParser::default().parse(raw)?;
    feedback_report(&message)
        .or_else(|| delivery_report(&message))
        .or_else(|| plain_bounce(&message))
}

fn part_of<'m>(message: &'m Message<'_>, subtypes: &[&str]) -> Option<MessagePart<'m>> {
    message.parts().find(|part| {
        subtypes
            .iter()
            .any(|subtype| part.is_content_type("message", subtype))
    })
}

fn decoded(part: &MessagePart<'_>) -> String {
    String::from_utf8_lossy(&part.decoded()).into_owned()
}

fn attached_message_id(message: &Message<'_>) -> Option<String> {
    message.parts().find_map(|part| {
        if let Some(nested) = part.nested() {
            return nested.message_id().and_then(clean);
        }
        let headers = part.is_content_type("text", "rfc822-headers")
            || part.is_content_type("text", "rfc822-header")
            || part.is_content_type("message", "rfc822");
        headers
            .then(|| message_id_in(&decoded(&part)))
            .flatten()
    })
}

fn message_id_in(text: &str) -> Option<String> {
    MESSAGE_ID
        .captures(text)
        .map(|found| found[1].to_owned())
}

fn delivery_report(message: &Message<'_>) -> Option<Report> {
    let part = part_of(message, &["delivery-status", "global-delivery-status"])?;
    let recipients: Vec<Recipient> = blocks(&decoded(&part))
        .iter()
        .filter_map(reported_recipient)
        .take(MAX_RECIPIENTS)
        .collect();
    (!recipients.is_empty()).then(|| Report {
        kind: Kind::Delivery,
        original_message_id: attached_message_id(message),
        recipients,
    })
}

fn reported_recipient(fields: &Fields) -> Option<Recipient> {
    let address = ["original-recipient", "final-recipient"]
        .iter()
        .find_map(|name| typed_address(field(fields, name)?))?;
    let diagnostic = field(fields, "diagnostic-code").and_then(clean);
    let status = field(fields, "status")
        .and_then(status_in)
        .or_else(|| diagnostic.as_deref().and_then(status_in));
    let action = field(fields, "action")
        .and_then(|action| named_action(action.split_whitespace().next()?))
        .unwrap_or_else(|| match status.as_deref().and_then(|status| status.chars().next()) {
            Some('2') => Action::Delivered,
            Some('4') => Action::Delayed,
            _ => Action::Failed,
        });
    Some(Recipient {
        address,
        action,
        status,
        diagnostic,
    })
}

fn named_action(name: &str) -> Option<Action> {
    Some(match name.to_ascii_lowercase().as_str() {
        "failed" => Action::Failed,
        "delayed" => Action::Delayed,
        "delivered" => Action::Delivered,
        "relayed" => Action::Relayed,
        "expanded" => Action::Expanded,
        _ => return None,
    })
}

fn feedback_report(message: &Message<'_>) -> Option<Report> {
    let part = part_of(message, &["feedback-report"])?;
    let fields: Fields = blocks(&decoded(&part)).into_iter().flatten().collect();
    let kind = field(&fields, "feedback-type")?.to_ascii_lowercase();
    if matches!(kind.as_str(), "not-spam" | "auth-failure" | "dmarc") {
        return None;
    }
    let mut addresses: Vec<String> = fields
        .iter()
        .filter(|(name, _)| matches!(name.as_str(), "original-rcpt-to" | "removal-recipient"))
        .filter_map(|(_, value)| typed_address(value))
        .collect();
    if addresses.is_empty() {
        addresses = original_recipients(message);
    }
    addresses.sort_unstable();
    addresses.dedup();
    Some(Report {
        kind: Kind::Complaint,
        original_message_id: attached_message_id(message),
        recipients: addresses
            .into_iter()
            .take(MAX_RECIPIENTS)
            .map(|address| Recipient {
                address,
                action: Action::Complained,
                status: None,
                diagnostic: Some(kind.clone()),
            })
            .collect(),
    })
}

fn original_recipients(message: &Message<'_>) -> Vec<String> {
    let nested = message.parts().find_map(|part| part.nested());
    nested
        .and_then(|original| original.headers().to())
        .map(|list| {
            list.mailboxes()
                .filter_map(|mailbox| bare_address(mailbox.address()?))
                .collect()
        })
        .unwrap_or_default()
}

fn from_mail_system(message: &Message<'_>) -> bool {
    let sender = message
        .from()
        .and_then(|from| from.first()?.address())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let local = sender.split('@').next().unwrap_or_default();
    matches!(
        local,
        "mailer-daemon" | "mailerdaemon" | "mail-daemon" | "mail.daemon" | "postmaster" | "mdaemon"
    )
}

fn plain_bounce(message: &Message<'_>) -> Option<Report> {
    let headers = message.headers();
    let failed = headers
        .get("X-Failed-Recipients")
        .map(|header| String::from_utf8_lossy(header.raw_value()).into_owned());
    let subject = message.subject().unwrap_or_default();
    let looks_bounced = from_mail_system(message) && BOUNCE_SUBJECT.is_match(subject);
    if failed.is_none() && !looks_bounced {
        return None;
    }
    let body = message.body_text(0).unwrap_or_default();
    let (notice, original) = match ORIGINAL.find(&body) {
        Some(found) => (&body[..found.start()], &body[found.end()..]),
        None => (body.as_ref(), body.as_ref()),
    };
    let own: Vec<String> = message
        .to()
        .map(|list| {
            list.mailboxes()
                .filter_map(|mailbox| bare_address(mailbox.address()?))
                .collect()
        })
        .unwrap_or_default();
    let addresses = match &failed {
        Some(list) => list.split(',').filter_map(bare_address).collect(),
        None => mentioned(notice, &own),
    };
    let delayed = DELAY.is_match(subject) || DELAY.is_match(notice);
    let recipients: Vec<Recipient> = addresses
        .into_iter()
        .take(MAX_RECIPIENTS)
        .map(|address| explained(address, notice, delayed))
        .collect();
    let replied = || {
        let ids = message.in_reply_to().or_else(|| message.references())?;
        ids.last().and_then(clean)
    };
    (!recipients.is_empty()).then(|| Report {
        kind: Kind::Delivery,
        original_message_id: attached_message_id(message)
            .or_else(|| message_id_in(original))
            .or_else(replied),
        recipients,
    })
}

fn mentioned(notice: &str, own: &[String]) -> Vec<String> {
    let collect = |pattern: &Regex| {
        let mut found = Vec::new();
        for captures in pattern.captures_iter(notice) {
            let address = captures[1].trim_end_matches('.').to_ascii_lowercase();
            if !own.contains(&address) && !found.contains(&address) {
                found.push(address);
            }
        }
        found
    };
    let listed = collect(&ADDRESS_LINE);
    if listed.is_empty() {
        collect(&ANY_ADDRESS).into_iter().take(1).collect()
    } else {
        listed
    }
}

fn explained(address: String, notice: &str, delayed: bool) -> Recipient {
    let diagnostic = notice
        .to_ascii_lowercase()
        .find(&address)
        .and_then(|start| explanation(&notice[start + address.len()..]));
    let status = diagnostic.as_deref().and_then(status_in);
    let permanent = match (&status, &diagnostic) {
        (Some(status), _) => status.starts_with('5'),
        (None, Some(text)) => REPLY_CODE
            .captures(text)
            .is_some_and(|found| found[1].starts_with('5')),
        _ => false,
    };
    Recipient {
        address,
        action: if delayed && !permanent {
            Action::Delayed
        } else {
            Action::Failed
        },
        status,
        diagnostic,
    }
}

fn explanation(rest: &str) -> Option<String> {
    rest.trim_start_matches(['>', ':', ')', '.', ' ', '\t'])
        .replace("\r\n", "\n")
        .split("\n\n")
        .find_map(clean)
}

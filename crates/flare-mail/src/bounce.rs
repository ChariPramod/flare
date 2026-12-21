mod parse;

use crate::smtp::enhanced_code;
pub use parse::{Action, Kind, Recipient, Report, parse};
use regex::Regex;
use serde::Serialize;
use std::sync::LazyLock;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Category {
    Hard,
    Soft,
    Block,
    Policy,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum BounceType {
    Permanent,
    Transient,
    Undetermined,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum SubType {
    General,
    NoEmail,
    Suppressed,
    MailboxFull,
    MessageTooLarge,
    ContentRejected,
    AttachmentRejected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Classification {
    pub category: Category,
    #[serde(rename = "type")]
    pub kind: BounceType,
    #[serde(rename = "subType")]
    pub sub_type: SubType,
}

impl Classification {
    const fn new(category: Category, kind: BounceType, sub_type: SubType) -> Self {
        Self {
            category,
            kind,
            sub_type,
        }
    }

    pub fn address_is_dead(&self) -> bool {
        self.category == Category::Hard
    }
}

impl BounceType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Permanent => "Permanent",
            Self::Transient => "Transient",
            Self::Undetermined => "Undetermined",
        }
    }
}

impl SubType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::General => "General",
            Self::NoEmail => "NoEmail",
            Self::Suppressed => "Suppressed",
            Self::MailboxFull => "MailboxFull",
            Self::MessageTooLarge => "MessageTooLarge",
            Self::ContentRejected => "ContentRejected",
            Self::AttachmentRejected => "AttachmentRejected",
        }
    }
}

const SUPPRESSED: Classification =
    Classification::new(Category::Hard, BounceType::Permanent, SubType::Suppressed);
const NO_EMAIL: Classification =
    Classification::new(Category::Hard, BounceType::Permanent, SubType::NoEmail);
const DEAD: Classification =
    Classification::new(Category::Hard, BounceType::Permanent, SubType::General);
const FULL: Classification =
    Classification::new(Category::Soft, BounceType::Transient, SubType::MailboxFull);
const TOO_LARGE: Classification = Classification::new(
    Category::Soft,
    BounceType::Transient,
    SubType::MessageTooLarge,
);
const TEMPORARY: Classification =
    Classification::new(Category::Soft, BounceType::Transient, SubType::General);
const UNKNOWN: Classification =
    Classification::new(Category::Soft, BounceType::Undetermined, SubType::General);
const BLOCKED: Classification =
    Classification::new(Category::Block, BounceType::Transient, SubType::General);
const POLICY: Classification =
    Classification::new(Category::Policy, BounceType::Transient, SubType::General);
const UNEXPLAINED_POLICY: Classification =
    Classification::new(Category::Policy, BounceType::Undetermined, SubType::General);
const CONTENT: Classification = Classification::new(
    Category::Policy,
    BounceType::Transient,
    SubType::ContentRejected,
);
const ATTACHMENT: Classification = Classification::new(
    Category::Policy,
    BounceType::Transient,
    SubType::AttachmentRejected,
);

struct Rule {
    result: Classification,
    enhanced: &'static [(u16, u16)],
    codes: &'static [u16],
    pattern: Regex,
}

impl Rule {
    fn new(
        result: Classification,
        enhanced: &'static [(u16, u16)],
        codes: &'static [u16],
        pattern: &str,
    ) -> Self {
        Self {
            result,
            enhanced,
            codes,
            pattern: Regex::new(&format!("(?i){pattern}")).expect("valid pattern"),
        }
    }

    fn matches(&self, evidence: &Evidence<'_>) -> bool {
        evidence
            .detail
            .is_some_and(|detail| self.enhanced.contains(&detail))
            || evidence.code.is_some_and(|code| self.codes.contains(&code))
            || self.pattern.is_match(evidence.text)
    }
}

static REASONS: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    vec![
        Rule::new(SUPPRESSED, &[], &[], r"suppression list"),
        Rule::new(
            FULL,
            &[(2, 2)],
            &[],
            r"(mailbox|inbox|mailfolder)( is|'s)? (too )?full|over ?quota|quota (is )?(exceeded|full)|exceed\w* .{0,40}quota|out of storage|storage (limit|space|quota)",
        ),
        Rule::new(
            TOO_LARGE,
            &[(3, 4), (2, 3)],
            &[],
            r"(message|mail|size|attachment)s? .{0,40}(too (large|big)|exceed\w*)|too large|exceed\w* .{0,40}(size|maximum)|size limit",
        ),
        Rule::new(TEMPORARY, &[], &[], r"gr[ae]y ?-?list"),
        Rule::new(
            ATTACHMENT,
            &[],
            &[],
            r"attachment|file (type|extension)|executable",
        ),
        Rule::new(
            BLOCKED,
            &[(7, 28)],
            &[],
            r"(block|black|deny) ?-?list|spamhaus|barracuda|spamcop|sorbs|\b(dns|u)?[rb]bl\b|reputation|unusual (rate|sending)|user complaints|\bjunkmail\b|(\bip\b|client host|sending host|your (server|host|network)|connection)( address)? .{0,60}(blocked|banned|listed|refused|rejected|denied)|banned sending|blocked using|too many (connections|messages)|rate.?limit",
        ),
        Rule::new(
            POLICY,
            &[
                (1, 7),
                (1, 8),
                (7, 8),
                (7, 9),
                (7, 11),
                (7, 20),
                (7, 21),
                (7, 22),
                (7, 23),
                (7, 24),
                (7, 25),
                (7, 26),
                (7, 27),
                (7, 29),
                (7, 30),
            ],
            &[530, 535, 538],
            r"\b(spf|dkim|dmarc|arc)\b|unauthenticated|not authenticated|authentication|relay(ing)? .{0,20}(denied|permitted|allowed|prohibited)|unable to relay|not .{0,20}relay|reverse dns|ptr record|sender .{0,60}(rejected|denied|refused|verif|blocked|invalid|not exist|unknown|not found)",
        ),
        Rule::new(
            CONTENT,
            &[
                (6, 0),
                (6, 1),
                (6, 2),
                (6, 3),
                (6, 5),
                (6, 6),
                (6, 7),
                (7, 7),
            ],
            &[],
            r"spam|\b(virus|malware|phish\w*)|content|unsolicited|security issue|suspicious|message .{0,20}(rejected|refused|blocked)",
        ),
    ]
});

static DEAD_ADDRESS: LazyLock<Vec<Rule>> = LazyLock::new(|| {
    vec![
        Rule::new(
            DEAD,
            &[(2, 1), (1, 2), (1, 10), (4, 4)],
            &[],
            r"disabled|inactive|suspended|deactivated|discontinued|no longer|domain .{0,40}(not found|not exist|unknown|invalid)|host .{0,10}not found|(no|null) mx",
        ),
        Rule::new(
            NO_EMAIL,
            &[(1, 0), (1, 1), (1, 3), (1, 6), (4, 1)],
            &[],
            r"unknown (user|recipient|address|mailbox|local)|(user|recipient|address|mailbox|account)s? .{0,80}(unknown|not found|not exist|n't exist|unavailable|not available|invalid|rejected|not (a )?(valid|known|listed|active))|(no|not) .{0,10}(such|mailbox|valid recipient)|invalid (recipient|user|mailbox|address)|does(n't| not) (exist|have)|unrouteable|undeliverable address",
        ),
    ]
});

struct Evidence<'a> {
    code: Option<u16>,
    detail: Option<(u16, u16)>,
    text: &'a str,
}

pub fn classify(code: Option<u16>, enhanced: Option<&str>, text: &str) -> Classification {
    let enhanced = enhanced.or_else(|| enhanced_code(text));
    let mut numbers = enhanced
        .unwrap_or_default()
        .split('.')
        .filter_map(|part| part.parse::<u16>().ok());
    let class = numbers.next();
    let detail = numbers.next().zip(numbers.next());
    let evidence = Evidence { code, detail, text };
    let find = |rules: &[Rule]| {
        rules
            .iter()
            .find(|rule| rule.matches(&evidence))
            .map(|rule| rule.result)
    };
    if let Some(reason) = find(&REASONS) {
        return reason;
    }
    match code.map(|code| code / 100).or(class) {
        Some(5) => find(&DEAD_ADDRESS).unwrap_or(match (code, detail) {
            (_, Some((7, _))) => UNEXPLAINED_POLICY,
            (Some(550 | 551 | 553), None | Some((0 | 1 | 2 | 5, _))) => DEAD,
            _ => UNKNOWN,
        }),
        Some(4) => TEMPORARY,
        _ => UNKNOWN,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_replies_are_classified() {
        for (code, text, expected) in [
            (
                550,
                "5.1.1 The email account that you tried to reach does not exist. Please try double-checking the recipient's email address for typos",
                NO_EMAIL,
            ),
            (
                550,
                "5.5.0 Requested action not taken: mailbox unavailable (S2017062302).",
                NO_EMAIL,
            ),
            (
                550,
                "5.4.1 Recipient address rejected: Access denied. [AM0EUR02FT011.eop-EUR02.prod.protection.outlook.com]",
                NO_EMAIL,
            ),
            (
                554,
                "delivery error: dd This user doesn't have a yahoo.com account (user@yahoo.com) [0]",
                NO_EMAIL,
            ),
            (550, "No such user here", NO_EMAIL),
            (
                550,
                "5.1.1 <a@example.com>: Recipient address rejected: User unknown in virtual mailbox table",
                NO_EMAIL,
            ),
            (
                550,
                "5.2.1 The email account that you tried to reach is disabled.",
                DEAD,
            ),
            (550, "Requested action not taken", DEAD),
            (550, "5.1.2 Domain does not exist", DEAD),
            (
                552,
                "5.2.2 The email account that you tried to reach is over quota",
                FULL,
            ),
            (
                452,
                "4.2.2 The recipient's inbox is out of storage space.",
                FULL,
            ),
            (
                552,
                "5.3.4 Your message exceeded Google's message size limits.",
                TOO_LARGE,
            ),
            (
                552,
                "Message size exceeds fixed maximum message size",
                TOO_LARGE,
            ),
            (
                552,
                "5.7.0 This message was blocked because its attachment contains an executable",
                ATTACHMENT,
            ),
            (
                552,
                "5.7.0 This message was blocked because its content presents a potential security issue.",
                CONTENT,
            ),
            (
                554,
                "5.7.1 Message rejected as spam by Content Filtering.",
                CONTENT,
            ),
            (
                554,
                "5.7.1 Service unavailable; Client host [192.0.2.1] blocked using zen.spamhaus.org",
                BLOCKED,
            ),
            (
                550,
                "5.7.1 Unfortunately, messages from [192.0.2.1] weren't sent. Please contact your Internet service provider since part of their network is on our block list (S3150).",
                BLOCKED,
            ),
            (
                421,
                "4.7.0 [TSS04] Messages from 192.0.2.1 temporarily deferred due to unexpected volume or user complaints",
                BLOCKED,
            ),
            (
                421,
                "4.7.28 Gmail has detected an unusual rate of unsolicited mail originating from your IP address.",
                BLOCKED,
            ),
            (
                550,
                "5.7.26 This mail has been blocked because the sender is unauthenticated.",
                POLICY,
            ),
            (
                550,
                "5.7.1 Unauthenticated email from example.com is not accepted due to domain's DMARC policy.",
                POLICY,
            ),
            (554, "5.7.1 <a@example.com>: Relay access denied", POLICY),
            (
                553,
                "5.7.1 <a@example.com>: Sender address rejected: not owned by user b",
                POLICY,
            ),
            (535, "5.7.8 Error: credentials are not valid", POLICY),
            (550, "5.7.1 Access denied", UNEXPLAINED_POLICY),
            (
                450,
                "4.2.0 <a@example.com>: Recipient address rejected: Greylisted, see http://postgrey.schweikert.ch/help/example.com.html",
                TEMPORARY,
            ),
            (
                451,
                "4.3.0 Temporary server error. Please try again later.",
                TEMPORARY,
            ),
            (
                450,
                "4.1.1 <a@example.com>: Recipient address rejected: unverified address",
                TEMPORARY,
            ),
            (554, "Transaction failed", UNKNOWN),
            (550, "Address is on the suppression list", SUPPRESSED),
        ] {
            assert_eq!(classify(Some(code), None, text), expected, "{code} {text}");
        }
        assert_eq!(classify(None, None, "connection timed out"), UNKNOWN);
        assert_eq!(classify(None, Some("5.1.1"), ""), NO_EMAIL);
    }

    #[test]
    fn names_match_what_resend_sends() {
        let json = serde_json::to_value(NO_EMAIL).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"category": "hard", "type": "Permanent", "subType": "NoEmail"})
        );
        assert_eq!(BounceType::Permanent.as_str(), "Permanent");
        assert_eq!(SubType::NoEmail.as_str(), "NoEmail");
    }
}

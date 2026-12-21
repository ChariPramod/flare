use crate::events::{Change, EventKind, record_all};
use chrono::Utc;
use flare_core::{
    App, Result, Tenant,
    crypto::{hmac_matches, hmac_sha256, sha256_hex},
};
use flare_mail::bounce::{Action, Classification, Kind, Recipient, Report, parse};
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) const EMAILED_SOURCES: [&str; 2] = ["dsn", "arf"];
const DOMAIN: &[u8] = b"flare-return-path-v2.";
const RECIPIENT_DOMAIN: &[u8] = b"flare-return-path-recipient-v2.";
const LOCAL_PART: &str = "bounce+";
const TAG_BYTES: usize = 4;
const SIGNATURE_BYTES: usize = 8;
const SIGNED_PART: usize = 32 + 1 + 2 * (TAG_BYTES + SIGNATURE_BYTES);
const MAX_CANDIDATES: usize = 50;

struct SignedPath {
    message_id: Uuid,
    tag: Vec<u8>,
}

impl SignedPath {
    fn new(app: &App, message_id: Uuid, recipient: Option<&str>) -> Self {
        let recipient = recipient.unwrap_or_default().as_bytes();
        let parts = [RECIPIENT_DOMAIN, message_id.as_bytes(), recipient];
        let mut tag = hmac_sha256(app.config.jwt_secret.as_bytes(), &parts);
        tag.truncate(TAG_BYTES);
        Self { message_id, tag }
    }

    fn signature(&self, app: &App) -> Vec<u8> {
        let parts = [DOMAIN, self.message_id.as_bytes(), &self.tag];
        let mut signature = hmac_sha256(app.config.jwt_secret.as_bytes(), &parts);
        signature.truncate(SIGNATURE_BYTES);
        signature
    }

    fn address(&self, app: &App, host: &str) -> String {
        format!(
            "{LOCAL_PART}{}.{}{}@{host}",
            self.message_id.simple(),
            hex::encode(&self.tag),
            hex::encode(self.signature(app))
        )
    }

    fn parse(app: &App, address: &str) -> Option<Self> {
        let (local, _) = address.rsplit_once('@')?;
        let local = local.to_ascii_lowercase();
        let (id, code) = local.strip_prefix(LOCAL_PART)?.split_once('.')?;
        let code = hex::decode(code).ok()?;
        let (tag, signature) = code.split_at_checked(TAG_BYTES)?;
        let path = Self {
            message_id: Uuid::try_parse(id).ok()?,
            tag: tag.to_vec(),
        };
        let expected = hmac_sha256(DOMAIN, &[&path.signature(app)]);
        hmac_matches(DOMAIN, &[signature], &expected).then_some(path)
    }

    fn find(app: &App, raw: &[u8]) -> Option<Self> {
        let text = String::from_utf8_lossy(raw);
        text.match_indices(LOCAL_PART)
            .take(MAX_CANDIDATES)
            .find_map(|(start, _)| {
                let local = text.get(start..start + LOCAL_PART.len() + SIGNED_PART)?;
                Self::parse(app, &format!("{local}@"))
            })
    }

    fn recipient(&self, app: &App, addresses: Vec<String>) -> Option<String> {
        let names =
            |recipient: Option<&str>| Self::new(app, self.message_id, recipient).tag == self.tag;
        let is_alone = addresses.len() == 1 && names(None);
        addresses
            .into_iter()
            .find(|address| is_alone || names(Some(address.as_str())))
    }
}

pub fn return_path(app: &App, message_id: Uuid, host: &str) -> String {
    SignedPath::new(app, message_id, None).address(app, host)
}

pub fn recipient_return_path(app: &App, message_id: Uuid, recipient: &str, host: &str) -> String {
    SignedPath::new(app, message_id, Some(recipient)).address(app, host)
}

pub fn parse_return_path(app: &App, address: &str) -> Option<Uuid> {
    SignedPath::parse(app, address).map(|path| path.message_id)
}

pub async fn from_complaint(app: &App, raw: &[u8]) -> Result<usize> {
    let report = parse(raw).filter(|report| report.kind == Kind::Complaint);
    match (SignedPath::find(app, raw), report) {
        (Some(path), Some(report)) => absorb(app, path, report, raw).await,
        _ => Ok(0),
    }
}

pub async fn from_return_path(app: &App, address: &str, raw: &[u8]) -> Result<usize> {
    match (SignedPath::parse(app, address), parse(raw)) {
        (Some(path), Some(report)) => absorb(app, path, report, raw).await,
        _ => Ok(0),
    }
}

async fn absorb(app: &App, path: SignedPath, report: Report, raw: &[u8]) -> Result<usize> {
    let id = path.message_id;
    let found: Option<(Uuid, Uuid, Vec<String>)> = sqlx::query_as(
        "select m.org_id, m.environment_id, array(select r.address from message_recipients r
            where r.org_id = m.org_id and r.environment_id = m.environment_id and r.message_id = m.id
                and r.status <> 'suppressed')
         from messages m where m.id = $1 and not m.sandbox and m.delivery_started_at is not null",
    )
    .bind(id)
    .fetch_optional(&app.db)
    .await?;
    let Some((org_id, environment_id, addresses)) = found else {
        return Ok(0);
    };
    let Some(recipient) = path.recipient(app, addresses) else {
        return Ok(0);
    };
    let Some((kind, data)) = describe(&report) else {
        return Ok(0);
    };
    let source = match report.kind {
        Kind::Delivery => "dsn",
        Kind::Complaint => "arf",
    };
    let change = Change {
        source: source.to_owned(),
        source_id: format!("{}/{recipient}", sha256_hex(raw)),
        recipient: Some(recipient),
        kind,
        occurred_at: Utc::now(),
        data,
        retrying: false,
    };
    let tenant = Tenant {
        org_id,
        environment_id,
    };
    record_all(app, tenant, id, vec![change]).await
}

fn describe(report: &Report) -> Option<(EventKind, Value)> {
    if report.kind == Kind::Complaint && report.recipients.is_empty() {
        let data = json!({"complaint": {"type": "abuse"}});
        return Some((EventKind::Complained, data));
    }
    report.recipients.iter().find_map(describe_recipient)
}

fn describe_recipient(recipient: &Recipient) -> Option<(EventKind, Value)> {
    let diagnostic = recipient.diagnostic.as_deref();
    Some(match recipient.action {
        Action::Failed => {
            let message = diagnostic
                .or(recipient.status.as_deref())
                .unwrap_or("The receiving server returned the email.");
            let data = bounce(recipient.classify(), message, diagnostic);
            (EventKind::Bounced, data)
        }
        Action::Delayed => (
            EventKind::DeliveryDelayed,
            json!({"delay": {"message": diagnostic}}),
        ),
        Action::Delivered => (EventKind::Delivered, json!({})),
        Action::Complained => (
            EventKind::Complained,
            json!({"complaint": {"type": diagnostic}}),
        ),
        Action::Relayed | Action::Expanded => return None,
    })
}

pub(crate) fn bounce(
    classification: Classification,
    message: &str,
    diagnostic: Option<&str>,
) -> Value {
    json!({"bounce": {
        "type": classification.kind,
        "subType": classification.sub_type,
        "category": classification.category,
        "message": message,
        "diagnosticCode": diagnostic.into_iter().collect::<Vec<_>>(),
    }})
}

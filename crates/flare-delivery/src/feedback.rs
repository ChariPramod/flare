use crate::events::{Change, EventKind, record_all};
use chrono::Utc;
use flare_core::{
    App, Result, Tenant,
    crypto::{hmac_matches, hmac_sha256, sha256_hex},
};
use flare_mail::bounce::{Action, Classification, Kind, Recipient, Report, parse};
use serde_json::{Value, json};
use uuid::Uuid;

const DOMAIN: &[u8] = b"flare-return-path-v1.";
const LOCAL_PART: &str = "bounce+";
const SIGNATURE_BYTES: usize = 8;

pub fn return_path(app: &App, message_id: Uuid, host: &str) -> String {
    let signature = signature(app, message_id);
    format!(
        "{LOCAL_PART}{}.{}@{host}",
        message_id.simple(),
        hex::encode(&signature[..SIGNATURE_BYTES])
    )
}

fn signature(app: &App, message_id: Uuid) -> Vec<u8> {
    hmac_sha256(
        app.config.jwt_secret.as_bytes(),
        &[DOMAIN, message_id.as_bytes()],
    )
}

pub fn parse_return_path(app: &App, address: &str) -> Option<Uuid> {
    let (local, _) = address.rsplit_once('@')?;
    let local = local.to_ascii_lowercase();
    let (id, code) = local.strip_prefix(LOCAL_PART)?.split_once('.')?;
    let id = Uuid::try_parse(id).ok()?;
    let code = hex::decode(code).ok()?;
    let expected = &signature(app, id)[..SIGNATURE_BYTES];
    let seal = |value: &[u8]| hmac_sha256(DOMAIN, &[value]);
    hmac_matches(DOMAIN, &[&code], &seal(expected)).then_some(id)
}

pub async fn from_dsn(app: &App, raw: &[u8]) -> Result<usize> {
    match parse(raw).filter(|report| report.kind == Kind::Delivery) {
        Some(report) => absorb(app, None, report, raw).await,
        None => Ok(0),
    }
}

pub async fn from_complaint(app: &App, raw: &[u8]) -> Result<usize> {
    match parse(raw).filter(|report| report.kind == Kind::Complaint) {
        Some(report) => absorb(app, None, report, raw).await,
        None => Ok(0),
    }
}

pub async fn from_return_path(app: &App, address: &str, raw: &[u8]) -> Result<usize> {
    match (parse_return_path(app, address), parse(raw)) {
        (Some(id), Some(report)) => absorb(app, Some(id), report, raw).await,
        _ => Ok(0),
    }
}

fn message_id(report: &Report) -> Option<Uuid> {
    let id = report.original_message_id.as_deref()?;
    Uuid::try_parse(id.trim_matches(['<', '>']).split_once('@')?.0).ok()
}

async fn absorb(app: &App, known: Option<Uuid>, report: Report, raw: &[u8]) -> Result<usize> {
    let Some(id) = known.or_else(|| message_id(&report)) else {
        return Ok(0);
    };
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
    let digest = sha256_hex(raw);
    let changes: Vec<Change> = changes(&report, &addresses, &digest);
    if changes.is_empty() {
        return Ok(0);
    }
    let tenant = Tenant {
        org_id,
        environment_id,
    };
    record_all(app, tenant, id, changes).await
}

fn changes(report: &Report, addresses: &[String], digest: &str) -> Vec<Change> {
    let source = match report.kind {
        Kind::Delivery => "dsn",
        Kind::Complaint => "arf",
    };
    let change = |recipient: Option<String>, kind, data| Change {
        source: source.to_owned(),
        source_id: format!("{digest}/{}", recipient.as_deref().unwrap_or_default()),
        recipient,
        kind,
        occurred_at: Utc::now(),
        data,
        retrying: false,
    };
    if report.kind == Kind::Complaint && report.recipients.is_empty() {
        let data = json!({"complaint": {"type": "abuse"}});
        return vec![change(None, EventKind::Complained, data)];
    }
    report
        .recipients
        .iter()
        .filter_map(|reported| {
            let address = match addresses {
                [only] => only,
                many => many.iter().find(|known| **known == reported.address)?,
            };
            let (kind, data) = describe(reported)?;
            Some(change(Some(address.clone()), kind, data))
        })
        .collect()
}

fn describe(recipient: &Recipient) -> Option<(EventKind, Value)> {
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

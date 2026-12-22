use crate::{
    events::{self, Source},
    outgoing, reply_text,
    thread_emails::Email,
};
use chrono::{DateTime, Utc};
use flare_core::{
    Tenant,
    db::{Tx, advisory_lock},
};
use flare_mail::address::{Mailbox, domain_of};
use mail_parser::thread_name;
use serde_json::json;
use std::collections::BTreeSet;
use uuid::Uuid;

const MAX_SEARCH_TEXT: usize = 100_000;
const REPLY_MARKERS: &[&str] = &[
    "re", "aw", "sv", "antw", "res", "rép", "ref", "odp", "ynt", "回复", "答复",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Inbound,
    Outbound,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Placement {
    Matching,
    Thread(Uuid),
    NewThread,
}

#[derive(Clone, Debug)]
pub struct NewEmail {
    pub id: Uuid,
    pub direction: Direction,
    pub sender: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub reply_to: Vec<String>,
    pub subject: Option<String>,
    pub message_id: Option<String>,
    pub references: Vec<String>,
    pub filenames: Vec<String>,
    pub text: String,
    pub spam: bool,
    pub at: DateTime<Utc>,
}

impl Direction {
    fn as_str(self) -> &'static str {
        match self {
            Self::Inbound => "inbound",
            Self::Outbound => "outbound",
        }
    }
}

pub fn bare(address: &str) -> String {
    Mailbox::parse(address).map_or_else(|_| address.to_lowercase(), |mailbox| mailbox.address)
}

pub fn subject_key(subject: Option<&str>) -> String {
    thread_name(subject.unwrap_or_default())
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_reply(subject: &str) -> bool {
    let Some((marker, _)) = subject.trim_start().split_once([':', '：']) else {
        return false;
    };
    let marker = marker.trim().to_lowercase();
    let marker = marker.split(['[', '(']).next().unwrap_or_default().trim();
    REPLY_MARKERS.contains(&marker)
}

fn searchable(values: &[&str]) -> String {
    let joined = values.join(" \n ").replace('\0', "");
    let joined = &joined[..joined.floor_char_boundary(MAX_SEARCH_TEXT)];
    format!("{joined} \n {}", split_words(joined))
}

fn split_words(value: &str) -> String {
    value
        .split(|character: char| !character.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

pub async fn file(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    placement: Placement,
    source: Source,
    email: NewEmail,
) -> anyhow::Result<Option<Email>> {
    advisory_lock(tx, &format!("{inbox_id}/inbox-threads")).await?;
    if is_filed(tx, inbox_id, &email).await? {
        return Ok(None);
    }
    let found = match placement {
        Placement::Thread(id) => Some(id),
        Placement::NewThread => None,
        Placement::Matching if email.spam => None,
        Placement::Matching => find_thread(tx, tenant, inbox_id, &email).await?,
    };
    let existing = match found {
        Some(id) if revive(tx, tenant, inbox_id, id, source, &email).await? => Some(id),
        _ => None,
    };
    let thread_id = match existing {
        Some(id) => id,
        None => create_thread(tx, tenant, inbox_id, &email).await?,
    };
    let filed = insert(tx, tenant, inbox_id, thread_id, &email).await?;
    if existing.is_none() {
        events::email(tx, tenant, "inbox.thread.created", source, &filed).await?;
    }
    let kind = match email.direction {
        Direction::Inbound => "inbox.email.received",
        Direction::Outbound => "inbox.email.sent",
    };
    events::email(tx, tenant, kind, source, &filed).await?;
    Ok(Some(filed))
}

async fn is_filed(tx: &mut Tx, inbox_id: Uuid, email: &NewEmail) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "select exists(select 1 from inbox_emails where inbox_id = $1
            and (id = $2 or (direction = 'inbound' and $3 = 'inbound'
                and md5(message_id) = md5($4) and message_id = $4)))",
    )
    .bind(inbox_id)
    .bind(email.id)
    .bind(email.direction.as_str())
    .bind(&email.message_id)
    .fetch_one(&mut **tx)
    .await
}

async fn find_thread(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    email: &NewEmail,
) -> anyhow::Result<Option<Uuid>> {
    if let Some(id) = find_by_reference(tx, inbox_id, &email.references).await? {
        return Ok(Some(id));
    }
    if outgoing::adopt(tx, tenant, inbox_id, &email.references).await? {
        return Ok(find_by_reference(tx, inbox_id, &email.references).await?);
    }
    Ok(find_by_subject(tx, inbox_id, email).await?)
}

async fn find_by_reference(
    tx: &mut Tx,
    inbox_id: Uuid,
    references: &[String],
) -> sqlx::Result<Option<Uuid>> {
    sqlx::query_scalar(
        "select e.thread_id from unnest($2::text[]) with ordinality as r(id, position)
         join inbox_emails e on e.inbox_id = $1 and md5(e.message_id) = md5(r.id) and e.message_id = r.id
         order by r.position desc, e.received_at desc limit 1",
    )
    .bind(inbox_id)
    .bind(references)
    .fetch_optional(&mut **tx)
    .await
}

async fn find_by_subject(
    tx: &mut Tx,
    inbox_id: Uuid,
    email: &NewEmail,
) -> sqlx::Result<Option<Uuid>> {
    let key = subject_key(email.subject.as_deref());
    if key.is_empty() || !email.subject.as_deref().is_some_and(is_reply) {
        return Ok(None);
    }
    let people: Vec<String> = match email.direction {
        Direction::Inbound => vec![bare(&email.sender)],
        Direction::Outbound => email.to.iter().map(|address| bare(address)).collect(),
    };
    sqlx::query_scalar(
        "select t.id from inbox_threads t
         where t.inbox_id = $1 and md5(t.subject_key) = md5($2) and t.subject_key = $2
            and t.folder <> 'spam' and t.last_activity_at > now() - interval '30 days'
            and exists(select 1 from inbox_emails e where e.thread_id = t.id and e.participants && $3)
         order by t.last_activity_at desc, t.id desc limit 1",
    )
    .bind(inbox_id)
    .bind(key)
    .bind(people)
    .fetch_optional(&mut **tx)
    .await
}

async fn create_thread(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    email: &NewEmail,
) -> sqlx::Result<Uuid> {
    let folder = match email.direction {
        Direction::Outbound => "sent",
        Direction::Inbound if email.spam => "spam",
        Direction::Inbound => "inbox",
    };
    sqlx::query_scalar(
        "insert into inbox_threads(org_id, environment_id, inbox_id, subject, subject_key, folder, last_activity_at)
         values ($1, $2, $3, $4, $5, $6, $7) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(inbox_id)
    .bind(&email.subject)
    .bind(subject_key(email.subject.as_deref()))
    .bind(folder)
    .bind(email.at)
    .fetch_one(&mut **tx)
    .await
}

async fn revive(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    thread_id: Uuid,
    source: Source,
    email: &NewEmail,
) -> sqlx::Result<bool> {
    let inbound = email.direction == Direction::Inbound;
    let folder: Option<String> = sqlx::query_scalar(
        "update inbox_threads set last_activity_at = greatest(last_activity_at, $2),
            claim_id = case when $3 then null else claim_id end,
            claimed_until = case when $3 then null else claimed_until end,
            claim_touched = claim_touched or $4
         where id = $1 returning folder",
    )
    .bind(thread_id)
    .bind(email.at)
    .bind(inbound)
    .bind(!inbound && source == Source::System)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(folder) = folder else {
        return Ok(false);
    };
    if !inbound || matches!(folder.as_str(), "inbox" | "spam") {
        return Ok(true);
    }
    sqlx::query("update inbox_threads set folder = 'inbox', delete_after = null where id = $1")
        .bind(thread_id)
        .execute(&mut **tx)
        .await?;
    if folder != "sent" {
        let change = json!({"from": folder, "to": "inbox"});
        let kind = "inbox.thread.folder.updated";
        let source = Source::System;
        events::thread(tx, tenant, kind, source, inbox_id, thread_id, change).await?;
    }
    Ok(true)
}

async fn insert(
    tx: &mut Tx,
    tenant: Tenant,
    inbox_id: Uuid,
    thread_id: Uuid,
    email: &NewEmail,
) -> sqlx::Result<Email> {
    let people: Vec<&str> = std::iter::once(&email.sender)
        .chain(&email.to)
        .chain(&email.cc)
        .chain(&email.bcc)
        .map(String::as_str)
        .collect();
    let participants: BTreeSet<String> = people.iter().map(|address| bare(address)).collect();
    let participants: Vec<String> = participants.into_iter().collect();
    let filenames: Vec<&str> = email.filenames.iter().map(String::as_str).collect();
    sqlx::query_as(
        "insert into inbox_emails(inbox_id, id, org_id, environment_id, thread_id, direction, sender,
            to_addresses, cc_addresses, bcc_addresses, reply_to_addresses, participants, subject,
            message_id, has_attachment, read, received_at, snippet, search)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
            $18, setweight(to_tsvector('simple', $19), 'A') || setweight(to_tsvector('simple', $20), 'B')
                || to_tsvector('simple', $21))
         returning inbox_id, id, thread_id, direction, sender, to_addresses, cc_addresses, bcc_addresses,
            reply_to_addresses, subject, message_id, read, received_at",
    )
    .bind(inbox_id)
    .bind(email.id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(thread_id)
    .bind(email.direction.as_str())
    .bind(&email.sender)
    .bind(&email.to)
    .bind(&email.cc)
    .bind(&email.bcc)
    .bind(&email.reply_to)
    .bind(&participants)
    .bind(&email.subject)
    .bind(&email.message_id)
    .bind(!email.filenames.is_empty())
    .bind(email.direction == Direction::Outbound)
    .bind(email.at)
    .bind(reply_text::snippet(Some(&email.text), None))
    .bind(searchable(&[email.subject.as_deref().unwrap_or_default()]))
    .bind(searchable(&[people, filenames].concat()))
    .bind(searchable(&[&email.text]))
    .fetch_one(&mut **tx)
    .await
}

pub fn own_message(reference: &str) -> Option<Uuid> {
    let id = reference.trim_matches(['<', '>']);
    (!domain_of(id).is_empty())
        .then(|| id.split_once('@')?.0.parse().ok())
        .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subjects_are_compared_without_markers() {
        let key = subject_key(Some("Refund for order  1041"));
        for subject in [
            "RE: refund for order 1041",
            "Fwd: Re[2]: Refund for order 1041",
        ] {
            assert_eq!(subject_key(Some(subject)), key);
        }
        for reply in ["Re: a", "RE[2]: a", "AW: a", "Rép : a"] {
            assert!(is_reply(reply), "{reply}");
        }
        for other in ["a", "Fwd: a", "Invoice: a", ""] {
            assert!(!is_reply(other), "{other}");
        }
    }

    #[test]
    fn own_message_ids_are_recognised() {
        let id = Uuid::new_v4();
        assert_eq!(own_message(&format!("<{id}@example.com>")), Some(id));
        assert_eq!(own_message("<abc@example.com>"), None);
        assert_eq!(own_message(&id.to_string()), None);
    }
}

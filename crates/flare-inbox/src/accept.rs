use crate::limits::Limits;
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{App, Tenant, crypto::sha256_hex, db::Tx};
use flare_mail::address::domain_of;
use uuid::Uuid;

const CHECKS_BEFORE_REFUSAL: i32 = 17;

#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub tenant: Tenant,
    pub domain_id: Uuid,
    pub full: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct Arrival<'a> {
    pub mail_from: &'a str,
    pub raw: &'a Bytes,
    pub remote_ip: Option<&'a str>,
    pub helo: Option<&'a str>,
    pub simulated: bool,
}

#[derive(Clone, Debug)]
pub struct Target {
    pub domain_id: Uuid,
    pub recipient: String,
}

#[derive(Debug, Default)]
struct Targets {
    domains: Vec<Uuid>,
    recipients: Vec<String>,
    identities: Vec<String>,
}

pub async fn places(app: &App, address: &str) -> sqlx::Result<Vec<Place>> {
    let limits = Limits::load(&app.config);
    let rows: Vec<(Uuid, Uuid, Uuid, bool)> = sqlx::query_as(
        "select d.org_id, d.environment_id, d.id, coalesce(u.messages >= $2 or u.bytes >= $3, false)
         from domains d
         left join inbound_usage u on u.org_id = d.org_id and u.day = (now() at time zone 'utc')::date
         where d.name = $1 and d.status = 'verified' and d.receiving and d.deleted_at is null
         order by d.created_at, d.id",
    )
    .bind(domain_of(address))
    .bind(limits.daily_messages as i64)
    .bind(limits.daily_bytes as i64)
    .fetch_all(&app.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(org_id, environment_id, domain_id, full)| Place {
            tenant: Tenant {
                org_id,
                environment_id,
            },
            domain_id,
            full,
        })
        .collect())
}

pub async fn is_known(app: &App, address: &str) -> sqlx::Result<bool> {
    sqlx::query_scalar(
        "select exists(select 1 from domains where name = $1 and receiving and deleted_at is null
            and verification_attempts < $2)",
    )
    .bind(domain_of(address))
    .bind(CHECKS_BEFORE_REFUSAL)
    .fetch_one(&app.db)
    .await
}

pub async fn store(
    app: &App,
    tenant: Tenant,
    arrival: Arrival<'_>,
    targets: &[Target],
) -> anyhow::Result<Option<Uuid>> {
    let targets = identify(&arrival, targets, Utc::now());
    let mut tx = app.tenant(tenant).await?;
    let known = find(&mut tx, &targets).await?;
    let room = has_room(app, &mut tx, tenant, arrival.raw.len()).await?;
    tx.commit().await?;
    if known.len() == targets.identities.len() {
        return Ok(known.into_iter().next());
    }
    if !room {
        return Ok(None);
    }
    let Tenant {
        org_id,
        environment_id,
    } = tenant;
    let key = format!(
        "{org_id}/{environment_id}/inbound/{}/raw.eml",
        Uuid::new_v4()
    );
    let content = arrival.raw.clone();
    let upload = app
        .store
        .upload(&app.db, tenant, &key, content, "message/rfc822")
        .await?;
    let mut tx = app.tenant(tenant).await?;
    let inserted = insert(&mut tx, tenant, &arrival, &targets, &key).await?;
    if inserted > 0 {
        if !count(app, &mut tx, tenant, inserted, arrival.raw.len()).await? {
            tracing::warn!(%org_id, "the daily limit of received mail is reached");
            return Ok(None);
        }
        app.store.adopt(&mut tx, &upload).await?;
    }
    let stored = find(&mut tx, &targets).await?;
    tx.commit().await?;
    Ok(stored.into_iter().next())
}

async fn find(tx: &mut Tx, targets: &Targets) -> sqlx::Result<Vec<Uuid>> {
    sqlx::query_scalar(
        "select m.id from unnest($1::uuid[], $2::text[]) as target(domain_id, identity)
         join inbound_messages m on m.domain_id = target.domain_id and m.postal_id = target.identity
         order by target.identity",
    )
    .bind(&targets.domains)
    .bind(&targets.identities)
    .fetch_all(&mut **tx)
    .await
}

async fn insert(
    tx: &mut Tx,
    tenant: Tenant,
    arrival: &Arrival<'_>,
    targets: &Targets,
    raw_key: &str,
) -> anyhow::Result<u64> {
    let inserted = sqlx::query(
        "insert into inbound_messages(org_id, environment_id, domain_id, postal_id, rcpt_to, content_hash,
            mail_from, raw_key, size, remote_ip, helo, simulated, next_attempt_at)
         select $1, $2, target.domain_id, target.identity, target.recipient, $6, $7, $8, $9, $10, $11, $12,
            now() + case when $12 then interval '2 minutes' else interval '0' end
         from unnest($3::uuid[], $4::text[], $5::text[]) as target(domain_id, identity, recipient)
         order by target.identity
         on conflict (org_id, environment_id, domain_id, postal_id) do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&targets.domains)
    .bind(&targets.identities)
    .bind(&targets.recipients)
    .bind(sha256_hex(arrival.raw))
    .bind(arrival.mail_from)
    .bind(raw_key)
    .bind(i32::try_from(arrival.raw.len())?)
    .bind(arrival.remote_ip)
    .bind(arrival.helo)
    .bind(arrival.simulated)
    .execute(&mut **tx)
    .await?;
    Ok(inserted.rows_affected())
}

pub async fn has_room(app: &App, tx: &mut Tx, tenant: Tenant, size: usize) -> sqlx::Result<bool> {
    let limits = Limits::load(&app.config);
    sqlx::query_scalar(
        "select not exists(select 1 from inbound_usage where org_id = $1
            and day = (now() at time zone 'utc')::date and (messages >= $2 or bytes + $3 > $4))",
    )
    .bind(tenant.org_id)
    .bind(limits.daily_messages as i64)
    .bind(size as i64)
    .bind(limits.daily_bytes as i64)
    .fetch_one(&mut **tx)
    .await
}

pub async fn count(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    messages: u64,
    size: usize,
) -> sqlx::Result<bool> {
    let limits = Limits::load(&app.config);
    sqlx::query_scalar(
        "insert into inbound_usage as usage(org_id, day, messages, bytes)
         values ($1, (now() at time zone 'utc')::date, $2, $3)
         on conflict (org_id, day) do update set messages = usage.messages + excluded.messages,
            bytes = usage.bytes + excluded.bytes
         returning messages <= $4 and bytes <= $5",
    )
    .bind(tenant.org_id)
    .bind(messages as i64)
    .bind(size as i64)
    .bind(limits.daily_messages as i64)
    .bind(limits.daily_bytes as i64)
    .fetch_one(&mut **tx)
    .await
}

pub fn oversized(app: &App, raw: &Bytes) -> bool {
    raw.len() > Limits::load(&app.config).message_bytes
}

fn identify(arrival: &Arrival<'_>, targets: &[Target], now: DateTime<Utc>) -> Targets {
    let (stable, is_distinct) = without_trace(arrival.raw);
    let content = sha256_hex(stable);
    let hour = if is_distinct {
        String::new()
    } else {
        now.format("%Y-%m-%dT%H").to_string()
    };
    let mut named: Vec<(String, &Target)> = targets
        .iter()
        .map(|target| {
            let identity = if arrival.simulated {
                format!("simulated:{}", Uuid::new_v4())
            } else {
                let (from, to) = (arrival.mail_from, &target.recipient);
                let described = format!("{from}\n{to}\n{hour}\n{content}");
                format!("sha256:{}", sha256_hex(described))
            };
            (identity, target)
        })
        .collect();
    named.sort_unstable_by(|(a, left), (b, right)| (a, left.domain_id).cmp(&(b, right.domain_id)));
    named.dedup_by(|(a, left), (b, right)| a == b && left.domain_id == right.domain_id);
    let mut identified = Targets::default();
    for (identity, target) in named {
        identified.identities.push(identity);
        identified.domains.push(target.domain_id);
        identified.recipients.push(target.recipient.clone());
    }
    identified
}

fn without_trace(raw: &[u8]) -> (Vec<u8>, bool) {
    let named = |line: &[u8], name: &[u8]| {
        line.len() > name.len() && line[..name.len()].eq_ignore_ascii_case(name)
    };
    let mut stable = Vec::with_capacity(raw.len());
    let mut rest = raw;
    let mut skipping = false;
    let mut is_distinct = false;
    while !rest.is_empty() {
        let end = rest
            .iter()
            .position(|byte| *byte == b'\n')
            .map_or(rest.len(), |index| index + 1);
        let (line, after) = rest.split_at(end);
        if line.trim_ascii().is_empty() {
            break;
        }
        if !line.starts_with(b" ") && !line.starts_with(b"\t") {
            skipping = named(line, b"received:");
            is_distinct |= named(line, b"message-id:") || named(line, b"date:");
        }
        if !skipping {
            stable.extend_from_slice(line);
        }
        rest = after;
    }
    stable.extend_from_slice(rest);
    (stable, is_distinct)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named_at(raw: &'static str, recipients: &[&str], now: DateTime<Utc>) -> Vec<String> {
        let arrival = Arrival {
            mail_from: "ada@example.org",
            raw: &Bytes::from_static(raw.as_bytes()),
            remote_ip: None,
            helo: None,
            simulated: false,
        };
        let targets: Vec<Target> = recipients
            .iter()
            .map(|recipient| Target {
                domain_id: Uuid::nil(),
                recipient: (*recipient).to_owned(),
            })
            .collect();
        identify(&arrival, &targets, now).identities
    }

    fn named(raw: &'static str, recipients: &[&str]) -> Vec<String> {
        named_at(raw, recipients, DateTime::UNIX_EPOCH)
    }

    #[test]
    fn a_retry_in_the_next_hour_is_the_same_mail() {
        let later = DateTime::UNIX_EPOCH + chrono::Duration::minutes(61);
        let dated = "Date: Mon, 4 May 2026 10:00:00 +0000\r\nSubject: Disk full\r\n\r\nHelp\r\n";
        let bare = "Subject: Disk full\r\n\r\nHelp\r\n";
        for (raw, same) in [(dated, true), (bare, false)] {
            let first = named(raw, &["a@example.com"]);
            let retry = named_at(raw, &["a@example.com"], later);
            assert_eq!(first == retry, same, "{raw}");
        }
    }

    #[test]
    fn retries_share_an_identity_and_other_mail_does_not() {
        let first = "Received: by mx1;\r\n\tMon, 4 May 2026 10:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: text\r\n";
        let retry = "Received: by mx2;\r\n\tMon, 4 May 2026 11:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: text\r\n";
        let other = "Received: by mx1;\r\n\tMon, 4 May 2026 10:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: other\r\n";
        let expected = named(first, &["a@example.com"]);
        assert_eq!(named(retry, &["a@example.com"]), expected);
        assert_ne!(named(other, &["a@example.com"]), expected);
        assert_ne!(named(first, &["b@example.com"]), expected);
        let repeated = ["a@example.com", "b@example.com", "a@example.com"];
        assert_eq!(named(first, &repeated).len(), 2);
    }
}

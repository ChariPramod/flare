use crate::limits::Limits;
use bytes::Bytes;
use chrono::Utc;
use flare_core::{App, Tenant, crypto::sha256_hex, db::advisory_lock};
use flare_mail::address::domain_of;
use uuid::Uuid;

#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub tenant: Tenant,
    pub domain_id: Uuid,
}

#[derive(Clone, Copy, Debug)]
pub struct Arrival<'a> {
    pub mail_from: &'a str,
    pub recipient: &'a str,
    pub raw: &'a Bytes,
    pub remote_ip: Option<&'a str>,
    pub helo: Option<&'a str>,
    pub simulated: bool,
}

pub async fn places(app: &App, address: &str) -> sqlx::Result<Vec<Place>> {
    let rows: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select org_id, environment_id, id from domains
         where name = $1 and status = 'verified' and receiving and deleted_at is null
         order by created_at, id",
    )
    .bind(domain_of(address))
    .fetch_all(&app.db)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(org_id, environment_id, domain_id)| Place {
            tenant: Tenant {
                org_id,
                environment_id,
            },
            domain_id,
        })
        .collect())
}

pub async fn store(app: &App, place: Place, arrival: Arrival<'_>) -> anyhow::Result<Uuid> {
    let identity = identity(&arrival);
    let mut tx = app.tenant(place.tenant).await?;
    let existing = find(&mut tx, place, &identity).await?;
    tx.commit().await?;
    if let Some(id) = existing {
        return Ok(id);
    }
    let Tenant {
        org_id,
        environment_id,
    } = place.tenant;
    let id = Uuid::new_v4();
    let key = format!("{org_id}/{environment_id}/inbound/{id}/raw.eml");
    let upload = app
        .store
        .upload(
            &app.db,
            place.tenant,
            &key,
            arrival.raw.clone(),
            "message/rfc822",
        )
        .await?;
    let mut tx = app.tenant(place.tenant).await?;
    advisory_lock(&mut tx, &format!("{}/inbound/{identity}", place.domain_id)).await?;
    if let Some(id) = find(&mut tx, place, &identity).await? {
        return Ok(id);
    }
    sqlx::query(
        "insert into inbound_messages(id, org_id, environment_id, domain_id, postal_id, content_hash,
            mail_from, rcpt_to, raw_key, size, remote_ip, helo, simulated, parse_at, next_attempt_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
            now() + case when $13 then interval '2 minutes' else interval '0' end, '9999-12-31')",
    )
    .bind(id)
    .bind(org_id)
    .bind(environment_id)
    .bind(place.domain_id)
    .bind(&identity)
    .bind(sha256_hex(arrival.raw))
    .bind(arrival.mail_from)
    .bind(arrival.recipient)
    .bind(&key)
    .bind(i32::try_from(arrival.raw.len())?)
    .bind(arrival.remote_ip)
    .bind(arrival.helo)
    .bind(arrival.simulated)
    .execute(&mut *tx)
    .await?;
    app.store.adopt(&mut tx, &upload).await?;
    tx.commit().await?;
    Ok(id)
}

async fn find(
    tx: &mut flare_core::db::Tx,
    place: Place,
    identity: &str,
) -> sqlx::Result<Option<Uuid>> {
    sqlx::query_scalar("select id from inbound_messages where domain_id = $1 and postal_id = $2")
        .bind(place.domain_id)
        .bind(identity)
        .fetch_optional(&mut **tx)
        .await
}

pub fn oversized(app: &App, raw: &Bytes) -> bool {
    raw.len() > Limits::load(&app.config).message_bytes
}

fn identity(arrival: &Arrival<'_>) -> String {
    if arrival.simulated {
        return format!("simulated:{}", Uuid::new_v4());
    }
    let (stable, has_message_id) = without_trace(arrival.raw);
    let mut identity = format!("{}\n{}\n", arrival.mail_from, arrival.recipient).into_bytes();
    if !has_message_id {
        identity.extend_from_slice(Utc::now().format("%Y-%m-%dT%H\n").to_string().as_bytes());
    }
    identity.extend_from_slice(&stable);
    format!("sha256:{}", sha256_hex(identity))
}

fn without_trace(raw: &[u8]) -> (Vec<u8>, bool) {
    let named = |line: &[u8], name: &[u8]| {
        line.len() > name.len() && line[..name.len()].eq_ignore_ascii_case(name)
    };
    let mut stable = Vec::with_capacity(raw.len());
    let mut rest = raw;
    let mut skipping = false;
    let mut has_message_id = false;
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
            has_message_id |= named(line, b"message-id:");
        }
        if !skipping {
            stable.extend_from_slice(line);
        }
        rest = after;
    }
    stable.extend_from_slice(rest);
    (stable, has_message_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(raw: &'static str, recipient: &str) -> String {
        identity(&Arrival {
            mail_from: "ada@example.org",
            recipient,
            raw: &Bytes::from_static(raw.as_bytes()),
            remote_ip: None,
            helo: None,
            simulated: false,
        })
    }

    #[test]
    fn retries_share_an_identity_and_other_mail_does_not() {
        let first = "Received: by mx1;\r\n\tMon, 4 May 2026 10:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: text\r\n";
        let retry = "Received: by mx2;\r\n\tMon, 4 May 2026 11:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: text\r\n";
        let other = "Received: by mx1;\r\n\tMon, 4 May 2026 10:00:00 +0000\r\nMessage-ID: <1@a>\r\nSubject: Hi\r\n\r\nReceived: other\r\n";
        let expected = named(first, "a@example.com");
        assert_eq!(named(retry, "a@example.com"), expected);
        assert_ne!(named(other, "a@example.com"), expected);
        assert_ne!(named(first, "b@example.com"), expected);
    }
}

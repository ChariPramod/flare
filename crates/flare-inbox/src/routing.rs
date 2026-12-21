use crate::{
    events::Source,
    message::{Incoming, display},
    process::Waiting,
    reply_text::plain_text,
    threading::{self, Direction, NewEmail, Placement},
};
use flare_core::db::Tx;
use serde_json::Value;
use uuid::Uuid;

const LOOP: &str = "Automatic, bounce or previously forwarded message";
const SIMULATED: &str = "Simulated message";

pub fn without_tag(address: &str) -> String {
    match address.rsplit_once('@') {
        Some((local, domain)) => {
            let base = local.split('+').next().unwrap_or(local);
            format!("{base}@{domain}")
        }
        None => address.to_owned(),
    }
}

pub fn matches(pattern: Option<&str>, address: &str) -> bool {
    match pattern {
        None => true,
        Some(pattern) if pattern.contains('*') => fits(pattern, address),
        Some(pattern) => pattern == address || pattern == without_tag(address),
    }
}

fn fits(pattern: &str, value: &str) -> bool {
    let mut parts: Vec<&str> = pattern.split('*').collect();
    let last = parts.pop().unwrap_or_default();
    let mut parts = parts.into_iter();
    let Some(mut rest) = value.strip_prefix(parts.next().unwrap_or_default()) else {
        return false;
    };
    for part in parts {
        match rest.split_once(part) {
            Some((_, after)) => rest = after,
            None => return false,
        }
    }
    rest.ends_with(last)
}

pub async fn route(
    tx: &mut Tx,
    row: &Waiting,
    incoming: &Incoming,
    spam: bool,
    event: &Value,
) -> anyhow::Result<()> {
    forward(tx, row, incoming).await?;
    let routes: Vec<(Option<String>, Option<Uuid>, Option<Uuid>)> = sqlx::query_as(
        "select recipient, webhook_id, inbox_id from inbound_routes where domain_id = $1 and enabled",
    )
    .bind(row.domain_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut webhooks = Vec::new();
    let mut inboxes = Vec::new();
    for (_, webhook, inbox) in routes
        .into_iter()
        .filter(|(recipient, _, _)| matches(recipient.as_deref(), &row.rcpt_to))
    {
        webhooks.extend(webhook);
        inboxes.extend(inbox);
    }
    notify(tx, row, &webhooks, event).await?;
    deliver(tx, row, incoming, spam, &inboxes).await
}

async fn forward(tx: &mut Tx, row: &Waiting, incoming: &Incoming) -> sqlx::Result<()> {
    let rules: Vec<(Uuid, Option<String>, Value)> = sqlx::query_as(
        "select id, recipient, jsonb_build_object('sender', sender, 'destinations', destinations)
         from forwarding_rules where domain_id = $1 and enabled",
    )
    .bind(row.domain_id)
    .fetch_all(&mut **tx)
    .await?;
    let refusal = if row.simulated {
        Some(SIMULATED)
    } else if row.mail_from.is_empty() || incoming.forwarded || incoming.automatic {
        Some(LOOP)
    } else {
        None
    };
    for (rule_id, recipient, rule) in rules {
        if !matches(recipient.as_deref(), &row.rcpt_to) {
            continue;
        }
        sqlx::query(
            "insert into inbound_forwards(org_id, environment_id, inbound_id, rule_id, rule, status, error)
             values ($1, $2, $3, $4, $5, case when $6::text is null then 'pending' else 'skipped' end, $6)
             on conflict (inbound_id, rule_id) do nothing",
        )
        .bind(row.org_id)
        .bind(row.environment_id)
        .bind(row.id)
        .bind(rule_id)
        .bind(rule)
        .bind(refusal)
        .execute(&mut **tx)
        .await?;
    }
    Ok(())
}

async fn notify(tx: &mut Tx, row: &Waiting, webhooks: &[Uuid], event: &Value) -> sqlx::Result<()> {
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data, target_endpoint_id, automation_dispatched_at)
         select $1, $2, 'email.received', $4, id, now() from webhook_endpoints
         where id = any($3) and not events ?| array['*', 'email.received']",
    )
    .bind(row.org_id)
    .bind(row.environment_id)
    .bind(webhooks)
    .bind(event)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn deliver(
    tx: &mut Tx,
    row: &Waiting,
    incoming: &Incoming,
    spam: bool,
    routed: &[Uuid],
) -> anyhow::Result<()> {
    let addresses = [row.rcpt_to.clone(), without_tag(&row.rcpt_to)];
    let inboxes: Vec<Uuid> = sqlx::query_scalar(
        "select id from inboxes where email_address = any($1) or receiving_address = any($1) or id = any($2)
         order by id",
    )
    .bind(&addresses[..])
    .bind(routed)
    .fetch_all(&mut **tx)
    .await?;
    for inbox_id in inboxes {
        let email = email(row, incoming, spam);
        let placement = Placement::Matching;
        threading::file(tx, row.tenant(), inbox_id, placement, Source::System, email).await?;
    }
    Ok(())
}

fn email(row: &Waiting, incoming: &Incoming, spam: bool) -> NewEmail {
    let address = incoming.sender_address.as_deref().unwrap_or(&row.mail_from);
    let to = if incoming.to.is_empty() {
        vec![row.rcpt_to.clone()]
    } else {
        incoming.to.clone()
    };
    NewEmail {
        id: row.id,
        direction: Direction::Inbound,
        sender: display(incoming.sender_name.as_deref(), address),
        to,
        cc: incoming.cc.clone(),
        bcc: Vec::new(),
        reply_to: incoming.reply_to.clone(),
        subject: Some(incoming.subject.clone()).filter(|subject| !subject.is_empty()),
        message_id: incoming.message_id.clone(),
        references: incoming.references.clone(),
        filenames: incoming
            .attachments
            .iter()
            .map(|file| file.filename.clone())
            .collect(),
        text: plain_text(incoming.text.as_deref(), incoming.html.as_deref()).unwrap_or_default(),
        spam,
        at: row.created_at,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patterns_cover_wildcards_and_plus_addresses() {
        for (pattern, address, expected) in [
            (None, "any@example.com", true),
            (Some("support@example.com"), "support@example.com", true),
            (Some("support@example.com"), "support+42@example.com", true),
            (Some("support+42@example.com"), "support@example.com", false),
            (
                Some("support+42@example.com"),
                "support+42@example.com",
                true,
            ),
            (Some("ticket-*@example.com"), "ticket-9@example.com", true),
            (Some("ticket-*@example.com"), "tickets@example.com", false),
            (Some("*-eu-*@example.com"), "shop-eu-1@example.com", true),
            (Some("*-eu-*@example.com"), "shop-us-1@example.com", false),
            (Some("*@example.com"), "a@example.com.evil.org", false),
            (Some("a*a@example.com"), "a@example.com", false),
        ] {
            assert_eq!(matches(pattern, address), expected, "{pattern:?} {address}");
        }
    }
}

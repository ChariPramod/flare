use super::model;
use crate::input::pattern;
use chrono::{DateTime, Utc};
use flare_core::{ApiError, Principal, Result};
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const NAMES: [&str; 9] = [
    "status",
    "to",
    "from",
    "subject",
    "tag",
    "domain_id",
    "created_after",
    "created_before",
    "q",
];

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Filter {
    status: Option<String>,
    to: Option<String>,
    from: Option<String>,
    subject: Option<String>,
    tag: Option<String>,
    domain_id: Option<Uuid>,
    created_after: Option<DateTime<Utc>>,
    created_before: Option<DateTime<Utc>>,
    q: Option<String>,
}

pub fn check_names<'a>(names: impl Iterator<Item = &'a str>) -> Result<()> {
    for name in names {
        if !NAMES.contains(&name) {
            return Err(ApiError::validation(format!(
                "`{name:.60}` is not a filter, so more emails would match than you expect."
            ))
            .hint(format!("Choose from {}.", NAMES.join(", "))));
        }
    }
    Ok(())
}

pub fn address(field: &str, value: &str) -> Result<String> {
    Mailbox::parse(value)
        .map(|mailbox| mailbox.address)
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` filter. {error}")))
}

fn tag_filter(tag: &str) -> Value {
    match tag.split_once(':') {
        Some((name, value)) => json!([{"name": name, "value": value}]),
        None => json!([{"name": tag}]),
    }
}

impl Filter {
    pub fn select(&self, principal: &Principal) -> Result<QueryBuilder<Postgres>> {
        let mut query = QueryBuilder::new(model::SUMMARY);
        self.push(&mut query, principal)?;
        Ok(query)
    }

    pub fn push(&self, query: &mut QueryBuilder<Postgres>, principal: &Principal) -> Result<()> {
        for domain_id in [principal.domain_id, self.domain_id].into_iter().flatten() {
            query
                .push(" and messages.domain_id = ")
                .push_bind(domain_id);
        }
        if let Some(status) = &self.status {
            query
                .push(" and ")
                .push_bind(status.clone())
                .push(" in (messages.status, messages.last_event)");
        }
        if let Some(to) = &self.to {
            query
                .push(" and exists (select 1 from message_recipients r where r.org_id = messages.org_id and r.environment_id = messages.environment_id and r.message_id = messages.id and r.address = ")
                .push_bind(address("to", to)?)
                .push(")");
        }
        if let Some(from) = &self.from {
            query
                .push(" and messages.envelope_from = ")
                .push_bind(address("from", from)?);
        }
        if let Some(subject) = &self.subject {
            query
                .push(" and coalesce(messages.subject, messages.request->>'subject') ilike ")
                .push_bind(pattern(subject));
        }
        if let Some(tag) = &self.tag {
            query
                .push(" and messages.request->'tags' @> ")
                .push_bind(tag_filter(tag));
        }
        if let Some(at) = self.created_after {
            query.push(" and messages.created_at >= ").push_bind(at);
        }
        if let Some(at) = self.created_before {
            query.push(" and messages.created_at < ").push_bind(at);
        }
        if let Some(text) = self.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
            let pattern = pattern(text);
            query
                .push(" and (coalesce(messages.subject, messages.request->>'subject') ilike ")
                .push_bind(pattern.clone())
                .push(" or messages.request->>'from' ilike ")
                .push_bind(pattern.clone())
                .push(" or messages.id::text = ")
                .push_bind(text.to_ascii_lowercase())
                .push(" or exists (select 1 from message_recipients r where r.org_id = messages.org_id and r.environment_id = messages.environment_id and r.message_id = messages.id and r.address ilike ")
                .push_bind(pattern)
                .push("))");
        }
        Ok(())
    }
}

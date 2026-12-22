use crate::{events::iso, fields::Fields, range};
use chrono::{DateTime, Days, LocalResult, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Tz;
use flare_core::{ApiError, Result};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const DEFAULT_DAYS: u64 = 6;

#[derive(Clone, Debug)]
pub struct Scope {
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    shown_end: DateTime<Utc>,
    pub timezone: Tz,
    pub domain_ids: Vec<Uuid>,
    pub email_ids: Vec<Uuid>,
    pub broadcast_ids: Vec<Uuid>,
    pub template_ids: Vec<Uuid>,
    pub key_ids: Vec<Uuid>,
    pub tags: Vec<String>,
    pub providers: Vec<String>,
    pub sandbox: bool,
}

fn midnight(timezone: Tz, date: NaiveDate) -> DateTime<Utc> {
    let local = date.and_time(NaiveTime::MIN);
    match timezone.from_local_datetime(&local) {
        LocalResult::Single(at) | LocalResult::Ambiguous(at, _) => at.to_utc(),
        LocalResult::None => timezone
            .from_local_datetime(&(local + chrono::Duration::hours(1)))
            .earliest()
            .map_or_else(|| local.and_utc(), |at| at.to_utc()),
    }
}

fn after(date: NaiveDate, days: u64) -> NaiveDate {
    date.checked_add_days(Days::new(days)).unwrap_or(date)
}

impl Scope {
    pub fn parse(fields: &Fields) -> Result<Self> {
        let timezone: Tz = match fields.one("timezone") {
            Some(name) => name.parse().map_err(|_| {
                ApiError::validation(format!("`{name}` is not a known timezone."))
                    .hint("Use an IANA name such as `Europe/Paris` or `America/New_York`.")
            })?,
            None => Tz::UTC,
        };
        let now = Utc::now();
        let (shown_end, end) = match fields.one("end_date") {
            None => (now, now),
            Some(value) => match value.parse::<NaiveDate>() {
                Ok(date) => (midnight(timezone, date), midnight(timezone, after(date, 1))),
                Err(_) => {
                    let at = range::instant("end_date", value)?;
                    (at, at)
                }
            },
        };
        let start = match fields.one("start_date") {
            Some(value) => match value.parse::<NaiveDate>() {
                Ok(date) => midnight(timezone, date),
                Err(_) => range::instant("start_date", value)?,
            },
            None => {
                let last = shown_end.min(now).with_timezone(&timezone).date_naive();
                let first = last
                    .checked_sub_days(Days::new(DEFAULT_DAYS))
                    .unwrap_or(last);
                midnight(timezone, first)
            }
        };
        if start > shown_end {
            return Err(ApiError::validation(
                "The `start_date` must be on or before `end_date`.",
            ));
        }
        Ok(Self {
            start,
            end: end.min(now),
            shown_end: shown_end.min(now),
            timezone,
            domain_ids: fields.ids("domain_id")?,
            email_ids: fields.ids("email_id")?,
            broadcast_ids: fields.ids("broadcast_id")?,
            template_ids: fields.ids("template_id")?,
            key_ids: fields.ids("api_key_id")?,
            tags: fields.list("tag"),
            providers: fields.list("provider"),
            sandbox: fields.flag("include_sandbox")?,
        })
    }

    pub fn previous(&self) -> Self {
        let start = self.start - (self.end - self.start);
        Self {
            start,
            end: self.start,
            shown_end: self.start,
            ..self.clone()
        }
    }

    pub fn push(&self, query: &mut QueryBuilder<Postgres>) {
        query
            .push(" and m.created_at >= ")
            .push_bind(self.start)
            .push(" and m.created_at < ")
            .push_bind(self.end);
        if !self.sandbox {
            query.push(" and not m.sandbox");
        }
        for (column, ids) in [
            ("m.domain_id", &self.domain_ids),
            ("m.id", &self.email_ids),
            ("m.broadcast_id", &self.broadcast_ids),
            ("m.template_id", &self.template_ids),
            ("m.submitting_key_id", &self.key_ids),
        ] {
            if !ids.is_empty() {
                query
                    .push(" and ")
                    .push(column)
                    .push(" = any(")
                    .push_bind(ids.clone())
                    .push(")");
            }
        }
        for tag in &self.tags {
            match tag.split_once(':') {
                Some((name, value)) => {
                    query
                        .push(" and m.request->'tags' @> ")
                        .push_bind(json!([{"name": name, "value": value}]));
                }
                None => {
                    query
                        .push(" and m.request->'tags' @> ")
                        .push_bind(json!([{"name": tag}]));
                }
            }
        }
        if !self.providers.is_empty() {
            query
                .push(" and mail_provider(r.address) = any(")
                .push_bind(self.providers.clone())
                .push(")");
        }
    }

    pub fn describe(&self, object: &str) -> Value {
        json!({
            "object": object,
            "start_date": iso(self.start),
            "end_date": iso(self.shown_end),
            "timezone": self.timezone.name(),
        })
    }
}

pub const SENT_TO: &str = " from messages m join message_recipients r on r.org_id = m.org_id
    and r.environment_id = m.environment_id and r.message_id = m.id";

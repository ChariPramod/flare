use super::utm::Utm;
use crate::{
    input, segments,
    templates::{MAX_HTML, MAX_SUBJECT, MAX_TEXT, check_size, variables_in},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, Principal, Result, db::Tx};
use flare_mail::schedule;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{QueryBuilder, types::Json as Stored};
use std::collections::HashSet;
use uuid::Uuid;

const MAX_VARIANTS: usize = 5;
const MAX_RATE: i32 = 500;
const DEFAULT_RATE: i32 = 50;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Variant {
    pub name: String,
    pub subject: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default = "one")]
    pub weight: i32,
}

fn one() -> i32 {
    1
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum Metric {
    Open,
    Click,
}

impl Metric {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Click => "click",
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(type_name = "text", rename_all = "snake_case")]
pub enum When {
    #[default]
    NotOpened,
    NotClicked,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct FollowUp {
    pub broadcast_id: Uuid,
    pub when: When,
}

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Broadcast {
    pub id: Uuid,
    pub name: String,
    pub sender: String,
    pub status: String,
    pub list_id: Option<Uuid>,
    pub segment_id: Option<Uuid>,
    pub topic_id: Option<Uuid>,
    pub rate_per_second: i32,
    pub reply_to: Vec<String>,
    pub preview_text: Option<String>,
    pub audience_pending: bool,
    pub variants: Stored<Vec<Variant>>,
    pub test_percent: Option<i32>,
    pub winner_metric: Option<Metric>,
    pub decide_after_seconds: Option<i32>,
    pub decide_at: Option<DateTime<Utc>>,
    pub winner: Option<i16>,
    pub utm: Option<Stored<Utm>>,
    pub follow_up_of: Option<Uuid>,
    pub follow_up_when: Option<When>,
    pub created_by: Option<Uuid>,
    pub template_id: Uuid,
    pub template_version: i32,
    pub subject: String,
    pub html: String,
    pub text_body: Option<String>,
    pub defaults: Value,
    pub scheduled_at: Option<DateTime<Utc>>,
    pub next_dispatch_at: Option<DateTime<Utc>>,
    pub started_at: Option<DateTime<Utc>>,
    pub finished_at: Option<DateTime<Utc>>,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

pub fn public_status(status: &str, scheduled_at: Option<DateTime<Utc>>) -> &str {
    match status {
        "scheduled" if scheduled_at.is_none_or(|at| at <= Utc::now()) => "queued",
        "sending" => "queued",
        other => other,
    }
}

pub fn waiting(
    status: &str,
    error: Option<&str>,
    retry_at: Option<DateTime<Utc>>,
) -> Option<Value> {
    let error = error.filter(|_| ["scheduled", "sending"].contains(&status))?;
    let (name, message) = error.split_once(": ").unwrap_or(("", error));
    let reason = match name {
        "daily_quota_exceeded" | "rate_limit_exceeded" => "limit",
        "sending_not_approved" if message.contains("paused") => "pause",
        "sending_not_approved" | "marketing_not_approved" => "approval",
        _ => "problem",
    };
    let named = !name.is_empty() && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    let message = if named { message } else { error };
    Some(json!({"reason": reason, "message": message, "retry_at": retry_at}))
}

impl Broadcast {
    pub async fn find(tx: &mut Tx, id: Uuid) -> Result<Self> {
        Self::load(tx, id, "").await
    }

    pub async fn lock(tx: &mut Tx, id: Uuid) -> Result<Self> {
        Self::load(tx, id, " for no key update of b").await
    }

    pub async fn share(tx: &mut Tx, id: Uuid) -> Result<Self> {
        Self::load(tx, id, " for share of b").await
    }

    async fn load(tx: &mut Tx, id: Uuid, lock: &str) -> Result<Self> {
        QueryBuilder::new(
            "select b.*, v.subject, v.html, v.text_body, v.variables as defaults
             from broadcasts b join template_versions v on v.template_id = b.template_id and v.version = b.template_version
             where b.id = ",
        )
        .push_bind(id)
        .push(lock)
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Broadcast"))
    }

    pub fn audience(&self) -> Option<Uuid> {
        self.list_id.or(self.segment_id)
    }

    pub fn follow_up(&self) -> Option<FollowUp> {
        Some(FollowUp {
            broadcast_id: self.follow_up_of?,
            when: self.follow_up_when?,
        })
    }

    pub fn variant_name(&self, index: Option<i16>) -> Option<&str> {
        let variant = self.variants.0.get(usize::try_from(index?).ok()?)?;
        Some(&variant.name)
    }

    pub fn html(&self) -> Option<&str> {
        Some(self.html.as_str()).filter(|html| !html.is_empty())
    }

    pub fn json(&self) -> Value {
        let sent_at = self.finished_at.filter(|_| self.status == "sent");
        let waiting = waiting(&self.status, self.error.as_deref(), self.next_dispatch_at);
        let status = match waiting {
            Some(_) => "waiting",
            None => public_status(&self.status, self.scheduled_at),
        };
        json!({
            "object": "broadcast",
            "id": self.id,
            "name": self.name,
            "audience_id": self.audience(),
            "segment_id": self.audience(),
            "from": self.sender,
            "subject": self.subject,
            "reply_to": Some(&self.reply_to).filter(|list| !list.is_empty()),
            "preview_text": self.preview_text,
            "status": status,
            "waiting": waiting,
            "created_at": self.created_at,
            "scheduled_at": self.scheduled_at,
            "sent_at": sent_at,
            "text": self.text_body,
            "html": self.html(),
            "topic_id": self.topic_id,
            "rate_per_second": self.rate_per_second,
            "variants": self.variants.0,
            "test_percent": self.test_percent,
            "winner_metric": self.winner_metric,
            "decide_after_seconds": self.decide_after_seconds,
            "winner": self.variant_name(self.winner),
            "utm": self.utm,
            "follow_up": self.follow_up(),
            "error": self.error,
        })
    }

    pub fn require_draft(&self) -> Result<()> {
        if self.status == "draft" {
            return Ok(());
        }
        Err(ApiError::validation(format!(
            "This broadcast is already {}. Only drafts can be changed, sent or deleted.",
            public_status(&self.status, self.scheduled_at)
        )))
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Input {
    name: Option<String>,
    segment_id: Option<Uuid>,
    audience_id: Option<Uuid>,
    from: Option<String>,
    subject: Option<String>,
    #[serde(default, deserialize_with = "input::addresses")]
    reply_to: Option<Vec<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    preview_text: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    html: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    text: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    topic_id: Option<Option<Uuid>>,
    rate_per_second: Option<i32>,
    variants: Option<Vec<Variant>>,
    #[serde(default, deserialize_with = "input::nullable")]
    test_percent: Option<Option<i32>>,
    #[serde(default, deserialize_with = "input::nullable")]
    winner_metric: Option<Option<Metric>>,
    #[serde(default, deserialize_with = "input::nullable")]
    decide_after: Option<Option<Value>>,
    #[serde(default, deserialize_with = "input::nullable")]
    utm: Option<Option<Utm>>,
    #[serde(default)]
    pub send: bool,
    #[serde(default)]
    pub allow_blocked: bool,
    pub scheduled_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Content {
    pub subject: String,
    pub html: String,
    pub text: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Draft {
    pub name: String,
    pub list_id: Option<Uuid>,
    pub segment_id: Option<Uuid>,
    pub from: String,
    pub content: Content,
    pub reply_to: Vec<String>,
    pub preview_text: Option<String>,
    pub topic_id: Option<Uuid>,
    pub rate_per_second: i32,
    pub variants: Vec<Variant>,
    pub test_percent: Option<i32>,
    pub winner_metric: Option<Metric>,
    pub decide_after_seconds: Option<i32>,
    pub utm: Option<Utm>,
    pub follow_up: Option<FollowUp>,
}

impl From<&Broadcast> for Draft {
    fn from(broadcast: &Broadcast) -> Self {
        Self {
            name: broadcast.name.clone(),
            list_id: broadcast.list_id,
            segment_id: broadcast.segment_id,
            from: broadcast.sender.clone(),
            content: Content {
                subject: broadcast.subject.clone(),
                html: broadcast.html.clone(),
                text: broadcast.text_body.clone(),
            },
            reply_to: broadcast.reply_to.clone(),
            preview_text: broadcast.preview_text.clone(),
            topic_id: broadcast.topic_id,
            rate_per_second: broadcast.rate_per_second,
            variants: broadcast.variants.0.clone(),
            test_percent: broadcast.test_percent,
            winner_metric: broadcast.winner_metric,
            decide_after_seconds: broadcast.decide_after_seconds,
            utm: broadcast.utm.as_ref().map(|utm| utm.0.clone()),
            follow_up: broadcast.follow_up(),
        }
    }
}

fn wait(value: &Value) -> Option<i32> {
    let seconds = match value {
        Value::Number(number) => number.as_i64()?,
        Value::String(text) => {
            let now = Utc::now();
            let at = schedule::parse(&format!("in {text}"), now)
                .or_else(|| schedule::parse(text, now))?;
            (at - now).num_seconds()
        }
        _ => return None,
    };
    i32::try_from(seconds)
        .ok()
        .filter(|seconds| (60..=2_592_000).contains(seconds))
}

fn check_source(field: &str, source: Option<&str>, max: usize) -> Result<()> {
    let source = source.unwrap_or_default();
    check_size(field, source, max)?;
    variables_in(field, source).map(|_| ())
}

impl Draft {
    pub async fn create(tx: &mut Tx, input: Input) -> Result<Self> {
        let subject = match (&input.subject, &input.variants) {
            (Some(subject), _) => subject.clone(),
            (None, Some(variants)) if !variants.is_empty() => variants[0].subject.clone(),
            _ => return Err(ApiError::missing_field("subject")),
        };
        if input.from.is_none() {
            return Err(ApiError::missing_field("from"));
        }
        if input.segment_id.or(input.audience_id).is_none() {
            return Err(ApiError::missing_field("segment_id"));
        }
        let mut draft = Self {
            name: subject.chars().take(200).collect(),
            list_id: None,
            segment_id: None,
            from: String::new(),
            content: Content {
                subject,
                html: String::new(),
                text: None,
            },
            reply_to: Vec::new(),
            preview_text: None,
            topic_id: None,
            rate_per_second: DEFAULT_RATE,
            variants: Vec::new(),
            test_percent: None,
            winner_metric: None,
            decide_after_seconds: None,
            utm: None,
            follow_up: None,
        };
        draft.apply(tx, input).await?;
        Ok(draft)
    }

    pub async fn apply(&mut self, tx: &mut Tx, input: Input) -> Result<()> {
        if let Some(name) = input.name {
            self.name = input::required_text("name", &name, 200)?;
        }
        if let Some(id) = input.segment_id.or(input.audience_id) {
            let segment = segments::find(tx, id).await?;
            (self.list_id, self.segment_id) = if segment.is_static() {
                (Some(id), None)
            } else {
                (None, Some(id))
            };
        }
        if let Some(from) = input.from {
            self.from = from;
        }
        if let Some(subject) = input.subject {
            self.content.subject = input::required_text("subject", &subject, MAX_SUBJECT)?;
        }
        if let Some(html) = input.html {
            self.content.html = html.unwrap_or_default();
        }
        if let Some(text) = input.text {
            self.content.text = text.filter(|text| !text.is_empty());
        }
        if let Some(reply_to) = input.reply_to {
            input::mailboxes("reply_to", &reply_to, 50)?;
            self.reply_to = reply_to;
        }
        if let Some(preview) = input.preview_text {
            self.preview_text = preview
                .map(|preview| input::text("preview_text", &preview, 500))
                .transpose()?
                .filter(|preview| !preview.is_empty());
        }
        if let Some(topic) = input.topic_id {
            if let Some(id) = topic {
                let found: bool = sqlx::query_scalar(
                    "select exists(select 1 from audience_topics where id = $1)",
                )
                .bind(id)
                .fetch_one(&mut **tx)
                .await?;
                if !found {
                    return Err(ApiError::not_found("Topic"));
                }
            }
            self.topic_id = topic;
        }
        if let Some(rate) = input.rate_per_second {
            self.rate_per_second = rate;
        }
        if let Some(variants) = input.variants {
            self.variants = variants;
        }
        if let Some(percent) = input.test_percent {
            self.test_percent = percent;
        }
        if let Some(metric) = input.winner_metric {
            self.winner_metric = metric;
        }
        if let Some(after) = input.decide_after {
            self.decide_after_seconds = match after {
                Some(after) => Some(wait(&after).ok_or_else(|| {
                    ApiError::validation(
                        "The `decide_after` must be between one minute and 30 days, such as `4 hours`.",
                    )
                })?),
                None => None,
            };
        }
        if let Some(utm) = input.utm {
            self.utm = utm;
        }
        self.check()
    }

    fn check(&self) -> Result<()> {
        input::mailbox("from", &self.from)?;
        check_source("subject", Some(&self.content.subject), MAX_SUBJECT)?;
        check_source("html", Some(&self.content.html), MAX_HTML)?;
        check_source("text", self.content.text.as_deref(), MAX_TEXT)?;
        check_source("preview_text", self.preview_text.as_deref(), MAX_SUBJECT)?;
        if !(1..=MAX_RATE).contains(&self.rate_per_second) {
            return Err(ApiError::validation(format!(
                "The `rate_per_second` must be between 1 and {MAX_RATE}."
            )));
        }
        if let Some(utm) = &self.utm {
            utm.check()?;
        }
        self.check_variants()
    }

    fn check_variants(&self) -> Result<()> {
        let test = [
            self.test_percent.is_some(),
            self.winner_metric.is_some(),
            self.decide_after_seconds.is_some(),
        ];
        if self.variants.is_empty() {
            return if test.contains(&true) {
                Err(ApiError::validation(
                    "`test_percent`, `winner_metric` and `decide_after` need `variants` to compare.",
                ))
            } else {
                Ok(())
            };
        }
        if !(2..=MAX_VARIANTS).contains(&self.variants.len()) {
            return Err(ApiError::validation(format!(
                "Compare between 2 and {MAX_VARIANTS} `variants`."
            )));
        }
        if test.contains(&true) && test.contains(&false) {
            return Err(ApiError::validation(
                "Send `test_percent`, `winner_metric` and `decide_after` together, or leave all three out to send every variant.",
            ));
        }
        if self
            .test_percent
            .is_some_and(|percent| !(1..=99).contains(&percent))
        {
            return Err(ApiError::validation(
                "The `test_percent` must be between 1 and 99.",
            ));
        }
        let mut names = HashSet::new();
        for (index, variant) in self.variants.iter().enumerate() {
            let field = |name: &str| format!("variants[{index}].{name}");
            input::required_text(&field("name"), &variant.name, 50)?;
            input::required_text(&field("subject"), &variant.subject, MAX_SUBJECT)?;
            check_source(&field("subject"), Some(&variant.subject), MAX_SUBJECT)?;
            check_source(&field("html"), variant.html.as_deref(), MAX_HTML)?;
            check_source(&field("text"), variant.text.as_deref(), MAX_TEXT)?;
            if !(1..=100).contains(&variant.weight) {
                return Err(ApiError::validation(format!(
                    "The `{}` must be between 1 and 100.",
                    field("weight")
                )));
            }
            if !names.insert(variant.name.as_str()) {
                return Err(ApiError::validation(format!(
                    "The variant name `{}` is used twice.",
                    variant.name
                )));
            }
        }
        Ok(())
    }
}

pub async fn save_content(
    tx: &mut Tx,
    principal: &Principal,
    broadcast: Uuid,
    name: &str,
    content: &Content,
    design_of: Option<Uuid>,
) -> Result<(Uuid, i32)> {
    let template: Uuid = sqlx::query_scalar(
        "insert into email_templates(org_id, environment_id, name, identifier, archived) values ($1, $2, $3, $4, true)
         on conflict (org_id, environment_id, identifier) do update set updated_at = now() returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(name)
    .bind(format!("campaign-{broadcast}"))
    .fetch_one(&mut **tx)
    .await?;
    let version: i32 = sqlx::query_scalar(
        "insert into template_versions(org_id, environment_id, template_id, version, subject, html, text_body, design, created_by)
         values ($1, $2, $3, (select coalesce(max(version), 0) + 1 from template_versions where template_id = $3), $4, $5, $6,
            (select design from broadcasts where id = $7), $8)
         returning version",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(template)
    .bind(&content.subject)
    .bind(&content.html)
    .bind(&content.text)
    .bind(design_of)
    .bind(principal.actor_id())
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("update email_templates set current_version = $2 where id = $1")
        .bind(template)
        .bind(version)
        .execute(&mut **tx)
        .await?;
    Ok((template, version))
}

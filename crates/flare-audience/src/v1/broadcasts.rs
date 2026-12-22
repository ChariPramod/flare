use super::{
    plain,
    preflight::{self, check_links},
    refuse,
    templates::{Content, check_design, check_source, check_subject, save_version},
};
use crate::{
    audit,
    broadcasts::{Broadcast, FollowUp, Metric, Utm, Variant, When, examine, push_follow_up, stop},
    input, segments,
    templates::{UNSUBSCRIBE_URLS, used, variables_in},
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
    extract::parse_value,
    outbox,
    v1::{Body, Id, bad_request},
};
use flare_delivery::policy::lock_policy;
use flare_mail::{address::Mailbox, schedule};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{QueryBuilder, types::Json as Stored};
use std::{
    collections::{HashMap, HashSet},
    time::{Duration, Instant},
};
use uuid::Uuid;

const MAX_NAME: usize = 120;
const MAX_SENDER: usize = 998;
const MAX_VARIANTS: usize = 5;
const DEFAULT_RATE: i32 = 10;
const RATES: std::ops::RangeInclusive<i32> = 1..=50;
const WAITS: std::ops::RangeInclusive<i32> = 60..=2_592_000;
const LISTED: i64 = 100;
const COUNTED: i64 = 25;
const COUNTING: Duration = Duration::from_secs(1);
const SAMPLED: i64 = 5;
const TIMED_OUT: &str = "57014";
pub const LINK: &str = "{{{FLARE_UNSUBSCRIBE_URL}}}";

pub fn has_link(html: &str) -> bool {
    variables_in("html", html).is_ok_and(|names| {
        names
            .iter()
            .any(|name| UNSUBSCRIBE_URLS.contains(&name.as_str()))
    })
}

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/broadcasts", get(list).post(create))
        .route("/v1/broadcasts/{id}", get(retrieve).patch(change))
        .route("/v1/broadcasts/{id}/audience-preview", get(audience))
        .route("/v1/broadcasts/{id}/preflight", get(preflight::check))
        .route("/v1/broadcasts/{id}/test", post(preflight::test))
        .route("/v1/broadcasts/{id}/schedule", post(schedule_one))
        .route("/v1/broadcasts/{id}/cancel", post(cancel))
}

fn one() -> i32 {
    1
}

fn default_rate() -> i32 {
    DEFAULT_RATE
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Version {
    name: String,
    subject: String,
    #[serde(default, deserialize_with = "input::given")]
    html: Option<String>,
    #[serde(default, deserialize_with = "input::given")]
    text: Option<String>,
    #[serde(default = "one")]
    weight: i32,
}

impl Version {
    fn checked(self) -> Result<Variant> {
        let name = input::required_text("variants.name", &self.name, 50).map_err(bad_request)?;
        check_subject("variants.subject", &self.subject)?;
        if let Some(html) = &self.html {
            check_source("variants.html", html, 1)?;
        }
        check_source("variants.text", self.text.as_deref().unwrap_or_default(), 0)?;
        if !(1..=100).contains(&self.weight) {
            return refuse("The `variants.weight` must be between 1 and 100.");
        }
        if self.html.is_none() && self.text.as_ref().is_some_and(|text| !text.is_empty()) {
            return refuse("A version with its own text needs its own HTML");
        }
        Ok(Variant {
            name,
            subject: self.subject,
            html: self.html,
            text: self.text,
            weight: self.weight,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    name: String,
    sender: String,
    #[serde(default, deserialize_with = "input::given")]
    template_id: Option<Uuid>,
    #[serde(default, deserialize_with = "input::given")]
    template_version: Option<i32>,
    #[serde(default, deserialize_with = "input::given")]
    content: Option<Content>,
    list_id: Option<Uuid>,
    segment_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    #[serde(default = "default_rate")]
    rate_per_second: i32,
    design: Option<Map<String, Value>>,
    #[serde(default, deserialize_with = "input::nullable")]
    utm: Option<Option<Utm>>,
    #[serde(default, deserialize_with = "input::given")]
    variants: Option<Vec<Version>>,
    test_percent: Option<i32>,
    winner_metric: Option<Metric>,
    decide_after_seconds: Option<i32>,
    #[serde(default, deserialize_with = "input::given")]
    updated_at: Option<DateTime<Utc>>,
}

enum Source {
    Saved(Uuid, i32),
    Own(Content),
}

struct Draft {
    name: String,
    sender: String,
    source: Source,
    list_id: Option<Uuid>,
    segment_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    rate_per_second: i32,
    design: Option<Map<String, Value>>,
    utm: Option<Option<Utm>>,
    variants: Option<Vec<Variant>>,
    test_percent: Option<i32>,
    winner_metric: Option<Metric>,
    decide_after_seconds: Option<i32>,
}

impl Draft {
    fn read(input: Input) -> Result<Self> {
        let name = input::required_text("name", &input.name, MAX_NAME).map_err(bad_request)?;
        let sender =
            input::required_text("sender", &input.sender, MAX_SENDER).map_err(bad_request)?;
        if plain::units(&sender) < 3 {
            return refuse("The `sender` must have at least 3 characters.");
        }
        let source = match (input.content, input.template_id, input.template_version) {
            (Some(content), None, None) => {
                content.check()?;
                Source::Own(content)
            }
            (None, Some(id), Some(version)) if version > 0 => Source::Saved(id, version),
            _ => return refuse("Supply email content or a template ID and version"),
        };
        if input.list_id.is_some() && input.segment_id.is_some() {
            return refuse("Choose a contact list or a segment");
        }
        if !RATES.contains(&input.rate_per_second) {
            return refuse("The `rate_per_second` must be between 1 and 50.");
        }
        check_design(input.design.as_ref())?;
        if let Some(Some(utm)) = &input.utm {
            utm.check().map_err(bad_request)?;
        }
        let variants = input
            .variants
            .map(|versions| versions.into_iter().map(Version::checked).collect())
            .transpose()?;
        let draft = Self {
            name,
            sender,
            source,
            list_id: input.list_id,
            segment_id: input.segment_id,
            topic_id: input.topic_id,
            rate_per_second: input.rate_per_second,
            design: input.design,
            utm: input.utm,
            variants,
            test_percent: input.test_percent,
            winner_metric: input.winner_metric,
            decide_after_seconds: input.decide_after_seconds,
        };
        draft.check_test()?;
        Mailbox::parse(&draft.sender).map_err(|error| ApiError::validation(error.to_string()))?;
        Ok(draft)
    }

    fn versions(&self) -> &[Variant] {
        self.variants.as_deref().unwrap_or_default()
    }

    fn check_test(&self) -> Result<()> {
        let versions = self.versions();
        if versions.len() == 1 {
            return refuse("An A/B test needs two versions");
        }
        if versions.len() > MAX_VARIANTS {
            return refuse(format!(
                "An A/B test can compare at most {MAX_VARIANTS} versions."
            ));
        }
        let names: HashSet<&str> = versions
            .iter()
            .map(|version| version.name.as_str())
            .collect();
        if names.len() != versions.len() {
            return refuse("Give each version its own name");
        }
        if self
            .test_percent
            .is_some_and(|percent| !(1..=99).contains(&percent))
        {
            return refuse("The `test_percent` must be between 1 and 99.");
        }
        if self
            .decide_after_seconds
            .is_some_and(|seconds| !WAITS.contains(&seconds))
        {
            return refuse("The `decide_after_seconds` must be between 60 and 2592000.");
        }
        let settings = [
            self.test_percent.is_some(),
            self.winner_metric.is_some(),
            self.decide_after_seconds.is_some(),
        ];
        let some = settings.contains(&true);
        if some && (versions.is_empty() || settings.contains(&false)) {
            return refuse(
                "An A/B test needs versions, a test share, a winner rule and a wait together",
            );
        }
        Ok(())
    }

    fn check_versions(&self) -> Result<()> {
        for version in self.versions() {
            used([
                ("subject", &version.subject),
                ("html", version.html.as_deref().unwrap_or_default()),
                ("text", version.text.as_deref().unwrap_or_default()),
            ])
            .map_err(|error| {
                ApiError::validation(format!("Version {}: {}", version.name, error.message))
            })?;
        }
        Ok(())
    }

    fn canonical(&self, body: &Value) -> Value {
        let mut body = body.clone();
        body["name"] = json!(self.name);
        body["sender"] = json!(self.sender);
        let defaults = [
            ("list_id", Value::Null),
            ("segment_id", Value::Null),
            ("topic_id", Value::Null),
            ("rate_per_second", json!(DEFAULT_RATE)),
        ];
        if let Value::Object(fields) = &mut body {
            for (name, value) in defaults {
                fields.entry(name).or_insert(value);
            }
            if let Some(Value::Object(content)) = fields.get_mut("content") {
                content.entry("variables").or_insert(json!({}));
            }
        }
        for (index, version) in self.versions().iter().enumerate() {
            body["variants"][index]["name"] = json!(version.name);
            body["variants"][index]["weight"] = json!(version.weight);
        }
        body
    }

    async fn save_source(
        &self,
        tx: &mut Tx,
        principal: &Principal,
        campaign: Uuid,
    ) -> Result<(Uuid, i32)> {
        let content = match &self.source {
            Source::Own(content) => content,
            Source::Saved(id, version) => {
                return sqlx::query_as(
                    "select t.id, v.version from email_templates t join template_versions v on v.template_id = t.id
                     where t.id = $1 and v.version = $2 and not t.archived",
                )
                .bind(id)
                .bind(version)
                .fetch_optional(&mut **tx)
                .await?
                .ok_or_else(|| {
                    ApiError::validation("Template version not found in this environment")
                });
            }
        };
        if principal.production {
            return Err(ApiError::forbidden(
                "validation_error",
                "Compose campaign content in Development and publish it to Production",
            ));
        }
        content.check_syntax()?;
        let tenant = principal.tenant;
        let (template, version): (Uuid, i32) = sqlx::query_as(
            "insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, $3, $4)
             on conflict (org_id, environment_id, identifier)
                do update set current_version = email_templates.current_version + 1, updated_at = now()
             returning id, current_version",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(&self.name)
        .bind(format!("campaign-{campaign}"))
        .fetch_one(&mut **tx)
        .await?;
        save_version(
            tx,
            principal,
            template,
            version,
            content,
            self.design.as_ref(),
        )
        .await?;
        audit::record(
            tx,
            principal,
            "template.campaign_version_created",
            template,
            json!({"version": version, "campaign_id": campaign}),
        )
        .await?;
        Ok((template, version))
    }
}

#[derive(Clone, Copy, Serialize, sqlx::FromRow)]
#[serde(into = "Option<FollowUp>")]
struct Followed {
    follow_up_of: Option<Uuid>,
    follow_up_when: Option<When>,
}

impl From<Followed> for Option<FollowUp> {
    fn from(followed: Followed) -> Self {
        Some(FollowUp {
            broadcast_id: followed.follow_up_of?,
            when: followed.follow_up_when?,
        })
    }
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    sender: String,
    template_id: Uuid,
    template_version: i32,
    list_id: Option<Uuid>,
    segment_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    rate_per_second: i32,
    status: String,
    scheduled_at: Option<DateTime<Utc>>,
    next_dispatch_at: Option<DateTime<Utc>>,
    started_at: Option<DateTime<Utc>>,
    finished_at: Option<DateTime<Utc>>,
    error: Option<String>,
    variants: Value,
    test_percent: Option<i32>,
    winner_metric: Option<String>,
    decide_after_seconds: Option<i32>,
    decide_at: Option<DateTime<Utc>>,
    winner: Option<i16>,
    utm: Option<Value>,
    #[sqlx(flatten)]
    follow_up: Followed,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Row {
    #[serde(flatten)]
    #[sqlx(flatten)]
    listed: Listed,
    creation_key: Option<String>,
    creation_hash: Option<String>,
    reply_to: Vec<String>,
    preview_text: Option<String>,
    audience_pending: bool,
    design: Option<Value>,
}

async fn count_results(app: &App, tenant: Tenant) -> Result<HashMap<Uuid, Value>> {
    let end = Instant::now() + COUNTING;
    let mut results = HashMap::new();
    let mut tx = app.tenant(tenant).await?;
    let started: Vec<Uuid> = sqlx::query_scalar(
        "select id from broadcasts where status <> 'draft' order by created_at desc, id desc limit $1",
    )
    .bind(COUNTED)
    .fetch_all(&mut *tx)
    .await?;
    for id in started {
        let left = end.saturating_duration_since(Instant::now()).as_millis();
        if left == 0 {
            break;
        }
        sqlx::query("select set_config('statement_timeout', $1, true)")
            .bind(format!("{left}ms"))
            .execute(&mut *tx)
            .await?;
        let counted: sqlx::Result<Value> = sqlx::query_scalar(
            "select json_build_object('recipients', count(*), 'pending', count(*) filter (where r.status = 'pending'),
                'failed', count(*) filter (where r.status = 'failed'), 'queued', count(*) filter (where r.status = 'queued'),
                'sent', count(m.sent_at),
                'delivered', count(*) filter (where mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)),
                'opened', count(m.opened_at), 'clicked', count(m.clicked_at))
             from broadcast_recipients r left join message_recipients m on m.org_id = r.org_id
                and m.environment_id = r.environment_id and m.message_id = r.message_id
             where r.broadcast_id = $1",
        )
        .bind(id)
        .fetch_one(&mut *tx)
        .await;
        match counted {
            Ok(counts) => results.insert(id, counts),
            Err(sqlx::Error::Database(error)) if error.code().as_deref() == Some(TIMED_OUT) => {
                break;
            }
            Err(error) => return Err(error.into()),
        };
    }
    Ok(results)
}

#[derive(Serialize)]
struct WithResults {
    #[serde(flatten)]
    row: Listed,
    results: Option<Value>,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<WithResults>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Listed> =
        sqlx::query_as("select * from broadcasts order by created_at desc, id desc limit $1")
            .bind(LISTED)
            .fetch_all(&mut *tx)
            .await?;
    tx.commit().await?;
    let mut results = count_results(&app, principal.tenant).await?;
    let with_results = |row: Listed| WithResults {
        results: results.remove(&row.id),
        row,
    };
    Ok(Json(rows.into_iter().map(with_results).collect()))
}

#[derive(Serialize)]
struct WithStats {
    #[serde(flatten)]
    row: Row,
    stats: Value,
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<WithStats>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = sqlx::query_as("select * from broadcasts where id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Broadcast"))?;
    let stats = sqlx::query_scalar(
        "select json_build_object(
            'recipients', (select coalesce(json_agg(json_build_object('status', status, 'count', count) order by status), '[]')
                from (select status, count(*) from broadcast_recipients where broadcast_id = $1 group by status) r),
            'messages', (select coalesce(json_agg(json_build_object('status', status, 'count', count) order by status), '[]')
                from (select status, count(*) from messages where broadcast_id = $1 group by status) m),
            'events', (select coalesce(json_agg(json_build_object('type', type, 'count', count) order by type), '[]')
                from (select e.type, count(distinct e.message_id) from delivery_events e
                    join messages m on m.id = e.message_id and m.org_id = e.org_id and m.environment_id = e.environment_id
                    where m.broadcast_id = $1 and coalesce(e.data->>'machine', e.data->>'automated', 'false') <> 'true' group by e.type) e))",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    Ok(Json(WithStats { row, stats }))
}

pub async fn check_audience(
    tx: &mut Tx,
    list: Option<Uuid>,
    segment: Option<Uuid>,
    topic: Option<Uuid>,
) -> Result<()> {
    let known: (bool, bool, bool) = sqlx::query_as(
        "select $1::uuid is null or exists(select 1 from contact_lists where id = $1),
            $2::uuid is null or exists(select 1 from audience_segments where id = $2),
            $3::uuid is null or exists(select 1 from audience_topics where id = $3)",
    )
    .bind(list)
    .bind(segment)
    .bind(topic)
    .fetch_one(&mut **tx)
    .await?;
    let missing = match known {
        (false, _, _) => "Contact list",
        (_, false, _) => "Segment",
        (_, _, false) => "Audience topic",
        _ => return Ok(()),
    };
    Err(ApiError::validation(format!(
        "{missing} not found in this environment"
    )))
}

pub fn header_key(headers: &HeaderMap) -> Result<Option<&str>> {
    let Some(key) = headers.get("idempotency-key") else {
        return Ok(None);
    };
    match key.to_str() {
        Ok(key)
            if (1..=200).contains(&key.len())
                && key.bytes().all(|byte| byte.is_ascii_graphic()) =>
        {
            Ok(Some(key))
        }
        _ => refuse(
            "The `Idempotency-Key` header must have 1 to 200 visible characters, without spaces.",
        ),
    }
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Row>)> {
    let key = header_key(&headers)?;
    if body.get("updated_at").is_some() {
        return refuse("A new campaign has no `updated_at`.");
    }
    let draft = Draft::read(parse_value(body.clone()).map_err(bad_request)?)?;
    let hash = key.map(|_| sha256_hex(plain::canonical(&draft.canonical(&body))));
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    if let Some(key) = key {
        let lock = format!(
            "{}/{}/campaign.create/{key}",
            tenant.org_id, tenant.environment_id
        );
        advisory_lock(&mut tx, &lock).await?;
        let previous: Option<Row> =
            sqlx::query_as("select * from broadcasts where creation_key = $1")
                .bind(key)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(previous) = previous {
            if previous.creation_hash != hash {
                return Err(ApiError::conflict(
                    "invalid_idempotent_request",
                    "Idempotency key was used with a different campaign",
                ));
            }
            return Ok((StatusCode::CREATED, Json(previous)));
        }
    }
    check_audience(&mut tx, draft.list_id, draft.segment_id, draft.topic_id).await?;
    let id = Uuid::new_v4();
    let (template, version) = draft.save_source(&mut tx, &principal, id).await?;
    draft.check_versions()?;
    let row = sqlx::query_as(
        "insert into broadcasts(id, org_id, environment_id, name, sender, template_id, template_version, list_id,
            segment_id, topic_id, rate_per_second, design, variants, test_percent, winner_metric, decide_after_seconds,
            creation_key, creation_hash, created_by, utm)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20) returning *",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&draft.name)
    .bind(&draft.sender)
    .bind(template)
    .bind(version)
    .bind(draft.list_id)
    .bind(draft.segment_id)
    .bind(draft.topic_id)
    .bind(draft.rate_per_second)
    .bind(draft.design.as_ref().map(Stored))
    .bind(Stored(draft.versions()))
    .bind(draft.test_percent)
    .bind(draft.winner_metric)
    .bind(draft.decide_after_seconds)
    .bind(key)
    .bind(&hash)
    .bind(principal.actor_id())
    .bind(draft.utm.as_ref().and_then(Option::as_ref).map(Stored))
    .fetch_one(&mut *tx)
    .await?;
    outbox::emit(&mut tx, tenant, "broadcast.created", json!({"id": id})).await?;
    audit::record(&mut tx, &principal, "broadcast.created", id, json!({})).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn change(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Input>,
) -> Result<Json<Row>> {
    let opened = body.updated_at;
    let draft = Draft::read(body)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let (status, updated_at): (String, DateTime<Utc>) =
        sqlx::query_as("select status, updated_at from broadcasts where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Broadcast"))?;
    if status != "draft" {
        return Err(ApiError::conflict(
            "validation_error",
            "Only drafts can be edited",
        ));
    }
    if opened.is_some_and(|opened| opened.timestamp_millis() != updated_at.timestamp_millis()) {
        return Err(ApiError::conflict(
            "validation_error",
            "Someone else changed this campaign after you opened it. Copy what you want to keep, then reload the page to get the latest version.",
        ));
    }
    check_audience(&mut tx, draft.list_id, draft.segment_id, draft.topic_id).await?;
    let (template, version) = draft.save_source(&mut tx, &principal, id).await?;
    draft.check_versions()?;
    let row = sqlx::query_as(
        "update broadcasts set name = $2, sender = $3, template_id = $4, template_version = $5, list_id = $6,
            segment_id = $7, topic_id = $8, rate_per_second = $9, design = $10, updated_at = now(),
            variants = case when $11 then $12 else variants end,
            test_percent = case when $11 then $13 else test_percent end,
            winner_metric = case when $11 then $14 else winner_metric end,
            decide_after_seconds = case when $11 then $15 else decide_after_seconds end,
            utm = case when $16 then $17 else utm end
         where id = $1 returning *",
    )
    .bind(id)
    .bind(&draft.name)
    .bind(&draft.sender)
    .bind(template)
    .bind(version)
    .bind(draft.list_id)
    .bind(draft.segment_id)
    .bind(draft.topic_id)
    .bind(draft.rate_per_second)
    .bind(draft.design.as_ref().map(Stored))
    .bind(draft.variants.is_some())
    .bind(Stored(draft.versions()))
    .bind(draft.test_percent)
    .bind(draft.winner_metric)
    .bind(draft.decide_after_seconds)
    .bind(draft.utm.is_some())
    .bind(draft.utm.as_ref().and_then(Option::as_ref).map(Stored))
    .fetch_one(&mut *tx)
    .await?;
    audit::record(&mut tx, &principal, "broadcast.updated", id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(row))
}

#[derive(Serialize, sqlx::FromRow)]
struct Sampled {
    id: Uuid,
    email: String,
    first_name: String,
    last_name: String,
}

#[derive(Serialize)]
struct Excluded {
    unsubscribed: i64,
    suppressed: i64,
    topic_opt_out: i64,
    deleted: i64,
}

#[derive(Serialize)]
pub struct Audience {
    pub total: i64,
    pub eligible: i64,
    excluded: Excluded,
    sample: Vec<Sampled>,
    snapshot: bool,
}

async fn select_people(
    tx: &mut Tx,
    broadcast: &Broadcast,
    snapshot: bool,
    start: &str,
) -> Result<QueryBuilder<sqlx::Postgres>> {
    let mut query = QueryBuilder::new(start);
    query.push(
        " from (select contacts.id, contacts.email, contacts.first_name, contacts.last_name,
            case when contacts.deleted_at is not null then 'deleted' when contacts.unsubscribed then 'unsubscribed'
                when exists(select 1 from suppressions s where s.org_id = contacts.org_id and s.address = contacts.email) then 'suppressed'
                when ",
    );
    query.push_bind(broadcast.topic_id);
    query.push(
        "::uuid is not null and not coalesce((select coalesce(p.enabled, t.default_opt_in) from audience_topics t
                    left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = contacts.id
                    where t.id = ",
    );
    query.push_bind(broadcast.topic_id);
    query.push("), false) then 'topic_opt_out' else 'eligible' end as reason from contacts where ");
    if snapshot {
        query.push("exists(select 1 from broadcast_recipients r where r.contact_id = contacts.id and r.broadcast_id = ");
        query.push_bind(broadcast.id);
        query.push(")");
    } else {
        query.push("contacts.deleted_at is null");
        if let Some(id) = broadcast.audience() {
            let segment = segments::lookup(tx, id)
                .await?
                .ok_or_else(|| ApiError::validation("Segment not found in this environment"))?;
            query.push(" and ");
            segment.push(&mut query)?;
        }
        push_follow_up(&mut query, broadcast.follow_up_of, broadcast.follow_up_when);
    }
    query.push(") people");
    Ok(query)
}

pub async fn summary(tx: &mut Tx, broadcast: &Broadcast, snapshot: bool) -> Result<Audience> {
    check_audience(
        tx,
        broadcast.list_id,
        broadcast.segment_id,
        broadcast.topic_id,
    )
    .await?;
    let mut query = select_people(tx, broadcast, snapshot, "select reason, count(*)").await?;
    let counts: HashMap<String, i64> = query
        .push(" group by reason")
        .build_query_as()
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .collect();
    let count = |reason: &str| counts.get(reason).copied().unwrap_or_default();
    let columns = "select id, email, first_name, last_name";
    let mut query = select_people(tx, broadcast, snapshot, columns).await?;
    let sample = query
        .push(" where reason = 'eligible' order by email, id limit ")
        .push_bind(SAMPLED)
        .build_query_as()
        .fetch_all(&mut **tx)
        .await?;
    Ok(Audience {
        total: counts.values().sum(),
        eligible: count("eligible"),
        excluded: Excluded {
            unsubscribed: count("unsubscribed"),
            suppressed: count("suppressed"),
            topic_opt_out: count("topic_opt_out"),
            deleted: count("deleted"),
        },
        sample,
        snapshot,
    })
}

async fn audience(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Audience>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let snapshot = broadcast.status != "draft" && !broadcast.audience_pending;
    Ok(Json(summary(&mut tx, &broadcast, snapshot).await?))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Schedule {
    #[serde(default, deserialize_with = "input::given")]
    scheduled_at: Option<String>,
    #[serde(default)]
    allow_blocked: bool,
}

async fn schedule_one(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Schedule>,
) -> Result<Response> {
    let wanted = body.scheduled_at.filter(|at| !at.is_empty());
    if wanted.as_ref().is_some_and(|at| plain::units(at) > 100) {
        return refuse("The `scheduled_at` can have at most 100 characters.");
    }
    check_links(&app)?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    advisory_lock(&mut tx, &format!("{id}/audience")).await?;
    let broadcast = Broadcast::lock(&mut tx, id).await?;
    if !["draft", "scheduled"].contains(&broadcast.status.as_str()) {
        return Err(ApiError::conflict(
            "validation_error",
            "Only draft or scheduled broadcasts can be scheduled",
        ));
    }
    if !has_link(&broadcast.html) {
        return Err(ApiError::validation(format!(
            "Broadcast HTML must include {LINK}"
        )));
    }
    for variant in broadcast.variants.iter() {
        if variant.html.as_ref().is_some_and(|html| !has_link(html)) {
            return Err(ApiError::validation(format!(
                "Version {} must include {LINK}",
                variant.name
            )));
        }
    }
    let sender = Mailbox::parse(&broadcast.sender)
        .map_err(|error| ApiError::validation(error.to_string()))?;
    let domain: Uuid = sqlx::query_scalar(
        "select id from domains where name = $1 and status = 'verified' and sending",
    )
    .bind(sender.domain())
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        ApiError::forbidden(
            "validation_error",
            format!("Sender domain {} is not verified", sender.domain()),
        )
        .code("domain_unverified")
    })?;
    principal.require_send(domain)?;
    let at = wanted
        .map(|at| {
            schedule::parse(&at, Utc::now())
                .ok_or_else(|| ApiError::validation(schedule::REQUIREMENT))
        })
        .transpose()?;
    check_audience(
        &mut tx,
        broadcast.list_id,
        broadcast.segment_id,
        broadcast.topic_id,
    )
    .await?;
    if !body.allow_blocked
        && let Some(refusal) = examine(&app, &mut tx, &principal, broadcast.clone())
            .await?
            .refusal()
    {
        return Ok((StatusCode::CONFLICT, Json(refusal)).into_response());
    }
    sqlx::query("delete from broadcast_recipients where broadcast_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    crate::broadcasts::snapshot(&mut tx, tenant, &broadcast).await?;
    let due: DateTime<Utc> = sqlx::query_scalar(
        "update broadcasts set status = 'scheduled', scheduled_at = coalesce($2, now()),
            next_dispatch_at = coalesce($2, now()), audience_pending = false, error = null, updated_at = now()
         where id = $1 returning scheduled_at",
    )
    .bind(id)
    .bind(at)
    .fetch_one(&mut *tx)
    .await?;
    outbox::emit(
        &mut tx,
        tenant,
        "broadcast.scheduled",
        json!({"id": id, "scheduled_at": due}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "scheduled", "scheduled_at": due})),
    )
        .into_response())
}

async fn cancel(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<(StatusCode, Json<Value>)> {
    let mut tx = app.tenant(principal.tenant).await?;
    lock_policy(&mut tx, principal.tenant).await?;
    let status = Broadcast::lock(&mut tx, id).await?.status;
    if status == "sent" {
        return Err(ApiError::conflict(
            "validation_error",
            "Broadcast submission has completed",
        ));
    }
    let messages = stop(&mut tx, &principal, id).await?;
    if status != "canceled" {
        outbox::emit(
            &mut tx,
            principal.tenant,
            "broadcast.canceled",
            json!({"id": id}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "status": "canceled", "canceled_messages": messages})),
    ))
}

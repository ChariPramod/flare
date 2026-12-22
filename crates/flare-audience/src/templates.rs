mod campaign;
pub mod inspect;
mod list;
mod trial;
mod usage;

pub use campaign::remove_unused;

use crate::{audit, authors::Authors, input};
use anyhow::Context;
use axum::{
    Json, Router,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Params, Principal, Result,
    crypto::sha256_hex,
    db::Tx,
    error::violates,
    idempotency::{self, Request},
    page::PageQuery,
};
use flare_delivery::submit::render_parts;
use flare_mail::template;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::{QueryBuilder, types::Json as Stored};
use std::collections::{BTreeSet, HashSet};
use tokio::task::spawn_blocking;
use uuid::Uuid;

macro_rules! hidden {
    () => {
        "'^campaign-[0-9a-f-]{36}$'"
    };
}
pub(crate) use hidden;

const MAX_VARIABLES: usize = 50;
const MAX_NOTE: usize = 200;
pub const MAX_SUBJECT: usize = 998;
pub const MAX_HTML: usize = template::MAX_SOURCE;
pub const MAX_TEXT: usize = template::MAX_SOURCE;
pub const UNSUBSCRIBE_URLS: [&str; 3] = [
    "FLARE_UNSUBSCRIBE_URL",
    "RESEND_UNSUBSCRIBE_URL",
    "UNSUBSCRIBE_URL",
];
const RESERVED: &[&str] = &[
    "FIRST_NAME",
    "LAST_NAME",
    "EMAIL",
    "UNSUBSCRIBE_URL",
    "contact",
    "this",
];

pub fn router() -> Router<App> {
    Router::new()
        .route("/templates", get(list::list).post(create))
        .route(
            "/templates/{template}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/templates/{template}/publish", post(publish))
        .route("/templates/{template}/duplicate", post(duplicate))
        .route("/templates/{template}/unarchive", post(unarchive))
        .route("/templates/{template}/usage", get(usage::usage))
        .route("/templates/{template}/test", post(trial::send))
        .route("/templates/{template}/preview", post(preview))
        .route("/templates/{template}/render", post(inspect::render))
        .route("/templates/{template}/variables", get(inspect::variables))
        .route("/templates/{template}/versions", get(versions))
        .route(
            "/templates/{template}/versions/{version}/diff/{other}",
            get(inspect::diff),
        )
        .route(
            "/templates/{template}/versions/{version}/restore",
            post(restore),
        )
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    String,
    Number,
    Boolean,
    Object,
    List,
}

impl Kind {
    fn of(value: &Value) -> Self {
        match value {
            Value::Number(_) => Self::Number,
            Value::Bool(_) => Self::Boolean,
            Value::Object(_) => Self::Object,
            Value::Array(_) => Self::List,
            Value::String(_) | Value::Null => Self::String,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Variable {
    id: Uuid,
    key: String,
    r#type: Kind,
    fallback_value: Value,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl Variable {
    fn json(&self) -> Value {
        let fallback = match &self.fallback_value {
            Value::Null => Value::Null,
            Value::String(text) => text.clone().into(),
            other => other.to_string().into(),
        };
        json!({
            "id": self.id, "key": self.key, "type": self.r#type, "fallback_value": fallback,
            "created_at": self.created_at, "updated_at": self.updated_at,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Content {
    id: Uuid,
    subject: Option<String>,
    html: String,
    text: Option<String>,
    from: Option<String>,
    reply_to: Vec<String>,
    variables: Vec<Variable>,
}

impl Content {
    fn fallbacks(&self) -> Map<String, Value> {
        self.variables
            .iter()
            .map(|variable| (variable.key.clone(), variable.fallback_value.clone()))
            .collect()
    }

    fn parts(&self) -> Parts<'_> {
        [
            ("subject", self.subject.as_deref().unwrap_or_default()),
            ("html", self.html.as_str()),
            ("text", self.text.as_deref().unwrap_or_default()),
        ]
    }
}

pub type Parts<'a> = [(&'static str, &'a str); 3];

pub fn used(parts: Parts<'_>) -> Result<BTreeSet<String>> {
    let mut used = BTreeSet::new();
    for (part, source) in parts {
        used.extend(variables_in(part, source)?);
    }
    Ok(used)
}

pub fn variables_in(part: &str, source: &str) -> Result<Vec<String>> {
    template::variables(source)
        .map_err(|error| ApiError::validation(format!("The `{part}` cannot be used: {error}")))
}

#[derive(sqlx::FromRow)]
struct VersionRow {
    id: Uuid,
    subject: String,
    html: String,
    text_body: Option<String>,
    variables: Value,
    definitions: Stored<Vec<Variable>>,
    sender: Option<String>,
    reply_to: Vec<String>,
    created_at: DateTime<Utc>,
}

impl VersionRow {
    async fn find(tx: &mut Tx, template: Uuid, version: i32) -> Result<Option<Self>> {
        Ok(sqlx::query_as(
            "select id, subject, html, text_body, variables, definitions, sender, reply_to, created_at
             from template_versions where template_id = $1 and version = $2",
        )
        .bind(template)
        .bind(version)
        .fetch_optional(&mut **tx)
        .await?)
    }

    fn content(self) -> Content {
        let variables = if self.definitions.0.is_empty() {
            self.variables
                .as_object()
                .into_iter()
                .flatten()
                .map(|(key, value)| Variable {
                    id: derived_id(self.id, key),
                    key: key.clone(),
                    r#type: Kind::of(value),
                    fallback_value: value.clone(),
                    created_at: self.created_at,
                    updated_at: self.created_at,
                })
                .collect()
        } else {
            self.definitions.0
        };
        Content {
            id: self.id,
            subject: Some(self.subject).filter(|subject| !subject.is_empty()),
            html: self.html,
            text: self.text_body,
            from: self.sender,
            reply_to: self.reply_to,
            variables,
        }
    }
}

fn derived_id(version: Uuid, key: &str) -> Uuid {
    Uuid::parse_str(&sha256_hex(format!("{version}:{key}"))[..32]).unwrap_or_default()
}

#[derive(sqlx::FromRow)]
struct Template {
    id: Uuid,
    name: String,
    identifier: String,
    former_identifier: Option<String>,
    archived: bool,
    current_version: i32,
    draft: Option<Stored<Content>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
    published_at: Option<DateTime<Utc>>,
}

const TEMPLATES: &str = concat!(
    "select id, name, identifier, former_identifier, archived, current_version, draft, created_at, updated_at,
        (select v.created_at from template_versions v
            where v.template_id = email_templates.id and v.version = email_templates.current_version) as published_at
     from email_templates where identifier !~ ",
    hidden!()
);

impl Template {
    fn alias(&self) -> Option<&str> {
        if self.archived {
            return self.former_identifier.as_deref();
        }
        Some(self.identifier.as_str()).filter(|alias| *alias != generated_identifier(self.id))
    }

    fn summary(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "alias": self.alias(),
            "status": if self.current_version > 0 { "published" } else { "draft" },
            "published_at": self.published_at,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        })
    }

    async fn content(&self, tx: &mut Tx) -> Result<Content> {
        if let Some(draft) = &self.draft {
            return Ok(draft.0.clone());
        }
        VersionRow::find(tx, self.id, self.current_version)
            .await?
            .map(VersionRow::content)
            .ok_or_else(|| ApiError::not_found("Template version"))
    }
}

fn generated_identifier(id: Uuid) -> String {
    format!("tpl-{id}")
}

async fn find(tx: &mut Tx, reference: &str) -> Result<Template> {
    load(tx, reference, " and not archived").await
}

async fn lock(tx: &mut Tx, reference: &str) -> Result<Template> {
    load(tx, reference, " and not archived for update").await
}

async fn load(tx: &mut Tx, reference: &str, rest: &str) -> Result<Template> {
    let mut query = QueryBuilder::new(TEMPLATES);
    match reference.parse::<Uuid>() {
        Ok(id) => query.push(" and id = ").push_bind(id),
        Err(_) => query
            .push(" and identifier = ")
            .push_bind(reference.to_owned()),
    };
    query.push(rest);
    query
        .build_query_as()
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Template"))
}

fn alias(value: &str) -> Result<String> {
    let valid = value.len() <= 100
        && value.starts_with(|first: char| first.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        && value.parse::<Uuid>().is_err()
        && !value.starts_with("tpl-")
        && !value.starts_with("campaign-");
    if valid {
        Ok(value.to_owned())
    } else {
        Err(ApiError::validation(
            "The `alias` can have up to 100 letters, digits, dots, underscores and hyphens, and starts with a letter or a digit.",
        ))
    }
}

fn taken_alias(error: sqlx::Error) -> ApiError {
    if violates(
        &error,
        "email_templates_org_id_environment_id_identifier_key",
    ) {
        ApiError::conflict(
            "validation_error",
            "Another template already uses this alias.",
        )
    } else {
        error.into()
    }
}

#[derive(Deserialize)]
struct VariableInput {
    key: String,
    r#type: Kind,
    #[serde(default)]
    fallback_value: Value,
}

fn define(inputs: Vec<VariableInput>, before: &[Variable]) -> Result<Vec<Variable>> {
    if inputs.len() > MAX_VARIABLES {
        return Err(ApiError::validation(format!(
            "A template can have at most {MAX_VARIABLES} variables."
        )));
    }
    let now = Utc::now();
    let mut keys = HashSet::new();
    inputs
        .into_iter()
        .map(|input| {
            let key = input.key;
            let named = key.len() <= 64
                && key.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
                && key.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
            if !named {
                return Err(ApiError::validation(format!(
                    "`{key:.80}` cannot be a variable key. Use up to 64 letters, digits and underscores."
                )));
            }
            if RESERVED.contains(&key.as_str()) {
                return Err(ApiError::validation(format!("The variable key `{key}` is reserved.")));
            }
            if !keys.insert(key.clone()) {
                return Err(ApiError::validation(format!("The variable `{key}` is listed twice.")));
            }
            if !input.fallback_value.is_null() && Kind::of(&input.fallback_value) != input.r#type {
                return Err(ApiError::validation(format!(
                    "The `fallback_value` of `{key}` does not match its type."
                )));
            }
            let old = before.iter().find(|variable| variable.key == key);
            Ok(Variable {
                id: old.map_or_else(Uuid::new_v4, |old| old.id),
                created_at: old.map_or(now, |old| old.created_at),
                updated_at: now,
                r#type: input.r#type,
                fallback_value: input.fallback_value,
                key,
            })
        })
        .collect()
}

#[derive(Deserialize)]
struct Input {
    name: Option<String>,
    #[serde(default, deserialize_with = "input::nullable")]
    alias: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    from: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::nullable")]
    subject: Option<Option<String>>,
    #[serde(default, deserialize_with = "input::addresses")]
    reply_to: Option<Vec<String>>,
    html: Option<String>,
    #[serde(default, deserialize_with = "input::nullable")]
    text: Option<Option<String>>,
    variables: Option<Vec<VariableInput>>,
}

pub fn check_size(field: &str, source: &str, max: usize) -> Result<()> {
    if source.len() > max {
        return Err(ApiError::validation(format!(
            "The `{field}` can have at most {max} bytes."
        )));
    }
    if source.contains('\0') {
        return Err(ApiError::validation(format!(
            "The `{field}` cannot contain null characters."
        )));
    }
    Ok(())
}

impl Input {
    fn changes_content(&self) -> bool {
        self.from.is_some()
            || self.subject.is_some()
            || self.reply_to.is_some()
            || self.html.is_some()
            || self.text.is_some()
            || self.variables.is_some()
    }

    fn apply(self, content: &mut Content) -> Result<()> {
        if let Some(from) = self.from {
            if let Some(from) = &from {
                input::mailbox("from", from)?;
            }
            content.from = from;
        }
        if let Some(subject) = self.subject {
            content.subject = subject
                .map(|subject| input::text("subject", &subject, MAX_SUBJECT))
                .transpose()?;
        }
        if let Some(reply_to) = self.reply_to {
            input::mailboxes("reply_to", &reply_to, 50)?;
            content.reply_to = reply_to;
        }
        if let Some(html) = self.html {
            check_size("html", &html, MAX_HTML)?;
            content.html = html;
        }
        if let Some(text) = self.text {
            check_size("text", text.as_deref().unwrap_or_default(), MAX_TEXT)?;
            content.text = text;
        }
        if let Some(variables) = self.variables {
            content.variables = define(variables, &content.variables)?;
        }
        used(content.parts())?;
        Ok(())
    }
}

async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    name: &str,
    alias: Option<String>,
    content: &Content,
) -> Result<Uuid> {
    let id = Uuid::new_v4();
    sqlx::query(
        "insert into email_templates(id, org_id, environment_id, name, identifier, current_version, draft)
         values ($1, $2, $3, $4, $5, 0, $6)",
    )
    .bind(id)
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(name)
    .bind(alias.unwrap_or_else(|| generated_identifier(id)))
    .bind(Stored(content))
    .execute(&mut **tx)
    .await
    .map_err(taken_alias)?;
    audit::record(tx, principal, "template.created", id, json!({"name": name})).await?;
    Ok(id)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Input>,
) -> Result<(StatusCode, Json<Value>)> {
    let name = body
        .name
        .as_deref()
        .ok_or_else(|| ApiError::missing_field("name"))?;
    let name = input::required_text("name", name, 200)?;
    if body.html.is_none() {
        return Err(ApiError::missing_field("html"));
    }
    let alias = body
        .alias
        .clone()
        .flatten()
        .as_deref()
        .map(alias)
        .transpose()?;
    let mut content = Content {
        id: Uuid::new_v4(),
        subject: None,
        html: String::new(),
        text: None,
        from: None,
        reply_to: Vec::new(),
        variables: Vec::new(),
    };
    body.apply(&mut content)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id = insert(&mut tx, &principal, &name, alias, &content).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "template", "id": id})),
    ))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let content = template.content(&mut tx).await?;
    let mut value = template.summary();
    let details = json!({
        "object": "template",
        "current_version_id": content.id,
        "from": content.from,
        "subject": content.subject,
        "reply_to": Some(&content.reply_to).filter(|list| !list.is_empty()),
        "html": content.html,
        "text": content.text,
        "variables": content.variables.iter().map(Variable::json).collect::<Vec<_>>(),
        "has_unpublished_versions": template.draft.is_some(),
    });
    if let (Value::Object(value), Value::Object(details)) = (&mut value, details) {
        value.extend(details);
    }
    Ok(Json(value))
}

async fn save_draft(tx: &mut Tx, id: Uuid, content: &Content) -> Result<()> {
    sqlx::query("update email_templates set draft = $2, updated_at = now() where id = $1")
        .bind(id)
        .bind(Stored(content))
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Body(body): Body<Input>,
) -> Result<Json<Value>> {
    let name = body
        .name
        .as_deref()
        .map(|name| input::required_text("name", name, 200))
        .transpose()?;
    let alias = match &body.alias {
        Some(Some(value)) => Some(Some(alias(value)?)),
        Some(None) => Some(None),
        None => None,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let template = lock(&mut tx, &template).await?;
    let identifier = alias.map(|alias| alias.unwrap_or_else(|| generated_identifier(template.id)));
    sqlx::query(
        "update email_templates set name = coalesce($2, name), identifier = coalesce($3, identifier),
            updated_at = now() where id = $1",
    )
    .bind(template.id)
    .bind(name)
    .bind(identifier)
    .execute(&mut *tx)
    .await
    .map_err(taken_alias)?;
    if body.changes_content() {
        let mut content = template.content(&mut tx).await?;
        if template.draft.is_none() {
            content.id = Uuid::new_v4();
        }
        body.apply(&mut content)?;
        save_draft(&mut tx, template.id, &content).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "template", "id": template.id})))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = lock(&mut tx, &template).await?;
    usage::Uses::require_none_active(&mut tx, &template).await?;
    sqlx::query(
        "update email_templates set archived = true, former_identifier = $2, identifier = 'deleted-' || id,
            updated_at = now() where id = $1",
    )
    .bind(template.id)
    .bind(template.alias())
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "template.deleted",
        template.id,
        json!({"name": template.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "template", "id": template.id, "deleted": true}),
    ))
}

async fn unarchive(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = load(&mut tx, &template, " for update").await?;
    let mut alias = template.alias().map(str::to_owned);
    if template.archived {
        let taken: bool = sqlx::query_scalar(
            "select exists(select 1 from email_templates where identifier = $1)",
        )
        .bind(&alias)
        .fetch_one(&mut *tx)
        .await?;
        alias = alias.filter(|_| !taken);
        sqlx::query(
            "update email_templates set archived = false, former_identifier = null, identifier = $2, updated_at = now()
             where id = $1",
        )
        .bind(template.id)
        .bind(alias.clone().unwrap_or_else(|| generated_identifier(template.id)))
        .execute(&mut *tx)
        .await
        .map_err(taken_alias)?;
        let metadata = json!({"name": template.name});
        audit::record(
            &mut tx,
            &principal,
            "template.unarchived",
            template.id,
            metadata,
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(
        json!({"object": "template", "id": template.id, "alias": alias}),
    ))
}

#[derive(Deserialize)]
struct Publish {
    note: Option<String>,
}

async fn publish(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Body(body): Body<Publish>,
) -> Result<Json<Value>> {
    let note = input::text("note", body.note.as_deref().unwrap_or_default(), MAX_NOTE)?;
    let note = Some(note).filter(|note| !note.is_empty());
    let mut tx = app.tenant(principal.tenant).await?;
    let template = lock(&mut tx, &template).await?;
    if note.is_some() && template.draft.is_none() {
        return Err(ApiError::validation(
            "There is nothing new to publish, so there is no version to keep the `note` with.",
        ));
    }
    if let Some(Stored(content)) = &template.draft {
        let version: i32 = sqlx::query_scalar(
            "insert into template_versions(org_id, environment_id, template_id, version, id, subject, html,
                text_body, variables, definitions, sender, reply_to, created_by, note)
             values ($1, $2, $3, (select coalesce(max(version), 0) + 1 from template_versions where template_id = $3),
                $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             returning version",
        )
        .bind(principal.tenant.org_id)
        .bind(principal.tenant.environment_id)
        .bind(template.id)
        .bind(content.id)
        .bind(content.subject.as_deref().unwrap_or_default())
        .bind(&content.html)
        .bind(&content.text)
        .bind(Value::Object(content.fallbacks()))
        .bind(Stored(&content.variables))
        .bind(&content.from)
        .bind(&content.reply_to)
        .bind(principal.actor_id())
        .bind(note)
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query(
            "update email_templates set current_version = $2, draft = null, updated_at = now() where id = $1",
        )
        .bind(template.id)
        .bind(version)
        .execute(&mut *tx)
        .await?;
        audit::record(
            &mut tx,
            &principal,
            "template.version_created",
            template.id,
            json!({"version": version}),
        )
        .await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "template", "id": template.id})))
}

async fn duplicate(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    headers: HeaderMap,
) -> Result<Response> {
    let operation = "templates.duplicate";
    let request = json!({"template": template});
    let claim = match idempotency::begin(&app, &principal, &headers, operation, &request).await? {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let mut content = template.content(&mut tx).await?;
    content.id = Uuid::new_v4();
    let name: String = template.name.chars().take(190).collect();
    let id = insert(
        &mut tx,
        &principal,
        &format!("{name} (copy)"),
        None,
        &content,
    )
    .await?;
    let body = json!({"object": "template", "id": id});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &body).await?;
    tx.commit().await?;
    Ok(Json(body).into_response())
}

async fn content_of(tx: &mut Tx, template: &Template, version: Option<i32>) -> Result<Content> {
    match version {
        Some(version) => VersionRow::find(tx, template.id, version)
            .await?
            .map(VersionRow::content)
            .ok_or_else(|| ApiError::not_found("Template version")),
        None => template.content(tx).await,
    }
}

#[derive(Deserialize)]
struct Preview {
    #[serde(default)]
    variables: Map<String, Value>,
    version: Option<i32>,
}

async fn preview(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Body(body): Body<Preview>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let content = content_of(&mut tx, &template, body.version).await?;
    drop(tx);
    let used = used(content.parts())?;
    let mut variables = content.fallbacks();
    variables.extend(body.variables);
    let missing: Vec<&String> = used
        .iter()
        .filter(|name| {
            let root = name.split('.').next().unwrap_or(name);
            variables.get(root).is_none_or(Value::is_null)
        })
        .collect();
    let missing = json!(missing);
    let (subject, html, text) = spawn_blocking(move || {
        render_parts(
            content.subject.as_deref().unwrap_or_default(),
            &content.html,
            content.text.as_deref(),
            &variables,
        )
    })
    .await
    .context("rendering stopped")??;
    Ok(Json(json!({
        "object": "template_preview",
        "subject": subject,
        "html": html,
        "text": text,
        "variables": used,
        "missing_variables": missing,
    })))
}

#[derive(sqlx::FromRow)]
struct Listed {
    id: Uuid,
    version: i32,
    subject: String,
    note: Option<String>,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
}

async fn versions(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let mut query = QueryBuilder::new(
        "select id, version, subject, note, created_by, created_at from template_versions where template_id = ",
    );
    query.push_bind(template.id);
    page.push(&mut query, "template_versions");
    let rows: Vec<Listed> = query.build_query_as().fetch_all(&mut *tx).await?;
    let ids = rows
        .iter()
        .filter_map(|version| version.created_by)
        .collect();
    let authors = Authors::load(&app, tx, ids).await?;
    Ok(Json(page.finish(rows).map(|version| {
        json!({
            "id": version.id,
            "version": version.version,
            "subject": version.subject,
            "current": version.version == template.current_version,
            "note": version.note,
            "created_by": authors.json(version.created_by),
            "created_at": version.created_at,
        })
    })))
}

async fn restore(
    State(app): State<App>,
    principal: Principal,
    Path((template, version)): Path<(String, i32)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = lock(&mut tx, &template).await?;
    let mut content = VersionRow::find(&mut tx, template.id, version)
        .await?
        .map(VersionRow::content)
        .ok_or_else(|| ApiError::not_found("Template version"))?;
    content.id = Uuid::new_v4();
    save_draft(&mut tx, template.id, &content).await?;
    audit::record(
        &mut tx,
        &principal,
        "template.version_restored",
        template.id,
        json!({"version": version}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "template", "id": template.id})))
}

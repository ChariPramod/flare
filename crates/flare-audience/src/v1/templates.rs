use super::{is_identifier, name, plain, refuse};
use crate::{
    audit,
    broadcasts::recipient_values,
    input,
    properties::{Definitions, is_key, is_scalar},
    templates::{Parts, hidden, inspect, used},
};
use anyhow::Context;
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    v1::{Body, Id, Params},
};
use flare_delivery::submit::render_parts;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use tokio::task::spawn_blocking;
use uuid::Uuid;

const MAX_SUBJECT: usize = 998;
const MAX_SOURCE: usize = 500_000;
const MAX_DESIGN: usize = 256 * 1024;
const MAX_NAMED: usize = 50;
const PREVIEW_LINK: &str = "https://example.test/preferences/preview";

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/templates", get(list).post(create))
        .route("/v1/templates/{id}", get(retrieve))
        .route("/v1/templates/{id}/versions", post(add))
        .route("/v1/templates/{id}/preview", post(preview))
        .route("/v1/template-preview", post(preview_draft))
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Content {
    pub subject: String,
    pub html: String,
    #[serde(default, deserialize_with = "input::given")]
    pub text: Option<String>,
    #[serde(default)]
    pub variables: Map<String, Value>,
}

pub fn check_subject(field: &str, subject: &str) -> Result<()> {
    if subject.is_empty()
        || plain::units(subject) > MAX_SUBJECT
        || subject.contains(['\r', '\n', '\0'])
    {
        return refuse(format!(
            "The `{field}` must be one line of 1 to {MAX_SUBJECT} characters."
        ));
    }
    Ok(())
}

pub fn check_source(field: &str, source: &str, least: usize) -> Result<()> {
    if !(least..=MAX_SOURCE).contains(&plain::units(source)) || source.contains('\0') {
        return refuse(format!(
            "The `{field}` must have {least} to {MAX_SOURCE} characters, without null characters."
        ));
    }
    Ok(())
}

pub fn check_design(design: Option<&Map<String, Value>>) -> Result<()> {
    let size = design.map_or(0, |design| json!(design).to_string().len());
    if size > MAX_DESIGN {
        return refuse("The saved design must be at most 256 KB");
    }
    Ok(())
}

impl Content {
    pub fn check(&self) -> Result<()> {
        check_subject("subject", &self.subject)?;
        check_source("html", &self.html, 1)?;
        check_source("text", self.text.as_deref().unwrap_or_default(), 0)?;
        match self
            .variables
            .iter()
            .find(|(key, value)| !is_key(key) || !is_scalar(value))
        {
            Some((key, _)) => refuse(format!(
                "Invalid `variables.{key:.80}`: use up to 64 letters, digits and underscores for the name, and a text of at most 4000 characters, a number, true, false or null."
            )),
            None => Ok(()),
        }
    }

    fn parts(&self) -> Parts<'_> {
        [
            ("subject", &self.subject),
            ("html", &self.html),
            ("text", self.text.as_deref().unwrap_or_default()),
        ]
    }

    pub fn check_syntax(&self) -> Result<()> {
        used(self.parts()).map(drop)
    }

    pub async fn preview(self, values: Map<String, Value>) -> Result<Preview> {
        spawn_blocking(move || self.preview_now(values))
            .await
            .context("rendering stopped")?
    }

    fn preview_now(&self, mut values: Map<String, Value>) -> Result<Preview> {
        let (subject, html, text) =
            render_parts(&self.subject, &self.html, self.text.as_deref(), &values)?;
        values.retain(|_, value| value.as_str().is_none_or(|text| !text.trim().is_empty()));
        let missing: BTreeSet<String> = inspect::missing(self.parts(), &values)?
            .into_iter()
            .map(|missing| missing.name)
            .collect();
        Ok(Preview {
            subject,
            html,
            text,
            missing_variable_count: missing.len(),
            missing_variables: missing.into_iter().take(MAX_NAMED).collect(),
        })
    }
}

#[derive(Serialize)]
pub struct Preview {
    pub subject: String,
    pub html: String,
    pub text: Option<String>,
    missing_variables: Vec<String>,
    pub missing_variable_count: usize,
}

#[derive(Serialize, sqlx::FromRow)]
struct Row {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    name: String,
    identifier: String,
    current_version: i32,
    archived: bool,
    draft: Option<Value>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

fn require_development(principal: &Principal) -> Result<()> {
    if principal.production {
        return Err(ApiError::forbidden(
            "validation_error",
            "Edit templates in Development and publish to Production",
        ));
    }
    Ok(())
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Row>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(concat!(
        "select * from email_templates where not archived and identifier !~ ",
        hidden!(),
        " order by updated_at desc"
    ))
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

pub async fn save_version(
    tx: &mut Tx,
    principal: &Principal,
    template: Uuid,
    version: i32,
    content: &Content,
    design: Option<&Map<String, Value>>,
) -> Result<()> {
    sqlx::query(
        "insert into template_versions(org_id, environment_id, template_id, version, subject, html, text_body, variables, design, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(template)
    .bind(version)
    .bind(&content.subject)
    .bind(&content.html)
    .bind(&content.text)
    .bind(json!(content.variables))
    .bind(design.map(|design| json!(design)))
    .bind(principal.actor_id())
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
    identifier: String,
    content: Content,
    #[serde(default)]
    design: Option<Map<String, Value>>,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    body: Result<Body<Create>>,
) -> Result<(StatusCode, Json<Row>)> {
    require_development(&principal)?;
    let Body(body) = body?;
    let name = name(&body.name)?;
    if !is_identifier(&body.identifier) {
        return refuse(
            "The `identifier` must have 2 to 100 lowercase letters, digits, `-` or `_`, and start with a letter.",
        );
    }
    body.content.check()?;
    check_design(body.design.as_ref())?;
    body.content.check_syntax()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let row: Row = sqlx::query_as(
        "insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, $3, $4)
         on conflict (org_id, environment_id, identifier) do nothing returning *",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(name)
    .bind(&body.identifier)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        ApiError::conflict(
            "validation_error",
            "A template with this identifier already exists. Choose another.",
        )
    })?;
    save_version(
        &mut tx,
        &principal,
        row.id,
        1,
        &body.content,
        body.design.as_ref(),
    )
    .await?;
    audit::record(&mut tx, &principal, "template.created", row.id, json!({})).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Version {
    version: i32,
    created_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Detail {
    #[serde(flatten)]
    #[sqlx(flatten)]
    row: Row,
    version: i32,
    subject: String,
    html: String,
    text_body: Option<String>,
    variables: Value,
    design: Option<Value>,
    #[sqlx(skip)]
    versions: Vec<Version>,
}

async fn find(tx: &mut Tx, id: Uuid, version: Option<i32>) -> Result<Detail> {
    sqlx::query_as(
        "select t.*, v.version, v.subject, v.html, v.text_body, v.variables, v.design
         from email_templates t join template_versions v on v.template_id = t.id
            and v.version = coalesce($2, t.current_version)
         where t.id = $1",
    )
    .bind(id)
    .bind(version)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Template"))
}

fn check_version(version: Option<i32>) -> Result<Option<i32>> {
    if version.is_some_and(|version| version < 1) {
        return refuse("The `version` must be a positive whole number.");
    }
    Ok(version)
}

#[derive(Deserialize)]
struct Selected {
    version: Option<String>,
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(query): Params<Selected>,
) -> Result<Json<Detail>> {
    let version = match query.version.filter(|version| !version.is_empty()) {
        Some(version) => check_version(Some(version.trim().parse().unwrap_or(0)))?,
        None => None,
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let mut template = find(&mut tx, id, version).await?;
    template.versions = sqlx::query_as(
        "select version, created_at from template_versions where template_id = $1 order by version desc",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(template))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Add {
    subject: String,
    html: String,
    #[serde(default, deserialize_with = "input::given")]
    text: Option<String>,
    #[serde(default)]
    variables: Map<String, Value>,
    #[serde(default)]
    design: Option<Map<String, Value>>,
}

async fn add(
    State(app): State<App>,
    principal: Principal,
    id: Result<Id>,
    body: Result<Body<Add>>,
) -> Result<(StatusCode, Json<Value>)> {
    require_development(&principal)?;
    let (Id(id), Body(body)) = (id?, body?);
    let content = Content {
        subject: body.subject,
        html: body.html,
        text: body.text,
        variables: body.variables,
    };
    content.check()?;
    check_design(body.design.as_ref())?;
    content.check_syntax()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let version: i32 = sqlx::query_scalar(
        "update email_templates set current_version = current_version + 1, updated_at = now()
         where id = $1 and not archived returning current_version",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Template"))?;
    save_version(
        &mut tx,
        &principal,
        id,
        version,
        &content,
        body.design.as_ref(),
    )
    .await?;
    audit::record(
        &mut tx,
        &principal,
        "template.version_created",
        id,
        json!({"version": version}),
    )
    .await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"id": id, "version": version})),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sample {
    #[serde(default, deserialize_with = "input::given")]
    version: Option<i32>,
    #[serde(default)]
    variables: Map<String, Value>,
}

async fn preview(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Sample>,
) -> Result<(StatusCode, Json<Value>)> {
    let version = check_version(body.version)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, id, version).await?;
    tx.commit().await?;
    let mut values = template.variables.as_object().cloned().unwrap_or_default();
    values.extend(body.variables);
    let content = Content {
        subject: template.subject,
        html: template.html,
        text: template.text_body,
        variables: Map::new(),
    };
    let shown = content.preview(values).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "subject": shown.subject,
            "html": shown.html,
            "text": shown.text.unwrap_or_default(),
        })),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Draft {
    content: Content,
    #[serde(default)]
    variables: Map<String, Value>,
    #[serde(default, deserialize_with = "input::given")]
    contact_id: Option<Uuid>,
}

async fn preview_draft(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Draft>,
) -> Result<(StatusCode, Json<Preview>)> {
    body.content.check()?;
    if body.contact_id.is_some() && !body.variables.is_empty() {
        return refuse("Choose a contact or sample variables, not both");
    }
    let mut values = body.content.variables.clone();
    values.extend(body.variables);
    if let Some(id) = body.contact_id {
        let mut tx = app.tenant(principal.tenant).await?;
        let person = sqlx::query_as(
            "select id as contact_id, email, first_name, last_name, properties, null::smallint as variant
             from contacts where id = $1 and deleted_at is null",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Preview contact").hint("Choose a contact of this environment."))?;
        let definitions = Definitions::load(&mut tx).await?;
        values = recipient_values(&values, definitions.fallbacks(), &person, PREVIEW_LINK);
    }
    let preview = body.content.preview(values).await?;
    Ok((StatusCode::CREATED, Json(preview)))
}

use super::{is_identifier, plain, refuse};
use crate::audit;
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
};
use chrono::{DateTime, Utc};
use flare_core::{
    Action, ApiError, App, Principal, Result,
    db::Tx,
    error::violates,
    extract::parse_value,
    v1::{Body, bad_request},
};
use flare_notify::{BASE_LOCALE, Entries, Workflow, compile, dictionary};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::LazyLock;
use uuid::Uuid;

const BODY: &str = "{{{body}}}";
const MAX_NAME: usize = 120;
const MAX_HTML: usize = 500_000;
const MAX_KEYS: usize = 1000;
const MAX_KEY: usize = 100;
const MAX_ENTRY: usize = 10_000;
const MAX_DICTIONARY: usize = 262_144;

static TRANSLATION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{\s*t\.[a-z][a-z0-9_]*\s*\}\}").expect("the pattern is valid")
});

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/layouts", get(list).post(create))
        .route("/v1/layouts/{identifier}", get(retrieve).put(change))
        .route("/v1/translations/{workflow}", get(dictionaries))
        .route("/v1/translations/{workflow}/{locale}", put(translate))
        .route("/v1/content/preview", post(preview))
}

pub fn require_development(principal: &Principal) -> Result<()> {
    if principal.production {
        return Err(ApiError::forbidden(
            "validation_error",
            "Edit content in Development and publish to Production",
        ));
    }
    Ok(())
}

fn check_identifier(field: &str, value: &str) -> Result<()> {
    if is_identifier(value) {
        return Ok(());
    }
    refuse(format!(
        "The `{field}` must have 2 to 100 lowercase letters, digits, `-` or `_`, and start with a letter."
    ))
}

pub fn check_locale(locale: &str) -> Result<()> {
    let bytes = locale.as_bytes();
    if bytes.len() == 5
        && bytes[..2].iter().all(u8::is_ascii_lowercase)
        && bytes[2] == b'_'
        && bytes[3..].iter().all(u8::is_ascii_uppercase)
    {
        return Ok(());
    }
    refuse("The `locale` must look like `en_US`.")
}

#[derive(Serialize, sqlx::FromRow)]
pub struct LayoutRow {
    pub id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    pub identifier: String,
    pub name: String,
    pub current_version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Listed {
    #[serde(flatten)]
    #[sqlx(flatten)]
    row: LayoutRow,
    html: String,
    translations: bool,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Listed>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select l.*, v.html, v.translations from layouts l
         join layout_versions v on v.layout_id = l.id and v.version = l.current_version
         order by l.updated_at desc",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize, sqlx::FromRow)]
struct Version {
    version: i32,
    html: String,
    translations: bool,
    created_at: DateTime<Utc>,
}

#[derive(Serialize)]
struct Detail {
    #[serde(flatten)]
    row: LayoutRow,
    versions: Vec<Version>,
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(identifier): Path<String>,
) -> Result<Json<Detail>> {
    check_identifier("identifier", &identifier)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let row: LayoutRow = sqlx::query_as("select * from layouts where identifier = $1")
        .bind(identifier)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Layout"))?;
    let versions = sqlx::query_as(
        "select version, html, translations, created_at from layout_versions where layout_id = $1 order by version desc",
    )
    .bind(row.id)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(Detail { row, versions }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub identifier: String,
    pub name: String,
    pub html: String,
    #[serde(default)]
    pub translations: bool,
}

impl Layout {
    pub fn read(body: Value) -> Result<Self> {
        parse_value::<Self>(body)?.check()
    }

    pub fn check(mut self) -> Result<Self> {
        let refuse = |message: String| Err(ApiError::validation(message));
        check_identifier("identifier", &self.identifier)
            .map_err(|error| ApiError::validation(error.message))?;
        self.name = crate::input::required_text("name", &self.name, MAX_NAME)?;
        if plain::units(&self.html) > MAX_HTML || self.html.contains('\0') {
            return refuse(format!(
                "The `html` can have at most {MAX_HTML} characters, without null characters."
            ));
        }
        if self.html.matches(BODY).count() != 1 {
            return refuse("Layout needs exactly one {{{body}}} marker".into());
        }
        let rest = self.html.replacen(BODY, "", 1);
        let translated = TRANSLATION.is_match(&rest) && !self.translations;
        let rest = TRANSLATION.replace_all(&rest, "");
        if translated || rest.contains("{{") || rest.contains("{%") {
            return refuse("Layouts allow only the body marker and enabled {{t.key}} translations; payload variables are forbidden".into());
        }
        Ok(self)
    }
}

async fn next_version(tx: &mut Tx, kind: &str, identifier: &str) -> Result<i32> {
    Ok(sqlx::query_scalar(
        "select coalesce((select last_version from deleted_content where kind = $1 and identifier = $2), 0) + 1",
    )
    .bind(kind)
    .bind(identifier)
    .fetch_one(&mut **tx)
    .await?)
}

impl LayoutRow {
    pub async fn create(tx: &mut Tx, principal: &Principal, layout: &Layout) -> Result<Self> {
        let version = next_version(tx, "layout", &layout.identifier).await?;
        let row: Self = sqlx::query_as(
            "insert into layouts(org_id, environment_id, identifier, name, current_version)
             values ($1, $2, $3, $4, $5) returning *",
        )
        .bind(principal.tenant.org_id)
        .bind(principal.tenant.environment_id)
        .bind(&layout.identifier)
        .bind(&layout.name)
        .bind(version)
        .fetch_one(&mut **tx)
        .await
        .map_err(|error| {
            if violates(&error, "layouts_org_id_environment_id_identifier_key") {
                ApiError::conflict(
                    "validation_error",
                    "A layout with this identifier already exists. Choose another.",
                )
            } else {
                error.into()
            }
        })?;
        row.keep(tx, principal, layout, "layout.created").await?;
        Ok(row)
    }

    async fn keep(
        &self,
        tx: &mut Tx,
        principal: &Principal,
        layout: &Layout,
        action: &str,
    ) -> Result<()> {
        sqlx::query(
            "insert into layout_versions(org_id, environment_id, layout_id, version, html, translations, created_by)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(self.org_id)
        .bind(self.environment_id)
        .bind(self.id)
        .bind(self.current_version)
        .bind(&layout.html)
        .bind(layout.translations)
        .bind(principal.actor_id())
        .execute(&mut **tx)
        .await?;
        audit::record(tx, principal, action, self.id, json!({})).await?;
        Ok(())
    }
}

pub async fn save_layout(tx: &mut Tx, principal: &Principal, layout: &Layout) -> Result<LayoutRow> {
    let row: LayoutRow = sqlx::query_as(
        "update layouts set current_version = current_version + 1, name = $2, updated_at = now()
         where identifier = $1 returning *",
    )
    .bind(&layout.identifier)
    .bind(&layout.name)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Layout"))?;
    row.keep(tx, principal, layout, "layout.version_created")
        .await?;
    Ok(row)
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    body: Result<Body<Value>>,
) -> Result<(StatusCode, Json<LayoutRow>)> {
    require_development(&principal)?;
    let layout = Layout::read(body?.0)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let row = LayoutRow::create(&mut tx, &principal, &layout).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(row)))
}

async fn change(
    State(app): State<App>,
    principal: Principal,
    Path(identifier): Path<String>,
    body: Result<Body<Value>>,
) -> Result<Json<LayoutRow>> {
    require_development(&principal)?;
    let layout = Layout::read(body?.0)?;
    if layout.identifier != identifier {
        return Err(ApiError::validation("Layout identifier is immutable"));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let row = save_layout(&mut tx, &principal, &layout).await?;
    tx.commit().await?;
    Ok(Json(row))
}

#[derive(Serialize, sqlx::FromRow)]
struct Dictionary {
    locale: String,
    current_version: i32,
    entries: Value,
}

async fn dictionaries(
    State(app): State<App>,
    principal: Principal,
    Path(workflow): Path<String>,
) -> Result<Json<Vec<Dictionary>>> {
    check_identifier("workflow", &workflow)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select t.locale, t.current_version, v.entries from translations t
         join translation_versions v using (org_id, environment_id, workflow_identifier, locale)
         where t.workflow_identifier = $1 and v.version = t.current_version order by t.locale",
    )
    .bind(workflow)
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

fn is_entry_key(key: &str) -> bool {
    key.len() <= MAX_KEY
        && key.starts_with(|c: char| c.is_ascii_lowercase())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

fn read_entries(body: Value) -> Result<Entries> {
    let entries: Entries = parse_value(body)?;
    check_entries(&entries)?;
    Ok(entries)
}

pub fn check_entries(entries: &Entries) -> Result<()> {
    for (key, text) in entries {
        if !is_entry_key(key) {
            return Err(ApiError::validation(format!(
                "`{key:.100}` is not a translation key. Use up to {MAX_KEY} lowercase letters, digits and underscores, starting with a letter."
            )));
        }
        if plain::units(text) > MAX_ENTRY
            || text.contains(['\r', '\n', '\0'])
            || text.contains("{{")
            || text.contains("{%")
        {
            return Err(ApiError::validation(format!(
                "`{key}`: Translations must be single-line plain text"
            )));
        }
    }
    if entries.len() > MAX_KEYS || plain::units(&json!(entries).to_string()) > MAX_DICTIONARY {
        return Err(ApiError::validation(
            "Dictionary exceeds 256 KiB or 1,000 keys",
        ));
    }
    Ok(())
}

pub async fn lock_workflow(tx: &mut Tx, workflow: &str) -> Result<Vec<String>> {
    sqlx::query_scalar(
        "select array(select jsonb_array_elements(content_dependencies -> 'translations') ->> 'key')
         from workflows where identifier = $1 for update",
    )
    .bind(workflow)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Workflow"))
}

pub async fn save_entries(
    tx: &mut Tx,
    principal: &Principal,
    workflow: &str,
    locale: &str,
    entries: &Entries,
    needed: &[String],
) -> Result<i32> {
    if locale == BASE_LOCALE
        && let Some(key) = needed.iter().find(|key| !entries.contains_key(*key))
    {
        return Err(ApiError::validation(format!(
            "Default dictionary requires {key}"
        )));
    }
    let tenant = principal.tenant;
    let name = format!("{workflow}/{locale}");
    let first = next_version(tx, "translation", &name).await?;
    let version: i32 = sqlx::query_scalar(
        "insert into translations as t (org_id, environment_id, workflow_identifier, locale, current_version)
         values ($1, $2, $3, $4, $5)
         on conflict (org_id, environment_id, workflow_identifier, locale)
            do update set current_version = t.current_version + 1, updated_at = now()
         returning current_version",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(workflow)
    .bind(locale)
    .bind(first)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query(
        "insert into translation_versions(org_id, environment_id, workflow_identifier, locale, version, entries, created_by)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(workflow)
    .bind(locale)
    .bind(version)
    .bind(json!(entries))
    .bind(principal.actor_id())
    .execute(&mut **tx)
    .await?;
    audit::record_named(tx, principal, "translation.version_created", &name).await?;
    Ok(version)
}

async fn translate(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
    body: Result<Body<Value>>,
) -> Result<Json<Value>> {
    require_development(&principal)?;
    let entries = read_entries(body?.0)?;
    check_locale(&locale)?;
    check_identifier("workflow", &workflow)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let needed = lock_workflow(&mut tx, &workflow).await?;
    let version = save_entries(&mut tx, &principal, &workflow, &locale, &entries, &needed).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"locale": locale, "version": version, "entries": entries}),
    ))
}

fn base_locale() -> String {
    BASE_LOCALE.into()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    workflow: Workflow,
    #[serde(default = "base_locale")]
    locale: String,
}

async fn preview(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    body: Result<Body<Preview>>,
) -> Result<(StatusCode, Json<Value>)> {
    principal.require(Action::Read)?;
    let Body(mut body) = body?;
    body.workflow
        .check()
        .map_err(|message| bad_request(ApiError::validation(message)))?;
    check_locale(&body.locale)?;
    let workflow = body.workflow.workflow_id.clone();
    let mut tx = app.tenant(principal.tenant).await?;
    let compiled = compile(&mut tx, body.workflow).await?;
    let resolved = dictionary(&mut tx, &workflow, &compiled.dependencies, &body.locale).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "definition": compiled.definition,
            "resolved": resolved.unwrap_or_default(),
            "dependencies": compiled.dependencies,
        })),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layout(html: &str, translations: bool) -> Result<Layout> {
        Layout::read(
            json!({"identifier": "main", "name": " Main ", "html": html, "translations": translations}),
        )
    }

    #[test]
    fn layouts_hold_one_body_and_only_translations() {
        assert_eq!(layout("<b>{{{body}}}</b>", false).unwrap().name, "Main");
        assert!(layout("{{{body}}} {{ t.hello }}", true).is_ok());
        for (html, translations) in [
            ("<b></b>", false),
            ("{{{body}}}{{{body}}}", false),
            ("{{{body}}} {{t.hello}}", false),
            ("{{{body}}} {{name}}", true),
            ("{{{body}}} {% if a %}", true),
        ] {
            let Err(error) = layout(html, translations) else {
                panic!("{html} is accepted");
            };
            assert_eq!(error.status, StatusCode::UNPROCESSABLE_ENTITY);
        }
    }

    #[test]
    fn dictionaries_hold_single_line_plain_text() {
        assert!(read_entries(json!({"hello": "Salut <b>l'ami</b>"})).is_ok());
        for (key, text) in [
            ("Hello", "x"),
            ("1a", "x"),
            ("a", "two\nlines"),
            ("a", "{{name}}"),
            ("a", "{% raw"),
        ] {
            assert!(read_entries(json!({key: text})).is_err(), "{key} {text}");
        }
        assert!(read_entries(json!({"a": 1})).is_err());
        assert!(read_entries(json!({"a": "x".repeat(10_001)})).is_err());
        let many: Entries = (0..1001)
            .map(|n| (format!("k{n}"), String::new()))
            .collect();
        assert!(read_entries(json!(many)).is_err());
        assert!(check_locale("fr_FR").is_ok());
        for locale in ["fr", "fr-FR", "FR_fr", "éa_FR"] {
            assert!(check_locale(locale).is_err(), "{locale}");
        }
    }
}

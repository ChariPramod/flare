use crate::{
    audit,
    authors::Authors,
    input,
    layouts::keep_last_version,
    v1::content::{check_entries, check_locale, lock_workflow, require_development, save_entries},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Params, Principal, Result, db::Tx, page::PageQuery,
};
use flare_notify::{BASE_LOCALE, Entries};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{QueryBuilder, types::Json as Stored};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new()
        .route("/translations", get(list))
        .route(
            "/translations/{workflow}/{locale}",
            get(retrieve).put(replace).patch(update).delete(remove),
        )
        .route("/translations/{workflow}/{locale}/versions", get(versions))
        .route(
            "/translations/{workflow}/{locale}/versions/{version}/restore",
            post(restore),
        )
}

#[derive(sqlx::FromRow)]
struct Language {
    workflow_identifier: String,
    locale: String,
    version: i32,
    entries: Stored<Entries>,
    updated_at: DateTime<Utc>,
}

struct Dictionaries {
    needed: BTreeSet<String>,
    languages: Vec<Language>,
}

impl Dictionaries {
    fn new(needed: Vec<String>, languages: Vec<Language>) -> Self {
        let mut needed: BTreeSet<String> = needed.into_iter().collect();
        if let Some(base) = languages.iter().find(|one| one.locale == BASE_LOCALE) {
            needed.extend(base.entries.keys().cloned());
        }
        Self { needed, languages }
    }

    async fn load(tx: &mut Tx, workflow: &str) -> Result<Self> {
        let needed: Vec<String> = sqlx::query_scalar(
            "select array(select jsonb_array_elements(content_dependencies -> 'translations') ->> 'key')
             from workflows where identifier = $1",
        )
        .bind(workflow)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Workflow"))?;
        let languages = languages(tx, &[workflow.to_owned()]).await?;
        Ok(Self::new(needed, languages))
    }

    fn missing(&self, language: &Language) -> Vec<&String> {
        self.needed
            .iter()
            .filter(|key| !language.entries.contains_key(*key))
            .collect()
    }

    fn find(&self, locale: &str) -> Result<&Language> {
        self.languages
            .iter()
            .find(|one| one.locale == locale)
            .ok_or_else(|| no_language(locale))
    }

    fn written(&self, workflow: &str, locale: &str) -> Result<Json<Value>> {
        let missing: BTreeMap<&str, Vec<&String>> = self
            .languages
            .iter()
            .map(|one| (one.locale.as_str(), self.missing(one)))
            .filter(|(_, keys)| !keys.is_empty())
            .collect();
        Ok(Json(json!({
            "object": "translation",
            "workflow": workflow,
            "locale": locale,
            "version": self.find(locale)?.version,
            "missing_keys": missing,
        })))
    }
}

async fn languages(tx: &mut Tx, workflows: &[String]) -> Result<Vec<Language>> {
    Ok(sqlx::query_as(
        "select t.workflow_identifier, t.locale, t.current_version as version, v.entries, t.updated_at
         from translations t join translation_versions v using (org_id, environment_id, workflow_identifier, locale)
         where t.workflow_identifier = any($1) and v.version = t.current_version
         order by t.locale <> $2, t.locale",
    )
    .bind(workflows)
    .bind(BASE_LOCALE)
    .fetch_all(&mut **tx)
    .await?)
}

#[derive(sqlx::FromRow)]
struct WorkflowRow {
    id: Uuid,
    identifier: String,
    name: String,
    needed: Vec<String>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut query = QueryBuilder::new(
        "select id, identifier, coalesce(definition ->> 'name', identifier) as name,
            array(select jsonb_array_elements(content_dependencies -> 'translations') ->> 'key') as needed
         from workflows where (content_dependencies -> 'translations' <> '[]'
            or exists(select 1 from translations t where t.workflow_identifier = workflows.identifier))",
    );
    page.push(&mut query, "workflows");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<WorkflowRow> = query.build_query_as().fetch_all(&mut *tx).await?;
    let listing = page.finish(rows);
    let names: Vec<String> = listing
        .data
        .iter()
        .map(|workflow| workflow.identifier.clone())
        .collect();
    let mut found: BTreeMap<String, Vec<Language>> = BTreeMap::new();
    for language in languages(&mut tx, &names).await? {
        found
            .entry(language.workflow_identifier.clone())
            .or_default()
            .push(language);
    }
    tx.commit().await?;
    Ok(Json(listing.map(|workflow| {
        let languages = found.remove(&workflow.identifier).unwrap_or_default();
        let dictionaries = Dictionaries::new(workflow.needed, languages);
        let languages: Vec<Value> = dictionaries
            .languages
            .iter()
            .map(|language| {
                json!({
                    "locale": language.locale,
                    "base": language.locale == BASE_LOCALE,
                    "version": language.version,
                    "keys": language.entries.len(),
                    "missing_keys": dictionaries.missing(language),
                    "updated_at": language.updated_at,
                })
            })
            .collect();
        json!({
            "id": workflow.id,
            "workflow": workflow.identifier,
            "name": workflow.name,
            "keys": dictionaries.needed.len(),
            "languages": languages,
        })
    })))
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let dictionaries = Dictionaries::load(&mut tx, &workflow).await?;
    tx.commit().await?;
    let language = dictionaries.find(&locale)?;
    Ok(Json(json!({
        "object": "translation",
        "workflow": workflow,
        "locale": locale,
        "base": locale == BASE_LOCALE,
        "version": language.version,
        "entries": language.entries,
        "missing_keys": dictionaries.missing(language),
        "updated_at": language.updated_at,
    })))
}

async fn current(tx: &mut Tx, workflow: &str, locale: &str) -> Result<Option<(i32, Entries)>> {
    let found: Option<(i32, Stored<Entries>)> = sqlx::query_as(
        "select t.current_version, v.entries from translations t
         join translation_versions v using (org_id, environment_id, workflow_identifier, locale)
         where t.workflow_identifier = $1 and t.locale = $2 and v.version = t.current_version",
    )
    .bind(workflow)
    .bind(locale)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(found.map(|(version, entries)| (version, entries.0)))
}

type Edits = BTreeMap<String, Option<String>>;

enum Change {
    Replace(Entries),
    Merge(Edits),
    Restore(i32),
}

impl Change {
    async fn apply(
        self,
        tx: &mut Tx,
        workflow: &str,
        locale: &str,
        before: Option<Entries>,
    ) -> Result<Entries> {
        match self {
            Self::Replace(entries) => Ok(entries),
            Self::Merge(edits) => {
                let mut entries = before.ok_or_else(|| no_language(locale))?;
                for (key, text) in edits {
                    match text {
                        Some(text) => entries.insert(key, text),
                        None => entries.remove(&key),
                    };
                }
                Ok(entries)
            }
            Self::Restore(version) => {
                let entries: Option<Stored<Entries>> = sqlx::query_scalar(
                    "select entries from translation_versions
                     where workflow_identifier = $1 and locale = $2 and version = $3",
                )
                .bind(workflow)
                .bind(locale)
                .bind(version)
                .fetch_optional(&mut **tx)
                .await?;
                entries
                    .map(|entries| entries.0)
                    .ok_or_else(|| ApiError::not_found("Translation version"))
            }
        }
    }
}

async fn store(
    app: &App,
    principal: &Principal,
    workflow: &str,
    locale: &str,
    change: Change,
) -> Result<Json<Value>> {
    require_development(principal)?;
    check_locale(locale).map_err(|error| ApiError::validation(error.message))?;
    let mut tx = app.tenant(principal.tenant).await?;
    let needed = lock_workflow(&mut tx, workflow).await?;
    let before = current(&mut tx, workflow, locale)
        .await?
        .map(|(_, entries)| entries);
    let entries = change
        .apply(&mut tx, workflow, locale, before.clone())
        .await?;
    check_entries(&entries)?;
    if before.as_ref() != Some(&entries) {
        save_entries(&mut tx, principal, workflow, locale, &entries, &needed).await?;
    }
    let dictionaries = Dictionaries::load(&mut tx, workflow).await?;
    tx.commit().await?;
    dictionaries.written(workflow, locale)
}

fn no_language(locale: &str) -> ApiError {
    ApiError::not_found("Translation").hint(format!(
        "This workflow has no `{locale}` yet. Add it with PUT."
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Given<T> {
    entries: T,
}

async fn replace(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
    Body(body): Body<Given<Entries>>,
) -> Result<Json<Value>> {
    let change = Change::Replace(body.entries);
    store(&app, &principal, &workflow, &locale, change).await
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
    Body(body): Body<Given<Edits>>,
) -> Result<Json<Value>> {
    let change = Change::Merge(body.entries);
    store(&app, &principal, &workflow, &locale, change).await
}

async fn restore(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale, version)): Path<(String, String, i32)>,
) -> Result<Json<Value>> {
    let change = Change::Restore(version);
    store(&app, &principal, &workflow, &locale, change).await
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
) -> Result<Json<Value>> {
    require_development(&principal)?;
    if locale == BASE_LOCALE {
        return Err(ApiError::validation(format!(
            "`{BASE_LOCALE}` is the base language, and the other languages fall back to it, so it cannot be deleted."
        )));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    lock_workflow(&mut tx, &workflow).await?;
    let (version, _) = current(&mut tx, &workflow, &locale)
        .await?
        .ok_or_else(|| no_language(&locale))?;
    let name = format!("{workflow}/{locale}");
    keep_last_version(&mut tx, &principal, "translation", &name, version).await?;
    sqlx::query("delete from translations where workflow_identifier = $1 and locale = $2")
        .bind(&workflow)
        .bind(&locale)
        .execute(&mut *tx)
        .await?;
    audit::record_named(&mut tx, &principal, "translation.deleted", &name).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "translation",
        "workflow": workflow,
        "locale": locale,
        "deleted": true,
    })))
}

#[derive(sqlx::FromRow)]
struct Version {
    id: Uuid,
    version: i32,
    keys: i64,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
}

async fn versions(
    State(app): State<App>,
    principal: Principal,
    Path((workflow, locale)): Path<(String, String)>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let (latest, _) = current(&mut tx, &workflow, &locale)
        .await?
        .ok_or_else(|| no_language(&locale))?;
    let mut query = QueryBuilder::new(
        "select id, version, (select count(*) from jsonb_object_keys(entries)) as keys, created_by, created_at
         from translation_versions where workflow_identifier = ",
    );
    query
        .push_bind(&workflow)
        .push(" and locale = ")
        .push_bind(&locale);
    page.push(&mut query, "translation_versions");
    let rows: Vec<Version> = query.build_query_as().fetch_all(&mut *tx).await?;
    let ids = rows.iter().filter_map(|row| row.created_by).collect();
    let authors = Authors::load(&app, tx, ids).await?;
    Ok(Json(page.finish(rows).map(|row| {
        json!({
            "id": row.id,
            "version": row.version,
            "current": row.version == latest,
            "keys": row.keys,
            "created_by": authors.json(row.created_by),
            "created_at": row.created_at,
        })
    })))
}

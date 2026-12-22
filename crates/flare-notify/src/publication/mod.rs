mod apply;
mod snapshot;

pub use apply::advance;

use self::snapshot::{Dictionary, Item, Snapshot, WorkflowContent, WorkflowItem};
use crate::{
    audit,
    content::{BASE_LOCALE, Entries, resolve},
    model::is_identifier,
};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    auth::Action,
    crypto::sha256_hex,
    db::{Tx, advisory_lock},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

const MAX_RESOURCES: usize = 100;
const TOKEN_LENGTH: usize = 64;
const EXCLUDED: [&str; 5] = [
    "subscribers",
    "integrations",
    "topics",
    "contacts",
    "credentials",
];

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    #[serde(default)]
    workflows: Vec<String>,
    #[serde(default)]
    automations: Vec<String>,
    #[serde(default)]
    layouts: Vec<String>,
    #[serde(default)]
    translations: Vec<String>,
    diff_token: Option<String>,
}

impl Selection {
    fn check(&self) -> Result<()> {
        let lists = [
            &self.workflows,
            &self.automations,
            &self.layouts,
            &self.translations,
        ];
        if lists.iter().all(|list| list.is_empty()) {
            return Err(ApiError::validation("Select resources to publish"));
        }
        if lists.iter().any(|list| list.len() > MAX_RESOURCES) {
            return Err(ApiError::validation(format!(
                "Publish at most {MAX_RESOURCES} resources of each kind at once."
            )));
        }
        if let Some(name) = lists
            .into_iter()
            .flatten()
            .find(|name| !is_identifier(name))
        {
            return Err(ApiError::validation(format!(
                "`{name}` is not an identifier."
            )));
        }
        if self
            .diff_token
            .as_ref()
            .is_some_and(|token| token.len() != TOKEN_LENGTH)
        {
            return Err(ApiError::validation(format!(
                "`diff_token` is {TOKEN_LENGTH} characters. Take it from the diff."
            )));
        }
        Ok(())
    }
}

pub struct Diff {
    token: String,
    source: Tenant,
    target: Tenant,
    development: Snapshot,
    production: Snapshot,
}

pub fn fingerprint(value: &impl Serialize) -> Result<String> {
    Ok(sha256_hex(serde_json::to_value(value)?.to_string()))
}

async fn environments(app: &App, tenant: Tenant) -> Result<(Tenant, Tenant)> {
    let mut tx = app.tenant(tenant).await?;
    let rows: Vec<(Uuid, String)> =
        sqlx::query_as("select id, name from environments where org_id = $1")
            .bind(tenant.org_id)
            .fetch_all(&mut *tx)
            .await?;
    let find = |wanted: &str| {
        rows.iter()
            .find(|(_, name)| name == wanted)
            .map(|(id, _)| Tenant {
                environment_id: *id,
                ..tenant
            })
            .ok_or_else(|| ApiError::validation("Development and Production are required"))
    };
    Ok((find("Development")?, find("Production")?))
}

pub async fn diff(app: &App, tenant: Tenant) -> Result<Diff> {
    let (source, target) = environments(app, tenant).await?;
    let development = Snapshot::load(app, source).await?;
    let production = Snapshot::load(app, target).await?;
    Ok(Diff {
        token: fingerprint(&json!({"development": development, "production": production}))?,
        source,
        target,
        development,
        production,
    })
}

fn changed(development: &WorkflowContent, production: Option<&WorkflowContent>) -> bool {
    production.is_none_or(|production| {
        production.definition != development.definition
            || production.content_dependencies != development.content_dependencies
    })
}

impl Diff {
    pub fn describe(&self) -> Value {
        let (dev, prod) = (&self.development, &self.production);
        let workflows: Vec<Value> = dev
            .workflows
            .iter()
            .map(|workflow| {
                let live = prod.workflow(&workflow.identifier);
                json!({
                    "identifier": workflow.identifier,
                    "development": workflow.definition,
                    "production": live.map(|live| &live.definition),
                    "revision": workflow.revision,
                    "changed": changed(workflow, live),
                    "dependencies": workflow.content_dependencies,
                })
            })
            .collect();
        let layouts: Vec<Value> = dev
            .layouts
            .iter()
            .map(|layout| {
                json!({
                    "identifier": layout.identifier, "development": layout,
                    "production": prod.layout(&layout.identifier),
                })
            })
            .collect();
        let translated: BTreeSet<&str> = dev
            .translations
            .iter()
            .map(|dictionary| dictionary.workflow_identifier.as_str())
            .collect();
        let translations: Vec<Value> = translated
            .into_iter()
            .map(|id| {
                json!({
                    "identifier": id, "development": dev.dictionaries(id), "production": prod.dictionaries(id),
                })
            })
            .collect();
        let automations: Vec<Value> = dev
            .automations
            .iter()
            .map(|automation| {
                let identifier = &automation.content.identifier;
                json!({
                    "identifier": identifier,
                    "development": automation,
                    "production": prod.automation(identifier),
                    "dependencies": {"layouts": [], "translations": [], "templates": automation.templates},
                })
            })
            .collect();
        json!({
            "diff_token": self.token,
            "workflows": workflows,
            "layouts": layouts,
            "translations": translations,
            "automations": automations,
            "excluded": EXCLUDED,
        })
    }

    fn items(&self, selection: &Selection) -> Result<Vec<Item>> {
        let missing = |kind: &str, id: &str| {
            let mut error = ApiError::not_found("Resource");
            error.message = format!("{kind} {id} not found");
            error
        };
        let (dev, prod) = (&self.development, &self.production);
        let mut items = Vec::new();
        for id in unique(&selection.automations) {
            let found = dev
                .automation(id)
                .ok_or_else(|| missing("Automation", id))?;
            items.push(Item::Automation(Box::new(found.clone())));
        }
        for id in unique(&selection.layouts) {
            let found = dev.layout(id).ok_or_else(|| missing("Layout", id))?;
            items.push(Item::Layout(found.clone()));
        }
        let new = |id: &&String| prod.workflow(id).is_none();
        let workflows: BTreeSet<&String> = selection
            .workflows
            .iter()
            .chain(selection.translations.iter().filter(new))
            .collect();
        for id in &workflows {
            let content = dev.workflow(id).ok_or_else(|| missing("Workflow", id))?;
            let dictionaries = dev.dictionaries(id);
            check_translations(content, &dictionaries)?;
            items.push(Item::Workflow(Box::new(WorkflowItem {
                content: content.clone(),
                dictionaries,
            })));
        }
        for id in unique(&selection.translations) {
            let dictionaries = dev.dictionaries(id);
            if dictionaries.is_empty() {
                return Err(ApiError {
                    message: format!("Translations for {id} not found"),
                    ..ApiError::not_found("Translations")
                });
            }
            if let Some(live) = prod.workflow(id).filter(|_| !workflows.contains(id)) {
                check_translations(live, &dictionaries)?;
            }
            items.push(Item::Translation(id.clone(), dictionaries));
        }
        Ok(items)
    }
}

fn unique(names: &[String]) -> BTreeSet<&String> {
    names.iter().collect()
}

fn check_translations(workflow: &WorkflowContent, dictionaries: &[Dictionary]) -> Result<()> {
    let empty = Entries::new();
    let base = dictionaries
        .iter()
        .find(|dictionary| dictionary.locale == BASE_LOCALE)
        .map_or(&empty, |dictionary| &dictionary.entries);
    resolve(&workflow.content_dependencies.translations, base, &empty).map(|_| ())
}

async fn replace_active(tx: &mut Tx, target: Tenant, items: &[Item]) -> Result<()> {
    let active: Option<(Uuid, String)> = sqlx::query_as(
        "select id, status from publication_operations
         where target_environment_id = $1 and status in ('pending', 'running', 'failed') for update",
    )
    .bind(target.environment_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((id, status)) = active else {
        return Ok(());
    };
    if status != "failed" {
        return Err(ApiError::conflict(
            "publication_running",
            format!("Finish or retry publication {id} before publishing again"),
        ));
    }
    let unfinished: Vec<(String, String)> = sqlx::query_as(
        "select kind, identifier from publication_items where operation_id = $1 and status <> 'completed'",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    let covered = unfinished.iter().all(|(kind, identifier)| {
        items
            .iter()
            .any(|item| item.kind() == kind && item.identifier() == identifier)
    });
    if !covered {
        return Err(ApiError::conflict(
            "publication_incomplete",
            "A replacement must include every unfinished resource from the failed publication",
        ));
    }
    sqlx::query("update publication_operations set status = 'superseded' where id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub async fn create(app: &App, principal: &Principal, selection: &Selection) -> Result<Value> {
    if principal.production || !principal.can(Action::Publish) {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Publishing needs a publication credential of the Development environment.",
        )
        .hint("Use a Development API key with `Allow publication` turned on, or publish from the dashboard as an admin or an owner."));
    }
    selection.check()?;
    let tenant = principal.tenant;
    let diff = diff(app, tenant).await?;
    if tenant != diff.source {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Publish from Development",
        ));
    }
    if selection
        .diff_token
        .as_ref()
        .is_some_and(|token| *token != diff.token)
    {
        return Err(ApiError::conflict(
            "publication_stale",
            "Publication diff is stale; refresh and review it",
        ));
    }
    let mut items = diff.items(selection)?;
    let mut tx = app.tenant(tenant).await?;
    for item in &mut items {
        if let Item::Workflow(workflow) = item {
            workflow.name_templates(&mut tx).await?;
        }
    }
    advisory_lock(&mut tx, &format!("{}/publication", tenant.org_id)).await?;
    replace_active(&mut tx, diff.target, &items).await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into publication_operations(org_id, environment_id, target_environment_id, actor_id, snapshot_hash, status)
         values ($1, $2, $3, $4, $5, 'running') returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(diff.target.environment_id)
    .bind(principal.actor_id())
    .bind(&diff.token)
    .fetch_one(&mut *tx)
    .await?;
    for (ordinal, item) in items.iter().enumerate() {
        sqlx::query(
            "insert into publication_items(org_id, environment_id, operation_id, ordinal, kind, identifier, snapshot)
             values ($1, $2, $3, $4, $5, $6, $7)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(id)
        .bind(ordinal as i32)
        .bind(item.kind())
        .bind(item.identifier())
        .bind(item.snapshot()?)
        .execute(&mut *tx)
        .await?;
    }
    audit::record(&mut tx, principal, "publication.accepted", &id.to_string()).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let items: Vec<Value> = items
        .iter()
        .map(|item| json!({"kind": item.kind(), "identifier": item.identifier()}))
        .collect();
    Ok(json!({"id": id, "status": "pending", "items": items}))
}

pub async fn retry(app: &App, principal: &Principal, id: Uuid) -> Result<()> {
    if principal.production {
        return Err(ApiError::forbidden(
            "invalid_permission",
            "Retry from Development",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let status: String =
        sqlx::query_scalar("select status from publication_operations where id = $1 for update")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Publication"))?;
    if status != "failed" {
        return Err(ApiError::conflict(
            "publication_not_failed",
            "Only failed publications can be retried",
        ));
    }
    sqlx::query(
        "update publication_items set status = 'pending', failures = 0, next_attempt_at = now()
         where operation_id = $1 and status = 'failed'",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("update publication_operations set status = 'running', error = null where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(&mut tx, principal, "publication.retried", &id.to_string()).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(())
}

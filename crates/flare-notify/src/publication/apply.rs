use super::snapshot::{Automation, Dictionary, Item, WorkflowItem};
use crate::{
    audit,
    content::{Entries, Layout, Template},
    engine::system,
};
use flare_core::{
    ApiError, App, Principal, Result, Tenant,
    auth::Actor,
    db::{Tx, enter_tenant},
};
use serde_json::{Value, json};
use sqlx::types::Json;
use uuid::Uuid;

const MAX_FAILURES: i32 = 4;

#[derive(sqlx::FromRow)]
struct Operation {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    target_environment_id: Uuid,
    actor_id: Uuid,
}

#[derive(sqlx::FromRow)]
struct Row {
    id: Uuid,
    kind: String,
    identifier: String,
    snapshot: Value,
    failures: i32,
    due: bool,
}

pub async fn advance(app: App) -> anyhow::Result<u64> {
    let open: Vec<Operation> = sqlx::query_as(
        "select o.id, o.org_id, o.environment_id, o.target_environment_id, o.actor_id
         from publication_operations o where o.status = 'running' and not exists (
            select 1 from publication_items i where i.operation_id = o.id and i.next_attempt_at > now()
                and i.status = 'pending')
         order by o.created_at limit 20",
    )
    .fetch_all(&app.db)
    .await?;
    let mut done = 0;
    for operation in open {
        while step(&app, &operation).await? {
            done += 1;
        }
    }
    Ok(done)
}

async fn step(app: &App, operation: &Operation) -> anyhow::Result<bool> {
    let source = Tenant {
        org_id: operation.org_id,
        environment_id: operation.environment_id,
    };
    let target = Tenant {
        environment_id: operation.target_environment_id,
        ..source
    };
    let principal = Principal {
        actor: Actor::Session {
            user_id: operation.actor_id,
            session_id: Uuid::nil(),
        },
        production: true,
        ..system(target)
    };
    let mut tx = app.tenant(source).await?;
    let locked: Option<Uuid> = sqlx::query_scalar(
        "select id from publication_operations where id = $1 and status = 'running' for update skip locked",
    )
    .bind(operation.id)
    .fetch_optional(&mut *tx)
    .await?;
    let row: Option<Row> = sqlx::query_as(
        "select id, kind, identifier, snapshot, failures, next_attempt_at <= clock_timestamp() as due
         from publication_items where operation_id = $1 and status <> 'completed' order by ordinal limit 1 for update",
    )
    .bind(locked)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(row) = row.filter(|row| row.due) else {
        return Ok(false);
    };
    sqlx::query("savepoint item").execute(&mut *tx).await?;
    enter_tenant(&mut tx, target).await?;
    let applied = match Item::read(&row.kind, &row.identifier, row.snapshot.clone()) {
        Ok(item) => put(app, &mut tx, &principal, &item).await,
        Err(error) => Err(error.into()),
    };
    let going = match applied {
        Ok(()) => {
            audit::record(
                &mut tx,
                &principal,
                "publication.item_completed",
                &row.identifier,
            )
            .await?;
            enter_tenant(&mut tx, source).await?;
            complete(&mut tx, operation.id, row.id).await?;
            true
        }
        Err(error) => {
            sqlx::query("rollback to savepoint item")
                .execute(&mut *tx)
                .await?;
            enter_tenant(&mut tx, source).await?;
            fail(&mut tx, operation.id, &row, error).await?;
            false
        }
    };
    tx.commit().await?;
    Ok(going)
}

async fn complete(tx: &mut Tx, operation: Uuid, item: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "update publication_items set status = 'completed', attempts = attempts + 1, error = null, completed_at = now()
         where id = $1",
    )
    .bind(item)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update publication_operations set status = 'completed', completed_at = now(), error = null
         where id = $1 and not exists (select 1 from publication_items where operation_id = $1 and status <> 'completed')",
    )
    .bind(operation)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn fail(tx: &mut Tx, operation: Uuid, row: &Row, error: ApiError) -> sqlx::Result<()> {
    let final_failure = !error.is_internal() || row.failures >= MAX_FAILURES;
    let message = if error.is_internal() {
        tracing::error!(%error, "publication failed");
        "Publication database update failed".to_owned()
    } else {
        error.message
    };
    sqlx::query(
        "update publication_items set status = case when $2 then 'failed' else 'pending' end, attempts = attempts + 1,
            failures = failures + 1, error = $3,
            next_attempt_at = clock_timestamp() + 5 * power(2, failures) * interval '1 second' where id = $1",
    )
    .bind(row.id)
    .bind(final_failure)
    .bind(&message)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "update publication_operations set status = case when $2 then 'failed' else 'running' end, error = $3 where id = $1",
    )
    .bind(operation)
    .bind(final_failure)
    .bind(&message)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn put(app: &App, tx: &mut Tx, principal: &Principal, item: &Item) -> Result<()> {
    let target = principal.tenant;
    match item {
        Item::Automation(automation) => put_automation(app, tx, principal, automation).await,
        Item::Layout(layout) => put_layout(tx, target, layout).await,
        Item::Workflow(workflow) => put_workflow(tx, target, workflow).await,
        Item::Translation(_, dictionaries) => put_dictionaries(tx, target, dictionaries).await,
    }
}

async fn put_automation(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    automation: &Automation,
) -> Result<()> {
    for template in &automation.templates {
        put_template(tx, principal.tenant, template).await?;
    }
    flare_automation::publication::put(app, tx, principal, &automation.content).await
}

async fn put_workflow(tx: &mut Tx, target: Tenant, item: &WorkflowItem) -> Result<()> {
    let content = &item.content;
    for layout in &content.content_dependencies.layouts {
        put_layout(tx, target, layout).await?;
    }
    let mut source = content.source_definition.clone();
    for template in &content.content_dependencies.templates {
        let id = put_template(tx, target, template).await?;
        for step in &mut source.steps {
            let controls = &mut step.control_values;
            if controls.get("templateIdentifier") == Some(&json!(template.identifier)) {
                controls.remove("templateIdentifier");
                controls.insert("templateId".into(), json!(id));
            }
        }
    }
    sqlx::query(
        "insert into workflows(org_id, environment_id, identifier, definition, source_definition, content_dependencies)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (org_id, environment_id, identifier) do update set definition = excluded.definition,
            source_definition = excluded.source_definition, content_dependencies = excluded.content_dependencies,
            revision = workflows.revision + 1, publication_blocked = false, updated_at = now()",
    )
    .bind(target.org_id)
    .bind(target.environment_id)
    .bind(&content.identifier)
    .bind(Json(&content.definition))
    .bind(Json(&source))
    .bind(Json(&content.content_dependencies))
    .execute(&mut **tx)
    .await?;
    put_dictionaries(tx, target, &item.dictionaries).await
}

fn clash(kind: &str, name: impl std::fmt::Display) -> ApiError {
    ApiError::conflict(
        "version_conflict",
        format!("{kind} version conflict: {name}"),
    )
    .hint("Production already has other content under this version number. Save a new version in Development and publish that.")
}

async fn put_layout(tx: &mut Tx, target: Tenant, layout: &Layout) -> Result<()> {
    let id: Uuid = sqlx::query_scalar(
        "insert into layouts(org_id, environment_id, identifier, name, current_version) values ($1, $2, $3, $4, $5)
         on conflict (org_id, environment_id, identifier) do update set name = excluded.name,
            current_version = greatest(layouts.current_version, excluded.current_version), updated_at = now()
         returning id",
    )
    .bind(target.org_id)
    .bind(target.environment_id)
    .bind(&layout.identifier)
    .bind(&layout.name)
    .bind(layout.version)
    .fetch_one(&mut **tx)
    .await?;
    let stored: Option<(String, bool)> = sqlx::query_as(
        "select html, translations from layout_versions where layout_id = $1 and version = $2",
    )
    .bind(id)
    .bind(layout.version)
    .fetch_optional(&mut **tx)
    .await?;
    match stored {
        Some((html, translations))
            if html != layout.html || translations != layout.translations =>
        {
            Err(clash(
                "Layout",
                format!("{} v{}", layout.identifier, layout.version),
            ))
        }
        Some(_) => Ok(()),
        None => {
            sqlx::query(
                "insert into layout_versions(org_id, environment_id, layout_id, version, html, translations)
                 values ($1, $2, $3, $4, $5, $6)",
            )
            .bind(target.org_id)
            .bind(target.environment_id)
            .bind(id)
            .bind(layout.version)
            .bind(&layout.html)
            .bind(layout.translations)
            .execute(&mut **tx)
            .await?;
            Ok(())
        }
    }
}

async fn put_template(tx: &mut Tx, target: Tenant, template: &Template) -> Result<Uuid> {
    type Stored = (String, String, Option<String>, Value);
    let id: Uuid = sqlx::query_scalar(
        "insert into email_templates(org_id, environment_id, name, identifier, current_version)
         values ($1, $2, $3, $4, $5) on conflict (org_id, environment_id, identifier) do update set
            current_version = greatest(email_templates.current_version, excluded.current_version) returning id",
    )
    .bind(target.org_id)
    .bind(target.environment_id)
    .bind(&template.name)
    .bind(&template.identifier)
    .bind(template.version)
    .fetch_one(&mut **tx)
    .await?;
    let stored: Option<Stored> = sqlx::query_as(
        "select subject, html, text_body, variables from template_versions where template_id = $1 and version = $2",
    )
    .bind(id)
    .bind(template.version)
    .fetch_optional(&mut **tx)
    .await?;
    let variables = match &template.variables {
        Value::Null => json!({}),
        variables => variables.clone(),
    };
    let Some(stored) = stored else {
        sqlx::query(
            "insert into template_versions(org_id, environment_id, template_id, version, subject, html, text_body, variables)
             values ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(target.org_id)
        .bind(target.environment_id)
        .bind(id)
        .bind(template.version)
        .bind(&template.subject)
        .bind(&template.html)
        .bind(&template.text)
        .bind(variables)
        .execute(&mut **tx)
        .await?;
        return Ok(id);
    };
    let given = (
        template.subject.clone(),
        template.html.clone(),
        template.text.clone(),
        variables,
    );
    if stored != given {
        return Err(clash("Template", &template.identifier));
    }
    Ok(id)
}

async fn put_dictionaries(tx: &mut Tx, target: Tenant, dictionaries: &[Dictionary]) -> Result<()> {
    for dictionary in dictionaries {
        let stored: Option<Json<Entries>> = sqlx::query_scalar(
            "select entries from translation_versions where workflow_identifier = $1 and locale = $2 and version = $3",
        )
        .bind(&dictionary.workflow_identifier)
        .bind(&dictionary.locale)
        .bind(dictionary.version)
        .fetch_optional(&mut **tx)
        .await?;
        let known = stored.is_some();
        if stored.is_some_and(|stored| stored.0 != dictionary.entries) {
            return Err(clash(
                "Translation",
                format!("{}/{}", dictionary.workflow_identifier, dictionary.locale),
            ));
        }
        sqlx::query(
            "insert into translations(org_id, environment_id, workflow_identifier, locale, current_version)
             values ($1, $2, $3, $4, $5) on conflict (org_id, environment_id, workflow_identifier, locale)
             do update set current_version = excluded.current_version, updated_at = now()",
        )
        .bind(target.org_id)
        .bind(target.environment_id)
        .bind(&dictionary.workflow_identifier)
        .bind(&dictionary.locale)
        .bind(dictionary.version)
        .execute(&mut **tx)
        .await?;
        if !known {
            sqlx::query(
                "insert into translation_versions(org_id, environment_id, workflow_identifier, locale, version, entries)
                 values ($1, $2, $3, $4, $5, $6)",
            )
            .bind(target.org_id)
            .bind(target.environment_id)
            .bind(&dictionary.workflow_identifier)
            .bind(&dictionary.locale)
            .bind(dictionary.version)
            .bind(Json(&dictionary.entries))
            .execute(&mut **tx)
            .await?;
        }
    }
    Ok(())
}

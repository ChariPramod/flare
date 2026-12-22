use crate::{
    audit,
    authors::Authors,
    input,
    v1::content::{Layout, LayoutRow, require_development, save_layout},
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Params, Principal, Result, db::Tx, page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const NAMED: usize = 5;

pub fn router() -> Router<App> {
    Router::new()
        .route("/layouts", get(list).post(create))
        .route(
            "/layouts/{layout}",
            get(retrieve).patch(update).delete(remove),
        )
        .route("/layouts/{layout}/versions", get(versions))
        .route(
            "/layouts/{layout}/versions/{version}/restore",
            post(restore),
        )
}

#[derive(sqlx::FromRow)]
struct Row {
    #[sqlx(flatten)]
    layout: LayoutRow,
    html: String,
    translations: bool,
}

impl Row {
    async fn find(tx: &mut Tx, reference: &str, lock: &str) -> Result<Self> {
        let mut query = QueryBuilder::new(
            "select l.*, v.html, v.translations from layouts l
             join layout_versions v on v.layout_id = l.id and v.version = l.current_version where ",
        );
        match reference.parse::<Uuid>() {
            Ok(id) => query.push("l.id = ").push_bind(id),
            Err(_) => query
                .push("l.identifier = ")
                .push_bind(reference.to_owned()),
        };
        query
            .push(lock)
            .build_query_as()
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Layout"))
    }

    fn content(self) -> (LayoutRow, Layout) {
        let layout = Layout {
            identifier: self.layout.identifier.clone(),
            name: self.layout.name.clone(),
            html: self.html,
            translations: self.translations,
        };
        (self.layout, layout)
    }
}

fn reference(row: &LayoutRow) -> Value {
    json!({
        "object": "layout",
        "id": row.id,
        "identifier": row.identifier,
        "version": row.current_version,
    })
}

#[derive(Deserialize)]
struct Search {
    search: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Summary {
    id: Uuid,
    identifier: String,
    name: String,
    version: i32,
    translations: bool,
    workflows: i64,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
    Params(filter): Params<Search>,
) -> Result<Json<Listing<Summary>>> {
    let page = input::page(query, 20)?;
    let text = input::text("search", filter.search.as_deref().unwrap_or_default(), 200)?;
    let mut query = QueryBuilder::new(
        "select layouts.id, layouts.identifier, layouts.name, layouts.current_version as version, v.translations,
            (select count(*) from workflows w where w.content_dependencies -> 'layouts'
                @> jsonb_build_array(jsonb_build_object('identifier', layouts.identifier))) as workflows,
            layouts.created_at, layouts.updated_at
         from layouts join layout_versions v on v.layout_id = layouts.id and v.version = layouts.current_version
         where true",
    );
    if !text.is_empty() {
        let pattern = input::pattern(&text);
        query
            .push(" and (layouts.name ilike ")
            .push_bind(pattern.clone())
            .push(" or layouts.identifier ilike ")
            .push_bind(pattern)
            .push(")");
    }
    page.push(&mut query, "layouts");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows)))
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    require_development(&principal)?;
    let layout = Layout::read(body)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let row = LayoutRow::create(&mut tx, &principal, &layout).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(reference(&row))))
}

#[derive(Serialize, sqlx::FromRow)]
struct Used {
    id: String,
    name: String,
    status: String,
    version: i32,
}

async fn uses(tx: &mut Tx, identifier: &str) -> Result<Vec<Used>> {
    Ok(sqlx::query_as(
        "select distinct w.identifier as id, coalesce(w.definition ->> 'name', w.identifier) as name,
            case when coalesce((w.definition ->> 'active')::boolean, true) then 'active' else 'inactive' end as status,
            (used ->> 'version')::int as version
         from workflows w cross join lateral jsonb_array_elements(w.content_dependencies -> 'layouts') used
         where used ->> 'identifier' = $1 order by 1, 4",
    )
    .bind(identifier)
    .fetch_all(&mut **tx)
    .await?)
}

async fn retrieve(
    State(app): State<App>,
    principal: Principal,
    Path(layout): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let row = Row::find(&mut tx, &layout, "").await?;
    let workflows = uses(&mut tx, &row.layout.identifier).await?;
    tx.commit().await?;
    let mut value = reference(&row.layout);
    value["name"] = row.layout.name.into();
    value["html"] = row.html.into();
    value["translations"] = row.translations.into();
    value["workflows"] = json!(workflows);
    value["created_at"] = json!(row.layout.created_at);
    value["updated_at"] = json!(row.layout.updated_at);
    Ok(Json(value))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Changes {
    name: Option<String>,
    html: Option<String>,
    translations: Option<bool>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Path(layout): Path<String>,
    Body(changes): Body<Changes>,
) -> Result<Json<Value>> {
    require_development(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let (row, before) = Row::find(&mut tx, &layout, " for update of l")
        .await?
        .content();
    let layout = Layout {
        name: changes.name.unwrap_or_else(|| before.name.clone()),
        html: changes.html.unwrap_or_else(|| before.html.clone()),
        translations: changes.translations.unwrap_or(before.translations),
        identifier: before.identifier.clone(),
    }
    .check()?;
    let row = store(&mut tx, &principal, row, &before, &layout).await?;
    tx.commit().await?;
    Ok(Json(reference(&row)))
}

async fn store(
    tx: &mut Tx,
    principal: &Principal,
    row: LayoutRow,
    before: &Layout,
    after: &Layout,
) -> Result<LayoutRow> {
    if before.html != after.html || before.translations != after.translations {
        return save_layout(tx, principal, after).await;
    }
    if before.name != after.name {
        sqlx::query("update layouts set name = $2, updated_at = now() where id = $1")
            .bind(row.id)
            .bind(&after.name)
            .execute(&mut **tx)
            .await?;
        let metadata = json!({"name": after.name});
        audit::record(tx, principal, "layout.updated", row.id, metadata).await?;
    }
    Ok(row)
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    Path(layout): Path<String>,
) -> Result<Json<Value>> {
    require_development(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let row = Row::find(&mut tx, &layout, " for update of l")
        .await?
        .layout;
    let mut names: Vec<String> = uses(&mut tx, &row.identifier)
        .await?
        .into_iter()
        .map(|used| format!("`{}`", used.name))
        .collect();
    names.dedup();
    names.truncate(NAMED);
    if !names.is_empty() {
        return Err(ApiError::conflict(
            "resource_in_use",
            format!("These workflows use this layout: {}.", names.join(", ")),
        )
        .hint("Give the workflows another layout, then delete this one."));
    }
    keep_last_version(
        &mut tx,
        &principal,
        "layout",
        &row.identifier,
        row.current_version,
    )
    .await?;
    sqlx::query("delete from layouts where id = $1")
        .bind(row.id)
        .execute(&mut *tx)
        .await?;
    let metadata = json!({"name": row.name, "identifier": row.identifier});
    audit::record(&mut tx, &principal, "layout.deleted", row.id, metadata).await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "layout", "id": row.id, "deleted": true}),
    ))
}

pub async fn keep_last_version(
    tx: &mut Tx,
    principal: &Principal,
    kind: &str,
    identifier: &str,
    version: i32,
) -> Result<()> {
    sqlx::query(
        "insert into deleted_content(org_id, environment_id, kind, identifier, last_version) values ($1, $2, $3, $4, $5)
         on conflict (org_id, environment_id, kind, identifier) do update set last_version = excluded.last_version",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(kind)
    .bind(identifier)
    .bind(version)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Version {
    id: Uuid,
    version: i32,
    translations: bool,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
}

async fn versions(
    State(app): State<App>,
    principal: Principal,
    Path(layout): Path<String>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let layout = Row::find(&mut tx, &layout, "").await?.layout;
    let mut query = QueryBuilder::new(
        "select id, version, translations, created_by, created_at from layout_versions where layout_id = ",
    );
    query.push_bind(layout.id);
    page.push(&mut query, "layout_versions");
    let rows: Vec<Version> = query.build_query_as().fetch_all(&mut *tx).await?;
    let ids = rows.iter().filter_map(|row| row.created_by).collect();
    let authors = Authors::load(&app, tx, ids).await?;
    Ok(Json(page.finish(rows).map(|row| {
        json!({
            "id": row.id,
            "version": row.version,
            "current": row.version == layout.current_version,
            "translations": row.translations,
            "created_by": authors.json(row.created_by),
            "created_at": row.created_at,
        })
    })))
}

async fn restore(
    State(app): State<App>,
    principal: Principal,
    Path((layout, version)): Path<(String, i32)>,
) -> Result<Json<Value>> {
    require_development(&principal)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let (row, before) = Row::find(&mut tx, &layout, " for update of l")
        .await?
        .content();
    let (html, translations): (String, bool) = sqlx::query_as(
        "select html, translations from layout_versions where layout_id = $1 and version = $2",
    )
    .bind(row.id)
    .bind(version)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Layout version"))?;
    let layout = Layout {
        identifier: before.identifier.clone(),
        name: before.name.clone(),
        html,
        translations,
    };
    let row = store(&mut tx, &principal, row, &before, &layout).await?;
    tx.commit().await?;
    Ok(Json(reference(&row)))
}

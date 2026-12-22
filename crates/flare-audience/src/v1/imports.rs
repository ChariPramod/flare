use super::name;
use crate::{
    audit,
    imports::{
        Column, Plan, Target,
        rows::Rows,
        store::{keep_opt_outs, store},
        table::{Format, MAX_BYTES, Source, Table, refuse},
    },
    input,
    properties::{Definitions, is_key},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use flare_core::{
    ApiError, App, Principal, Result,
    db::Tx,
    extract::parse_value,
    v1::{Body, bad_request},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

const MAX_ERRORS: usize = 50;
const MAX_MESSAGE: usize = 500;
const SAMPLE: usize = 5;
const LEGACY_SAMPLE: usize = 3;

type Mapping = BTreeMap<String, String>;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/contacts/import", post(import))
        .route("/v1/contacts/import/preview", post(preview))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyPreview {
    csv: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyImport {
    csv: String,
    mapping: Mapping,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    source: Source,
    #[serde(default, deserialize_with = "input::given")]
    mapping: Option<Mapping>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    source: Source,
    mapping: Mapping,
    #[serde(default, deserialize_with = "input::given")]
    list_id: Option<Uuid>,
    #[serde(default, deserialize_with = "input::given")]
    list_name: Option<String>,
    #[serde(default)]
    skip_invalid: bool,
}

fn parse<T: DeserializeOwned>(body: Value) -> Result<T> {
    parse_value(body).map_err(bad_request)
}

fn malformed<T>(message: &str) -> Result<T> {
    refuse(message).map_err(bad_request)
}

fn legacy_source(csv: String) -> Result<Source> {
    if csv.len() > MAX_BYTES {
        return malformed("Contact files must be at most 2 MiB");
    }
    Ok(Source {
        format: Format::Csv,
        data: csv,
        sheet: None,
    })
}

fn check_source(source: &Source) -> Result<()> {
    if source.data.is_empty() || source.data.len() > 4 * MAX_BYTES.div_ceil(3) {
        return malformed("The `source.data` must hold a file of at most 2 MiB");
    }
    match &source.sheet {
        Some(_) if source.format != Format::Xlsx => malformed("Only Excel files have sheets"),
        Some(sheet) if !(1..=120).contains(&sheet.chars().count()) => {
            malformed("The `source.sheet` must have between 1 and 120 characters")
        }
        _ => Ok(()),
    }
}

fn check_mapping(mapping: &Mapping) -> Result<()> {
    let fits = |text: &str, most| (1..=most).contains(&text.chars().count());
    if mapping
        .iter()
        .all(|(header, target)| fits(header, 120) && fits(target, 100))
    {
        return Ok(());
    }
    malformed("The `mapping` names a column of at most 120 characters for each contact field")
}

async fn read(source: Source) -> Result<Table> {
    tokio::task::spawn_blocking(move || Table::read(&source))
        .await
        .map_err(ApiError::internal)?
}

fn target(name: &str, definitions: &Definitions) -> Result<Target> {
    Ok(match name {
        "email" => Target::Email,
        "first_name" => Target::FirstName,
        "last_name" => Target::LastName,
        "unsubscribed" => Target::Unsubscribed,
        _ => {
            let Some(key) = name.strip_prefix("properties.").filter(|key| is_key(key)) else {
                return refuse(format!("Unknown mapped field {name}"));
            };
            let Some(kind) = definitions.get(key) else {
                return refuse(format!("Define contact property {key} first"));
            };
            Target::Property {
                key: key.to_owned(),
                kind,
            }
        }
    })
}

async fn plan(tx: &mut Tx, headers: &[String], mapping: &Mapping) -> Result<Plan> {
    let distinct: HashSet<&String> = mapping.values().collect();
    let positions: Option<Vec<usize>> = mapping
        .keys()
        .map(|header| headers.iter().position(|name| name == header))
        .collect();
    let positions = positions.filter(|_| {
        distinct.len() == mapping.len() && distinct.iter().any(|name| *name == "email")
    });
    let Some(positions) = positions else {
        return refuse("Map one email column and distinct contact fields");
    };
    let definitions = Definitions::load(tx).await?;
    let columns = positions
        .into_iter()
        .zip(mapping.values())
        .map(|(index, name)| {
            Ok(Column {
                index,
                target: target(name, &definitions)?,
            })
        })
        .collect::<Result<_>>()?;
    Ok(Plan {
        columns,
        width: Some(headers.len()),
        exact: true,
        ..Plan::default()
    })
}

fn gather<'a>(table: &Table, plan: &'a Plan) -> Rows<'a> {
    let mut rows = Rows::new(plan);
    for (line, row) in table.lines.iter().zip(&table.rows) {
        rows.add(*line, &row.iter().map(String::as_str).collect::<Vec<_>>());
    }
    rows
}

#[derive(Serialize)]
struct RowError {
    row: i64,
    message: String,
}

#[derive(Serialize)]
struct Validation {
    valid: usize,
    duplicates: usize,
    errors: Vec<RowError>,
    error_count: usize,
    existing: i64,
    skipped_deleted: i64,
    opt_outs: usize,
}

async fn validate(tx: &mut Tx, rows: &Rows<'_>) -> Result<Validation> {
    let (existing, skipped_deleted) = sqlx::query_as(
        "select count(*) filter (where deleted_at is null), count(*) filter (where deleted_at is not null)
         from contacts where email = any($1)",
    )
    .bind(rows.emails())
    .fetch_one(&mut **tx)
    .await?;
    Ok(Validation {
        valid: rows.valid,
        duplicates: rows.duplicates,
        errors: rows
            .failures
            .iter()
            .take(MAX_ERRORS)
            .map(|failure| RowError {
                row: failure.line,
                message: failure.message.chars().take(MAX_MESSAGE).collect(),
            })
            .collect(),
        error_count: rows.failures.len(),
        existing,
        skipped_deleted,
        opt_outs: rows.opt_outs(),
    })
}

#[derive(Serialize)]
struct Previewed {
    headers: Vec<String>,
    sample: Vec<Vec<String>>,
    rows: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    sheets: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sheet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    validation: Option<Validation>,
}

impl Previewed {
    fn new(table: Table, sample: usize, validation: Option<Validation>) -> Self {
        let rows = table.rows.len();
        let (sheets, sheet) = table
            .sheets
            .map(|sheets| (sheets.names, sheets.chosen))
            .unzip();
        Self {
            headers: table.headers,
            sample: table.rows.into_iter().take(sample).collect(),
            rows,
            sheets,
            sheet,
            validation,
        }
    }
}

async fn preview(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Previewed>)> {
    if body.get("csv").is_some() {
        let body: LegacyPreview = parse(body)?;
        let table = read(legacy_source(body.csv)?).await?;
        let previewed = Previewed::new(table, LEGACY_SAMPLE, None);
        return Ok((StatusCode::CREATED, Json(previewed)));
    }
    let body: Preview = parse(body)?;
    check_source(&body.source)?;
    if let Some(mapping) = &body.mapping {
        check_mapping(mapping)?;
    }
    let table = read(body.source).await?;
    let validation = match body.mapping {
        Some(mapping) => {
            let mut tx = app.tenant(principal.tenant).await?;
            let plan = plan(&mut tx, &table.headers, &mapping).await?;
            Some(validate(&mut tx, &gather(&table, &plan)).await?)
        }
        None => None,
    };
    let previewed = Previewed::new(table, SAMPLE, validation);
    Ok((StatusCode::CREATED, Json(previewed)))
}

#[derive(Serialize)]
struct Imported {
    imported: usize,
    duplicates: usize,
    created: usize,
    updated: usize,
    skipped_deleted: usize,
    skipped_invalid: usize,
    opt_outs_kept: usize,
    list_id: Option<Uuid>,
    list_name: Option<String>,
}

enum Destination {
    Existing(Uuid),
    Named(String),
}

async fn open_list(
    tx: &mut Tx,
    principal: &Principal,
    destination: Destination,
) -> Result<(Uuid, String)> {
    match destination {
        Destination::Existing(id) => sqlx::query_as(
            "update contact_lists set updated_at = now() where id = $1 returning id, name",
        )
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Contact list")),
        Destination::Named(name) => {
            let (id, created): (Uuid, bool) = sqlx::query_as(
                "insert into contact_lists(org_id, environment_id, name) values ($1, $2, $3)
                 on conflict (org_id, environment_id, name) do update set updated_at = now() returning id, xmax = 0",
            )
            .bind(principal.tenant.org_id)
            .bind(principal.tenant.environment_id)
            .bind(&name)
            .fetch_one(&mut **tx)
            .await?;
            if created {
                let metadata = json!({"name": name, "dynamic": false});
                audit::record(tx, principal, "segment.created", id, metadata).await?;
            }
            Ok((id, name))
        }
    }
}

async fn bring_in(
    app: &App,
    principal: &Principal,
    source: Source,
    mapping: &Mapping,
    destination: Option<Destination>,
    skip_invalid: bool,
) -> Result<Imported> {
    let table = read(source).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut plan = plan(&mut tx, &table.headers, mapping).await?;
    let rows = gather(&table, &plan);
    let (duplicates, skipped_invalid, opt_outs_kept) =
        (rows.duplicates, rows.failures.len(), rows.opt_outs());
    if let Some(first) = rows.failures.first().filter(|_| !skip_invalid) {
        let more = match skipped_invalid {
            1 => String::new(),
            count => format!(" ({count} invalid rows; no contacts imported)"),
        };
        return refuse(format!("Row {}: {}{more}", first.line, first.message));
    }
    let (contacts, opt_outs) = rows.finish();
    if contacts.is_empty() && opt_outs.is_empty() {
        return refuse("No row in this file can be imported");
    }
    let list = match destination {
        Some(destination) => Some(open_list(&mut tx, principal, destination).await?),
        None => None,
    };
    plan.segments = list.iter().map(|(id, _)| *id).collect();
    let counts = store(app, &mut tx, principal.tenant, &plan, &contacts).await?;
    keep_opt_outs(&mut tx, principal.tenant, &opt_outs).await?;
    tx.commit().await?;
    let (list_id, list_name) = list.unzip();
    Ok(Imported {
        imported: counts.created + counts.updated,
        duplicates,
        created: counts.created,
        updated: counts.updated,
        skipped_deleted: counts.skipped,
        skipped_invalid,
        opt_outs_kept,
        list_id,
        list_name,
    })
}

async fn import_legacy(
    app: &App,
    principal: &Principal,
    body: LegacyImport,
) -> Result<Json<Value>> {
    let count = body.mapping.len();
    let mapping: Mapping = body
        .mapping
        .into_iter()
        .map(|(header, target)| {
            let header = header.trim_start_matches('\u{feff}').trim();
            (header.to_owned(), target)
        })
        .collect();
    if mapping.len() < count {
        return refuse("Mapped column headers must be distinct after trimming");
    }
    let source = legacy_source(body.csv)?;
    let done = bring_in(app, principal, source, &mapping, None, false).await?;
    Ok(Json(
        json!({"imported": done.imported, "duplicates": done.duplicates}),
    ))
}

async fn import(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Value>,
) -> Result<(StatusCode, Json<Value>)> {
    if body.get("csv").is_some() {
        let done = import_legacy(&app, &principal, parse(body)?).await?;
        return Ok((StatusCode::CREATED, done));
    }
    let body: Import = parse(body)?;
    check_source(&body.source)?;
    check_mapping(&body.mapping)?;
    let destination = match (body.list_id, body.list_name) {
        (Some(_), Some(_)) => {
            return malformed("Choose an existing list or a new list name");
        }
        (Some(id), None) => Some(Destination::Existing(id)),
        (None, Some(text)) => Some(Destination::Named(name(&text)?)),
        (None, None) => None,
    };
    let done = bring_in(
        &app,
        &principal,
        body.source,
        &body.mapping,
        destination,
        body.skip_invalid,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(serde_json::to_value(done)?)))
}

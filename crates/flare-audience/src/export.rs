use crate::{
    properties::Definitions,
    search::{BLOCKED_REASON, Search},
};
use axum::{
    Router,
    body::Body,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{ApiError, App, Params, Principal, Result, Tenant, db::Tx, page::Cursor};
use futures::{StreamExt, TryStreamExt, stream};
use serde_json::{Map, Value};
use sqlx::QueryBuilder;
use uuid::Uuid;

const PAGE: i64 = 1000;
const MAX_LEGACY: i64 = 50_000;

pub fn router() -> Router<App> {
    Router::new().route("/contacts/export", get(download))
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Source {
    Id,
    Email,
    FirstName,
    LastName,
    Unsubscribed,
    UnsubscribedAt,
    BlockedReason,
    CreatedAt,
    Property(String),
}

struct Column {
    title: String,
    source: Source,
}

const FIELDS: [(&str, Source); 8] = [
    ("id", Source::Id),
    ("email", Source::Email),
    ("first_name", Source::FirstName),
    ("last_name", Source::LastName),
    ("unsubscribed", Source::Unsubscribed),
    ("unsubscribed_at", Source::UnsubscribedAt),
    ("blocked_reason", Source::BlockedReason),
    ("created_at", Source::CreatedAt),
];

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Csv,
    JsonLines,
}

#[derive(sqlx::FromRow)]
struct Person {
    id: Uuid,
    email: String,
    first_name: String,
    last_name: String,
    properties: Value,
    unsubscribed: bool,
    unsubscribed_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    blocked_reason: Option<String>,
}

fn time(at: DateTime<Utc>) -> Value {
    at.to_rfc3339_opts(SecondsFormat::Millis, true).into()
}

impl Person {
    fn value(&self, source: &Source) -> Value {
        match source {
            Source::Id => self.id.to_string().into(),
            Source::Email => self.email.as_str().into(),
            Source::FirstName => self.first_name.as_str().into(),
            Source::LastName => self.last_name.as_str().into(),
            Source::Unsubscribed => self.unsubscribed.into(),
            Source::UnsubscribedAt => self.unsubscribed_at.map_or(Value::Null, time),
            Source::BlockedReason => self.blocked_reason.clone().into(),
            Source::CreatedAt => time(self.created_at),
            Source::Property(name) => self.properties[name].clone(),
        }
    }
}

fn cell(value: &Value) -> String {
    let text = match value {
        Value::Null => String::new(),
        Value::String(text) if text.trim_start().starts_with(['=', '+', '-', '@']) => {
            format!("'{text}")
        }
        Value::String(text) => text.clone(),
        Value::Number(number) => match number.as_f64() {
            Some(float) if number.is_f64() => float.to_string(),
            _ => number.to_string(),
        },
        other => other.to_string(),
    };
    format!("\"{}\"", text.replace('"', "\"\""))
}

fn line(cells: impl Iterator<Item = Value>) -> String {
    cells
        .map(|value| cell(&value))
        .collect::<Vec<_>>()
        .join(",")
}

impl Format {
    fn header(self, columns: &[Column]) -> String {
        match self {
            Self::Csv => line(columns.iter().map(|column| column.title.as_str().into())),
            Self::JsonLines => String::new(),
        }
    }

    fn row(self, columns: &[Column], person: &Person) -> String {
        match self {
            Self::Csv => {
                let values = columns.iter().map(|column| person.value(&column.source));
                format!("\r\n{}", line(values))
            }
            Self::JsonLines => {
                let fields: Map<String, Value> = columns
                    .iter()
                    .map(|column| (column.title.clone(), person.value(&column.source)))
                    .collect();
                format!("{}\n", Value::Object(fields))
            }
        }
    }

    fn headers(self) -> [(header::HeaderName, &'static str); 2] {
        let (kind, disposition) = match self {
            Self::Csv => (
                "text/csv; charset=utf-8",
                "attachment; filename=\"contacts.csv\"",
            ),
            Self::JsonLines => (
                "application/x-ndjson",
                "attachment; filename=\"contacts.jsonl\"",
            ),
        };
        [
            (header::CONTENT_TYPE, kind),
            (header::CONTENT_DISPOSITION, disposition),
        ]
    }
}

async fn page(tx: &mut Tx, search: &Search, cursor: Cursor) -> Result<Vec<Person>> {
    let mut query = QueryBuilder::new(
        "select id, email, first_name, last_name, properties, unsubscribed, unsubscribed_at, created_at, ",
    );
    query.push(BLOCKED_REASON);
    query.push(" as blocked_reason from contacts where ");
    search.push(tx, &mut query).await?;
    search.push_page(&mut query, cursor, PAGE);
    Ok(query.build_query_as().fetch_all(&mut **tx).await?)
}

struct Reading {
    app: App,
    tenant: Tenant,
    search: Search,
    format: Format,
    columns: Vec<Column>,
    next: Option<Vec<Person>>,
}

impl Reading {
    async fn advance(mut self) -> Result<Option<(String, Self)>> {
        let Some(people) = self.next.take() else {
            return Ok(None);
        };
        let text = people
            .iter()
            .map(|person| self.format.row(&self.columns, person))
            .collect();
        if let Some(last) = people.last()
            && people.len() as i64 == PAGE
        {
            let mut tx = self.app.tenant(self.tenant).await?;
            self.next = Some(page(&mut tx, &self.search, Cursor::After(last.id)).await?);
        }
        Ok(Some((text, self)))
    }
}

pub async fn legacy(app: &App, tenant: Tenant, mut tx: Tx, search: Search) -> Result<Response> {
    let mut query = QueryBuilder::new("select count(*) from (select 1 from contacts where ");
    search.push(&mut tx, &mut query).await?;
    query.push(" limit ");
    query.push_bind(MAX_LEGACY + 1);
    query.push(") as found");
    let found: i64 = query.build_query_scalar().fetch_one(&mut *tx).await?;
    if found > MAX_LEGACY {
        return Err(ApiError::validation(
            "An export holds up to 50,000 contacts. Choose a list or a segment to export fewer.",
        ));
    }
    let columns = FIELDS
        .into_iter()
        .filter(|(_, source)| *source != Source::Id)
        .map(|(name, source)| Column {
            title: if name == "created_at" {
                "added_at"
            } else {
                name
            }
            .into(),
            source,
        })
        .chain(properties(&mut tx).await?.into_iter().map(|name| Column {
            title: name.clone(),
            source: Source::Property(name),
        }))
        .collect();
    send(app, tenant, tx, search, Format::Csv, columns).await
}

async fn properties(tx: &mut Tx) -> Result<Vec<String>> {
    Ok(
        sqlx::query_scalar("select name from contact_properties order by name")
            .fetch_all(&mut **tx)
            .await?,
    )
}

fn choose(wanted: &str, definitions: &Definitions) -> Result<Vec<Column>> {
    let mut columns: Vec<Column> = Vec::new();
    for title in wanted
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let source = FIELDS
            .into_iter()
            .find(|(name, _)| *name == title)
            .map(|(_, source)| source)
            .or_else(|| {
                let name = title.strip_prefix("properties.")?;
                definitions.get(name)?;
                Some(Source::Property(name.to_owned()))
            })
            .ok_or_else(|| {
                let names: Vec<&str> = FIELDS.iter().map(|(name, _)| *name).collect();
                ApiError::validation(format!("There is no column `{title:.100}` to export.")).hint(
                    format!("Choose from {} and properties.<key>.", names.join(", ")),
                )
            })?;
        if columns.iter().all(|column| column.source != source) {
            columns.push(Column {
                title: title.to_owned(),
                source,
            });
        }
    }
    if columns.is_empty() {
        return Err(ApiError::validation("Name at least one column to export."));
    }
    Ok(columns)
}

async fn download(
    State(app): State<App>,
    principal: Principal,
    Params(params): Params<Vec<(String, String)>>,
) -> Result<Response> {
    let mut format = Format::Csv;
    let mut wanted = None;
    let mut filters = Vec::new();
    for (key, value) in params {
        match (key.as_str(), value.as_str()) {
            ("format", "csv") => format = Format::Csv,
            ("format", "jsonl") => format = Format::JsonLines,
            ("format", _) => {
                return Err(ApiError::validation("The `format` must be csv or jsonl."));
            }
            ("columns", _) => wanted = Some(value),
            _ => filters.push((key, value)),
        }
    }
    let (search, unknown) = Search::parse(filters)?;
    if let Some(name) = unknown.first() {
        return Err(ApiError::validation(format!(
            "`{name:.60}` is not a filter, so the export would hold more contacts than you expect."
        )));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let columns = match wanted {
        Some(wanted) => choose(&wanted, &Definitions::load(&mut tx).await?)?,
        None => FIELDS
            .into_iter()
            .map(|(name, source)| Column {
                title: name.into(),
                source,
            })
            .chain(properties(&mut tx).await?.into_iter().map(|name| Column {
                title: format!("properties.{name}"),
                source: Source::Property(name),
            }))
            .collect(),
    };
    send(&app, principal.tenant, tx, search, format, columns).await
}

async fn send(
    app: &App,
    tenant: Tenant,
    mut tx: Tx,
    search: Search,
    format: Format,
    columns: Vec<Column>,
) -> Result<Response> {
    let first = page(&mut tx, &search, Cursor::Start).await?;
    tx.commit().await?;
    let header = format.header(&columns);
    let reading = Reading {
        app: app.clone(),
        tenant,
        search,
        format,
        columns,
        next: Some(first),
    };
    let rows = stream::try_unfold(reading, Reading::advance)
        .inspect_err(|error| tracing::error!(%error, "contact export stopped"));
    let body = stream::once(async { Ok(header) }).chain(rows);
    Ok((format.headers(), Body::from_stream(body)).into_response())
}

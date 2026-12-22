use super::{Column, Plan, Target};
use crate::{
    audit,
    properties::{self, Definitions, Kind},
    segments,
    topics::{self, Choice},
};
use axum::{
    Json,
    extract::{Multipart, State, multipart::MultipartError, multipart::MultipartRejection},
    http::StatusCode,
};
use csv::{ByteRecord, ReaderBuilder};
use flare_core::{ApiError, App, Principal, Result, Tenant, cause, db::Tx, extract::parse_json};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

const MAX_FILE: usize = 100 * 1024 * 1024;
const MAX_FIELD: usize = 256 * 1024;
const MAX_PROPERTIES: usize = 100;
const PART: usize = 1024 * 1024;

fn too_large(message: &str) -> ApiError {
    ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "validation_error", message)
}

fn broken(error: &MultipartError) -> ApiError {
    ApiError::new(error.status(), "validation_error", error.body_text())
}

struct Intake<'a> {
    app: &'a App,
    tenant: Tenant,
    import: Uuid,
    pending: Vec<u8>,
    size: usize,
    header: Option<(Vec<String>, u8)>,
    line: u64,
    parts: i32,
    total: i32,
}

fn delimiter(data: &[u8]) -> u8 {
    let first = data.split(|byte| *byte == b'\n').next().unwrap_or_default();
    let count = |wanted: u8| first.iter().filter(|byte| **byte == wanted).count();
    b",;\t"
        .iter()
        .copied()
        .rev()
        .max_by_key(|candidate| count(*candidate))
        .unwrap_or(b',')
}

fn unclosed_quote(data: &[u8], delimiter: u8) -> Option<u64> {
    let mut bytes = data.iter().copied().peekable();
    let ends_field = |byte: u8| [delimiter, b'\r', b'\n'].contains(&byte);
    let (mut line, mut opened, mut field_start) = (0, None, true);
    while let Some(byte) = bytes.next() {
        line += u64::from(byte == b'\n');
        match opened {
            None => {
                if field_start && byte == b'"' {
                    opened = Some(line);
                }
                field_start = ends_field(byte);
            }
            Some(start) if byte == b'"' && bytes.next_if_eq(&b'"').is_none() => {
                let closed = bytes.peek().is_none_or(|next| ends_field(*next));
                if !closed && line > start {
                    return Some(start);
                }
                opened = None;
            }
            Some(_) => {}
        }
    }
    opened
}

fn check_quotes(data: &[u8], delimiter: u8, first_line: u64) -> Result<()> {
    match unclosed_quote(data, delimiter) {
        Some(line) => Err(ApiError::validation(format!(
            "The quote opened at line {} is never closed.",
            first_line + line
        ))
        .hint("Close it, or write a quote inside a quoted value twice.")),
        None => Ok(()),
    }
}

fn unreadable(error: csv::Error) -> ApiError {
    ApiError::validation(format!("The file is not valid CSV: {error}"))
}

impl Intake<'_> {
    async fn push(&mut self, chunk: &[u8]) -> Result<()> {
        self.size += chunk.len();
        if self.size > MAX_FILE {
            return Err(too_large("The CSV file can have at most 100 MB."));
        }
        self.pending.extend_from_slice(chunk);
        while self.pending.len() >= PART && self.flush(false).await? {}
        Ok(())
    }

    fn read_header(&mut self) -> Result<()> {
        if self.pending.starts_with(b"\xef\xbb\xbf") {
            self.pending.drain(..3);
        }
        let delimiter = delimiter(&self.pending);
        let mut reader = ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter)
            .from_reader(self.pending.as_slice());
        let mut record = ByteRecord::new();
        if !reader.read_byte_record(&mut record).map_err(unreadable)? {
            return Err(ApiError::validation(
                "The CSV file is empty. Its first line must name the columns.",
            ));
        }
        let names = record
            .iter()
            .map(|name| String::from_utf8_lossy(name).trim().to_owned())
            .collect();
        let (end, line) = (reader.position().byte() as usize, reader.position().line());
        check_quotes(&self.pending[..end], delimiter, 1)?;
        self.pending.drain(..end);
        self.line = line;
        self.header = Some((names, delimiter));
        Ok(())
    }

    async fn flush(&mut self, last: bool) -> Result<bool> {
        if self.header.is_none() {
            self.read_header()?;
        }
        let delimiter = self
            .header
            .as_ref()
            .map_or(b',', |(_, delimiter)| *delimiter);
        let mut reader = ReaderBuilder::new()
            .has_headers(false)
            .flexible(true)
            .delimiter(delimiter)
            .from_reader(self.pending.as_slice());
        let mut record = ByteRecord::new();
        let (mut records, mut cut, mut cut_line, mut full) = (0, 0, 1, false);
        while reader.read_byte_record(&mut record).map_err(unreadable)? {
            if let Some(position) = record.position() {
                cut = position.byte() as usize;
                cut_line = position.line();
            }
            if records > 0 && cut >= PART {
                full = true;
                break;
            }
            records += 1;
        }
        if !full {
            if last {
                cut = self.pending.len();
            } else {
                records -= 1;
            }
        }
        if records <= 0 {
            return if !last && self.pending.len() >= 2 * PART {
                Err(ApiError::validation(format!(
                    "The row at line {} is too long. Check for an unclosed quote.",
                    self.line
                )))
            } else {
                Ok(false)
            };
        }
        check_quotes(&self.pending[..cut], delimiter, self.line)?;
        let rest = self.pending.split_off(cut);
        let data = std::mem::replace(&mut self.pending, rest);
        let mut tx = self.app.tenant(self.tenant).await?;
        sqlx::query(
            "insert into contact_import_parts(org_id, environment_id, import_id, position, first_line, data)
             values ($1, $2, $3, $4, $5, $6)",
        )
        .bind(self.tenant.org_id)
        .bind(self.tenant.environment_id)
        .bind(self.import)
        .bind(self.parts)
        .bind(self.line as i64)
        .bind(data)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        self.parts += 1;
        self.total += records;
        self.line += cut_line - 1;
        Ok(true)
    }
}

#[derive(Debug, Deserialize)]
struct PropertyColumn {
    column: String,
    #[serde(default)]
    r#type: Option<Kind>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ColumnMap {
    email: String,
    #[serde(default, alias = "firstName")]
    first_name: Option<String>,
    #[serde(default, alias = "lastName")]
    last_name: Option<String>,
    #[serde(default)]
    unsubscribed: Option<String>,
    #[serde(default)]
    properties: BTreeMap<String, PropertyColumn>,
}

#[derive(Deserialize)]
struct SegmentRef {
    id: Uuid,
}

#[derive(Default)]
struct Fields {
    map: Option<ColumnMap>,
    skip_existing: Option<bool>,
    segments: Vec<SegmentRef>,
    topics: Vec<Choice>,
}

impl Fields {
    fn set(&mut self, name: &str, value: &[u8]) -> Result<()> {
        let within = |mut error: ApiError| {
            error.message = format!("Invalid `{name}`: {}", error.message);
            error
        };
        match name {
            "column_map" => self.map = Some(parse_json(value).map_err(within)?),
            "segments" => self.segments = parse_json(value).map_err(within)?,
            "topics" => self.topics = parse_json(value).map_err(within)?,
            "on_conflict" => {
                self.skip_existing = Some(match value.trim_ascii() {
                    b"skip" => true,
                    b"upsert" => false,
                    _ => {
                        return Err(ApiError::validation(
                            "The `on_conflict` must be `upsert` or `skip`.",
                        ));
                    }
                });
            }
            _ => {
                return Err(ApiError::validation(format!(
                    "Unknown field `{name:.60}`. Use file, column_map, on_conflict, segments and topics."
                )));
            }
        }
        Ok(())
    }
}

fn locate(header: &[String], name: &str) -> Result<usize> {
    let name = name.trim();
    header
        .iter()
        .position(|column| column == name)
        .or_else(|| {
            header
                .iter()
                .position(|column| column.eq_ignore_ascii_case(name))
        })
        .ok_or_else(|| {
            ApiError::validation(format!(
                "The file has no column named `{name:.100}`. Its columns are: {:.500}.",
                header.join(", ")
            ))
        })
}

fn guess(header: &[String], definitions: &Definitions) -> Result<Vec<Column>> {
    let mut columns: Vec<Column> = Vec::new();
    for (index, name) in header.iter().enumerate() {
        let plain = name.to_ascii_lowercase().replace([' ', '-', '_'], "");
        let target = match plain.as_str() {
            "email" | "emailaddress" | "mail" => Target::Email,
            "firstname" | "givenname" => Target::FirstName,
            "lastname" | "surname" | "familyname" => Target::LastName,
            "unsubscribed" => Target::Unsubscribed,
            _ => match definitions.get(name) {
                Some(kind) => Target::Property {
                    key: name.clone(),
                    kind,
                },
                None => continue,
            },
        };
        if columns.iter().all(|column| column.target != target) {
            columns.push(Column { index, target });
        }
    }
    if columns.iter().all(|column| column.target != Target::Email) {
        return Err(ApiError::validation(format!(
            "No column looks like an email address. Name it in `column_map`. The columns are: {:.500}.",
            header.join(", ")
        )));
    }
    Ok(columns)
}

async fn map_columns(
    tx: &mut Tx,
    tenant: Tenant,
    header: &[String],
    map: Option<ColumnMap>,
) -> Result<Vec<Column>> {
    let definitions = Definitions::load(tx).await?;
    let Some(map) = map else {
        return guess(header, &definitions);
    };
    if map.properties.len() > MAX_PROPERTIES {
        return Err(ApiError::validation(format!(
            "Map at most {MAX_PROPERTIES} properties."
        )));
    }
    let mut columns = vec![Column {
        index: locate(header, &map.email)?,
        target: Target::Email,
    }];
    for (name, target) in [
        (map.first_name, Target::FirstName),
        (map.last_name, Target::LastName),
        (map.unsubscribed, Target::Unsubscribed),
    ] {
        if let Some(name) = name {
            columns.push(Column {
                index: locate(header, &name)?,
                target,
            });
        }
    }
    for (key, column) in map.properties {
        properties::check_key(&key)?;
        let kind = match (definitions.get(&key), column.r#type) {
            (Some(kind), Some(wanted)) if kind != wanted => {
                return Err(ApiError::validation(format!(
                    "The contact property `{key}` already exists with another type."
                )));
            }
            (Some(kind), _) => kind,
            (None, wanted) => {
                let kind = wanted.unwrap_or(Kind::String);
                sqlx::query(
                    "insert into contact_properties(org_id, environment_id, name, type) values ($1, $2, $3, $4)
                     on conflict do nothing",
                )
                .bind(tenant.org_id)
                .bind(tenant.environment_id)
                .bind(&key)
                .bind(kind)
                .execute(&mut **tx)
                .await?;
                kind
            }
        };
        columns.push(Column {
            index: locate(header, &column.column)?,
            target: Target::Property { key, kind },
        });
    }
    Ok(columns)
}

async fn receive(intake: &mut Intake<'_>, mut multipart: Multipart) -> Result<Fields> {
    let mut fields = Fields::default();
    let mut file = false;
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|error| broken(&error))?
    {
        let name = field.name().unwrap_or_default().to_owned();
        if name == "file" {
            if file {
                return Err(ApiError::validation("Send one `file` per import."));
            }
            file = true;
            while let Some(chunk) = field.chunk().await.map_err(|error| broken(&error))? {
                intake.push(&chunk).await?;
            }
            while intake.flush(true).await? {}
            continue;
        }
        let mut value = Vec::new();
        while let Some(chunk) = field.chunk().await.map_err(|error| broken(&error))? {
            if value.len() + chunk.len() > MAX_FIELD {
                return Err(too_large(&format!("The `{name:.60}` field is too long.")));
            }
            value.extend_from_slice(&chunk);
        }
        fields.set(&name, &value)?;
    }
    if !file {
        return Err(ApiError::missing_field("file"));
    }
    if intake.total == 0 {
        return Err(ApiError::validation(
            "The CSV file has no rows below its header.",
        ));
    }
    Ok(fields)
}

async fn queue(intake: Intake<'_>, principal: &Principal, fields: Fields) -> Result<()> {
    let (header, delimiter) = intake
        .header
        .ok_or_else(|| ApiError::validation("The CSV file is empty."))?;
    let mut tx = intake.app.tenant(intake.tenant).await?;
    let segments: Vec<Uuid> = fields.segments.iter().map(|segment| segment.id).collect();
    segments::require_static(&mut tx, &segments).await?;
    let plan = Plan {
        delimiter,
        columns: map_columns(&mut tx, intake.tenant, &header, fields.map).await?,
        skip_existing: fields.skip_existing.unwrap_or(true),
        topics: topics::require_all(&mut tx, &fields.topics).await?,
        segments,
        width: Some(header.len()),
        exact: false,
        actor: Some(cause::current()),
    };
    sqlx::query(
        "update contact_imports set status = 'queued', plan = $2, total = $3, parts = $4 where id = $1",
    )
    .bind(intake.import)
    .bind(serde_json::to_value(plan)?)
    .bind(intake.total)
    .bind(intake.parts)
    .execute(&mut *tx)
    .await?;
    audit::record(
        &mut tx,
        principal,
        "contact_import.created",
        intake.import,
        json!({"rows": intake.total}),
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    multipart: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<Value>)> {
    let multipart = multipart.map_err(|error| {
        ApiError::new(error.status(), "validation_error", error.body_text())
            .hint("Send the import as multipart/form-data with a `file` field.")
    })?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let id: Uuid = sqlx::query_scalar(
        "insert into contact_imports(org_id, environment_id) values ($1, $2) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut intake = Intake {
        app: &app,
        tenant,
        import: id,
        pending: Vec::new(),
        size: 0,
        header: None,
        line: 1,
        parts: 0,
        total: 0,
    };
    let result = match receive(&mut intake, multipart).await {
        Ok(fields) => queue(intake, &principal, fields).await,
        Err(error) => Err(error),
    };
    if let Err(error) = result {
        let mut tx = app.tenant(tenant).await?;
        sqlx::query("delete from contact_imports where id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(error);
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "contact_import", "id": id})),
    ))
}

use axum::{
    body::Body,
    http::header,
    response::{IntoResponse, Response},
};
use csv::{ReaderBuilder, StringRecord, WriterBuilder};
use flare_core::{ApiError, Result, page::Cursor};
use futures::{StreamExt, TryStreamExt, stream};
use serde::Deserialize;
use serde_json::Value;
use std::pin::Pin;
use uuid::Uuid;

pub const PAGE: i64 = 500;
const FORMULA: [char; 4] = ['=', '+', '-', '@'];

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Csv,
    Jsonl,
}

pub struct Line {
    pub id: Uuid,
    pub cells: Vec<String>,
    pub value: Value,
}

type Fetched = Pin<Box<dyn Future<Output = Result<Vec<Line>>> + Send>>;

fn row(cells: impl Iterator<Item = String>) -> Result<String> {
    let mut writer = WriterBuilder::new()
        .terminator(csv::Terminator::CRLF)
        .from_writer(Vec::new());
    let safe = cells.map(|cell| {
        if cell.trim_start().starts_with(FORMULA) {
            format!("'{cell}")
        } else {
            cell
        }
    });
    writer.write_record(safe).map_err(ApiError::internal)?;
    let bytes = writer
        .into_inner()
        .map_err(|error| ApiError::internal(error.into_error()))?;
    String::from_utf8(bytes).map_err(ApiError::internal)
}

impl Format {
    fn write(self, lines: Vec<Line>) -> Result<String> {
        lines
            .into_iter()
            .map(|line| match self {
                Self::Csv => row(line.cells.into_iter()),
                Self::Jsonl => Ok(format!("{}\n", line.value)),
            })
            .collect()
    }

    fn headers(self, name: &str) -> [(header::HeaderName, String); 2] {
        let (kind, extension) = match self {
            Self::Csv => ("text/csv; charset=utf-8", "csv"),
            Self::Jsonl => ("application/x-ndjson", "jsonl"),
        };
        [
            (header::CONTENT_TYPE, kind.to_owned()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}.{extension}\""),
            ),
        ]
    }
}

pub async fn download<F>(
    format: Format,
    name: &'static str,
    columns: &[&str],
    fetch: F,
) -> Result<Response>
where
    F: Fn(Cursor) -> Fetched + Send + 'static,
{
    let title = match format {
        Format::Csv => row(columns.iter().map(|column| (*column).to_owned()))?,
        Format::Jsonl => String::new(),
    };
    let first = fetch(Cursor::Start).await?;
    let rest = stream::try_unfold((fetch, Some(first)), move |(fetch, lines)| async move {
        let Some(lines) = lines else {
            return Ok::<_, ApiError>(None);
        };
        let next = match lines.last() {
            Some(last) if lines.len() as i64 == PAGE => Some(fetch(Cursor::After(last.id)).await?),
            _ => None,
        };
        Ok(Some((format.write(lines)?, (fetch, next))))
    })
    .inspect_err(move |error| tracing::error!(?error, name, "an export stopped"));
    let body = stream::once(async { Ok(title) }).chain(rest);
    Ok((format.headers(name), Body::from_stream(body)).into_response())
}

pub fn read(file: &[u8], max: usize) -> Result<Vec<(u64, StringRecord)>> {
    let file = file.strip_prefix(b"\xef\xbb\xbf").unwrap_or(file);
    let mut records = Vec::new();
    let (mut line, mut counted) = (1, 0);
    let mut reader = ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(file);
    for record in reader.records() {
        let record =
            record.map_err(|_| ApiError::validation("The file must be CSV text in UTF-8."))?;
        let start = record.position().map_or(0, |at| at.byte() as usize);
        let blank = file[start..]
            .iter()
            .take_while(|byte| b"\r\n".contains(byte));
        let start = start + blank.count();
        line += file[counted..start]
            .iter()
            .filter(|byte| **byte == b'\n')
            .count() as u64;
        counted = start;
        records.push((line, record));
        if records.len() > max + 1 {
            return Err(ApiError::validation(format!(
                "A file may hold up to {max} rows. Split it and import the parts."
            )));
        }
    }
    Ok(records)
}

pub fn unguarded(cell: &str) -> &str {
    cell.strip_prefix('\'')
        .filter(|rest| rest.starts_with(FORMULA))
        .unwrap_or(cell)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_are_quoted_and_cannot_become_formulas() {
        let cells = ["a,b", "say \"hi\"", "=1+1", " @x", "plain"].map(str::to_owned);
        assert_eq!(
            row(cells.into_iter()).unwrap(),
            "\"a,b\",\"say \"\"hi\"\"\",'=1+1,' @x,plain\r\n"
        );
        assert_eq!(unguarded("'+ada@example.org"), "+ada@example.org");
        assert_eq!(unguarded("'ada@example.org"), "'ada@example.org");
    }

    #[test]
    fn rows_know_their_line_and_are_limited() {
        let rows = read(b"\xef\xbb\xbfemail\r\n\r\nada@example.org\r\n", 10).unwrap();
        assert_eq!(rows[0].1.get(0), Some("email"));
        assert_eq!((rows[1].0, rows[1].1.get(0)), (3, Some("ada@example.org")));
        assert!(read(b"a\nb\nc\nd\n", 2).is_err());
        assert!(read(b"\xff\xfe\n", 2).is_err());
    }
}

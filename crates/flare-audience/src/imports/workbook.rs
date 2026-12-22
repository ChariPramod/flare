use super::table::{MAX_BYTES, MAX_COLUMNS, MAX_ROWS, Sheets, Table, number, refuse};
use base64::{Engine, engine::general_purpose::STANDARD};
use calamine::{Data, DataType, Reader, SheetVisible, Xlsx};
use chrono::SecondsFormat;
use flare_core::{ApiError, Result};
use regex::Regex;
use std::{
    collections::HashSet,
    io::{Cursor, Read},
    sync::LazyLock,
};
use zip::ZipArchive;

const MAX_PARTS: usize = 200;
const MAX_EXPANDED: u64 = 16 * 1024 * 1024;
const MAX_NODES: usize = 500_000;
const MAX_SHEETS: usize = 20;
const MAX_SHEET_ID: u32 = 10_000;
const MAX_STYLES: usize = 10_000;
const MAX_CELLS: usize = 100_000;

macro_rules! patterns {
    ($($name:ident = $source:literal;)*) => {
        $(static $name: LazyLock<Regex> =
            LazyLock::new(|| Regex::new($source).expect("the pattern is valid"));)*
    };
}

patterns! {
    XML_PART = r"(?i)\.(?:xml|rels|vml)$";
    XML_ANYWHERE = r"(?i)\.(?:xml|rels|vml)";
    FOREIGN_PART = r"(?i)(?:(?:vbaProject|externalLinks|embeddings)/|vbaProject\.bin$)";
    SHEET_PART = r"(?i)xl/worksheets/sheet\d+\.xml";
    DECLARATION = r"(?i)<!DOCTYPE|<!ENTITY|\x00";
    MACRO = r"(?i)macroEnabled";
    NAMED_RANGE = r"<(?:[A-Za-z_][\w.-]*:)?definedName(?:\s|/?>)";
    NODE = r"<[A-Za-z_][\w:.-]*(?:\s|/?>)";
    SHEET = r"<(?:[A-Za-z_][\w.-]*:)?sheet(?:\s|/?>)";
    SHEET_ID = r#"\bsheetId\s*=\s*["']([^"']+)["']"#;
    STYLE = r"<(?:[A-Za-z_][\w.-]*:)?(?:xf|font|fill|border|numFmt)(?:\s|/?>)";
    SHARED_TEXT = r"<(?:[A-Za-z_][\w.-]*:)?si(?:\s|/?>)";
    WORKSHEET = r"<(?:[A-Za-z_][\w.-]*:)?worksheet(?:\s|>)";
    COMPUTED = r"<(?:[A-Za-z_][\w.-]*:)?(?:f|mergeCell)(?:\s|/?>)";
    ROW = r"<(?:[A-Za-z_][\w.-]*:)?row(?:\s|/?>)";
    CELL = r"<(?:[A-Za-z_][\w.-]*:)?c(?:\s|/?>)";
    COORDINATES = r#"\b(?:r|ref|sqref)\s*=\s*["']([^"']+)["']"#;
    COORDINATE = r"([A-Za-z]+)?(\d+)";
    COLUMN = r"<(?:[A-Za-z_][\w.-]*:)?col\s+[^>]*>";
    COLUMN_BOUND = r#"\b(?:min|max)\s*=\s*["']([^"']+)["']"#;
}

fn unreadable() -> ApiError {
    ApiError::validation("The contact file could not be parsed. Check its format and contents.")
}

fn column_number(letters: &str) -> usize {
    letters.bytes().fold(0_usize, |value, letter| {
        value
            .saturating_mul(26)
            .saturating_add(usize::from(letter.to_ascii_uppercase() - b'A') + 1)
    })
}

fn within(text: &str, most: usize) -> bool {
    text.parse()
        .is_ok_and(|number| (1..=most).contains(&number))
}

fn check_coordinates(xml: &str) -> Result<()> {
    for found in COORDINATES.captures_iter(xml) {
        if found[1].contains('&') {
            return refuse("Encoded Excel coordinates are not supported");
        }
        let plain = found[1].replace('$', "");
        for reference in COORDINATE.captures_iter(&plain) {
            let row_fits = reference[2]
                .parse::<usize>()
                .is_ok_and(|row| row <= MAX_ROWS + 1);
            let column_fits = reference
                .get(1)
                .is_none_or(|letters| column_number(letters.as_str()) <= MAX_COLUMNS);
            if !row_fits || !column_fits {
                return refuse(
                    "Excel contact sheets must fit within 5,001 rows including headers and 100 columns",
                );
            }
        }
    }
    for column in COLUMN.find_iter(xml) {
        for bound in COLUMN_BOUND.captures_iter(column.as_str()) {
            if !within(&bound[1], MAX_COLUMNS) {
                return refuse("Excel contact sheets support at most 100 columns");
            }
        }
    }
    Ok(())
}

#[derive(Default)]
struct Totals {
    nodes: usize,
    cells: usize,
}

fn check_part(name: &str, xml: &str, totals: &mut Totals) -> Result<()> {
    if DECLARATION.is_match(xml) {
        return refuse("Unsupported XML declarations in Excel workbook");
    }
    if MACRO.is_match(xml) {
        return refuse("Macro-enabled workbooks are not supported");
    }
    if NAMED_RANGE.is_match(xml) {
        return refuse(
            "Excel named ranges are not supported; copy contact values to a plain sheet",
        );
    }
    totals.nodes += NODE.find_iter(xml).count();
    if totals.nodes > MAX_NODES {
        return refuse("Excel workbook XML contains too many elements");
    }
    if name == "xl/workbook.xml" {
        if SHEET.find_iter(xml).count() > MAX_SHEETS {
            return refuse("Excel workbook supports at most 20 sheets");
        }
        if SHEET_ID
            .captures_iter(xml)
            .any(|id| !within(&id[1], MAX_SHEET_ID as usize))
        {
            return refuse("Excel worksheet IDs must be integers between 1 and 10,000");
        }
    }
    if name == "xl/styles.xml" && STYLE.find_iter(xml).count() > MAX_STYLES {
        return refuse("Excel workbook contains too many style records");
    }
    if name == "xl/sharedstrings.xml" && SHARED_TEXT.find_iter(xml).count() > MAX_CELLS {
        return refuse("Excel workbook supports at most 100,000 shared strings");
    }
    if !SHEET_PART.is_match(name) && !WORKSHEET.is_match(xml) {
        return Ok(());
    }
    if COMPUTED.is_match(xml) {
        return refuse(
            "Excel contact sheets must use plain values without formulas or merged cells",
        );
    }
    totals.cells += CELL.find_iter(xml).count();
    if ROW.find_iter(xml).count() > MAX_ROWS + 1 || totals.cells > MAX_CELLS {
        return refuse(
            "Excel workbooks support up to 5,000 contact rows per sheet and 100,000 cells total",
        );
    }
    check_coordinates(xml)
}

fn check_archive(data: &[u8]) -> Result<()> {
    let mut archive = ZipArchive::new(Cursor::new(data)).map_err(|_| unreadable())?;
    if archive.len() > MAX_PARTS {
        return refuse("Excel archive has too many or duplicate parts");
    }
    let mut names = HashSet::new();
    let mut totals = Totals::default();
    let mut expanded = 0;
    for index in 0..archive.len() {
        let part = archive.by_index_raw(index).map_err(|_| unreadable())?;
        let name = part.name().map_err(|_| unreadable())?.into_owned();
        if part.encrypted() || FOREIGN_PART.is_match(&name) {
            return refuse(
                "Use a plain .xlsx workbook without macros, embedded files or linked workbooks",
            );
        }
        drop(part);
        if name.contains('\\') || name.starts_with('/') || name.split('/').any(|part| part == "..")
        {
            return Err(unreadable());
        }
        if XML_ANYWHERE.is_match(&name) && !XML_PART.is_match(&name) {
            return refuse("Excel archive contains an ambiguous XML part name");
        }
        let name = name.to_ascii_lowercase();
        if !names.insert(name.clone()) {
            return refuse("Excel archive has too many or duplicate parts");
        }
        if name.ends_with('/') {
            continue;
        }
        let mut content = Vec::new();
        archive
            .by_index(index)
            .map_err(|_| unreadable())?
            .take(MAX_EXPANDED - expanded + 1)
            .read_to_end(&mut content)
            .map_err(|_| {
                ApiError::validation("Excel archive checksum does not match its contents")
            })?;
        expanded += content.len() as u64;
        if expanded > MAX_EXPANDED {
            return refuse("Expanded Excel workbook exceeds 16 MiB");
        }
        if XML_PART.is_match(&name) {
            let xml = std::str::from_utf8(&content).map_err(|_| unreadable())?;
            check_part(&name, xml, &mut totals)?;
        }
    }
    if !names.contains("xl/workbook.xml") || !names.contains("[content_types].xml") {
        return refuse("The file is not an Excel .xlsx workbook");
    }
    Ok(())
}

fn text(value: &Data, line: i64) -> Result<String> {
    Ok(match value {
        Data::Empty => String::new(),
        Data::String(text) | Data::DateTimeIso(text) | Data::DurationIso(text) => text.clone(),
        Data::Int(value) => value.to_string(),
        Data::Float(value) => number(*value),
        Data::Bool(value) => value.to_string(),
        Data::DateTime(_) => value
            .as_datetime()
            .map(|at| at.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true))
            .ok_or_else(unreadable)?,
        Data::Error(_) => {
            return refuse(format!("Excel row {line} contains a spreadsheet error"));
        }
    })
}

fn fit(rows: &mut Vec<(i64, Vec<String>)>) {
    rows.retain(|(_, row)| row.iter().any(|text| !text.is_empty()));
    let trimmed = |row: &[String]| {
        row.iter()
            .rposition(|text| !text.is_empty())
            .map_or(0, |at| at + 1)
    };
    let width = rows.first().map_or(0, |(_, row)| trimmed(row));
    for (_, row) in rows {
        let used = trimmed(row).max(width);
        row.resize(used, String::new());
    }
}

pub fn read(data: &str, sheet: Option<&str>) -> Result<Table> {
    let data = STANDARD
        .decode(data)
        .map_err(|_| ApiError::validation("Excel data must be valid base64"))?;
    if data.is_empty() || data.len() > MAX_BYTES {
        return refuse("Contact files must be at most 2 MiB");
    }
    check_archive(&data)?;
    let mut workbook = Xlsx::new(Cursor::new(data)).map_err(|_| unreadable())?;
    let names: Vec<String> = workbook
        .sheets_metadata()
        .iter()
        .filter(|sheet| sheet.visible == SheetVisible::Visible)
        .map(|sheet| sheet.name.clone())
        .collect();
    let chosen = match sheet {
        Some(wanted) => names.iter().find(|name| *name == wanted),
        None => names.first(),
    };
    let Some(chosen) = chosen.cloned() else {
        return refuse("Selected Excel sheet was not found or is hidden");
    };
    let range = workbook
        .worksheet_range(&chosen)
        .map_err(|_| unreadable())?;
    let (top, left) = range.start().unwrap_or_default();
    let mut rows = Vec::with_capacity(range.height());
    for (index, cells) in range.rows().enumerate() {
        let line = i64::from(top) + index as i64 + 1;
        let mut row = vec![String::new(); left as usize];
        for value in cells {
            row.push(text(value, line)?);
        }
        rows.push((line, row));
    }
    fit(&mut rows);
    Ok(Table {
        sheets: Some(Sheets { names, chosen }),
        ..Table::new(rows)?
    })
}

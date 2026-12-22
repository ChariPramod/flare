use super::workbook;
use crate::{
    input,
    properties::{is_key, is_reserved},
};
use flare_core::{ApiError, Result};
use indexmap::{IndexMap, IndexSet};
use serde::Deserialize;
use serde_json::Value;

pub const MAX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_ROWS: usize = 5000;
pub const MAX_COLUMNS: usize = 100;
const MAX_CELL: usize = 4000;
const MAX_HEADER: usize = 120;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Csv,
    Tsv,
    Json,
    Xlsx,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Source {
    pub format: Format,
    pub data: String,
    #[serde(default, deserialize_with = "input::given")]
    pub sheet: Option<String>,
}

#[derive(Debug)]
pub struct Table {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub lines: Vec<i64>,
    pub sheets: Option<Sheets>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Sheets {
    pub names: Vec<String>,
    pub chosen: String,
}

pub fn refuse<T>(message: impl Into<String>) -> Result<T> {
    Err(ApiError::validation(message))
}

fn headers(names: Vec<String>) -> Result<Vec<String>> {
    let names: Vec<String> = names
        .iter()
        .enumerate()
        .map(|(index, name)| match index {
            0 => name.trim_start_matches('\u{feff}').trim().to_owned(),
            _ => name.trim().to_owned(),
        })
        .collect();
    let distinct = names.iter().collect::<IndexSet<_>>().len() == names.len();
    let usable = |name: &String| {
        (1..=MAX_HEADER).contains(&name.chars().count())
            && !name.contains(|c: char| c < ' ')
            && !is_reserved(name)
    };
    if !(1..=MAX_COLUMNS).contains(&names.len()) || !distinct || !names.iter().all(usable) {
        return refuse("Use 1–100 distinct, nonempty column headers of at most 120 characters");
    }
    Ok(names)
}

fn check_cell(text: &str) -> Result<()> {
    if text.len() > MAX_CELL && text.chars().count() > MAX_CELL || text.contains('\0') {
        return refuse("Contact cells must be at most 4,000 characters and contain no null bytes");
    }
    Ok(())
}

pub fn number(value: f64) -> String {
    value.to_string()
}

fn cell(value: &Value) -> Result<String> {
    let text = match value {
        Value::Null => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(value) => value.to_string(),
        Value::Number(value) => match value.as_f64() {
            Some(float) if value.is_f64() => number(float),
            _ => value.to_string(),
        },
        Value::Array(_) | Value::Object(_) => {
            return refuse("Contact cells must contain text, numbers, booleans or null");
        }
    };
    check_cell(&text)?;
    Ok(text)
}

impl Table {
    pub fn new(rows: Vec<(i64, Vec<String>)>) -> Result<Self> {
        for (_, row) in &rows {
            row.iter().try_for_each(|text| check_cell(text))?;
        }
        let mut rows = rows.into_iter();
        let headers = headers(rows.next().map(|(_, row)| row).unwrap_or_default())?;
        let (lines, rows): (Vec<_>, Vec<_>) = rows.unzip();
        if rows.is_empty() {
            return refuse("The file must contain at least one contact row");
        }
        if rows.len() > MAX_ROWS {
            return refuse("At most 5,000 contacts per import");
        }
        Ok(Self {
            headers,
            rows,
            lines,
            sheets: None,
        })
    }

    pub fn read(source: &Source) -> Result<Self> {
        if source.format == Format::Xlsx {
            return workbook::read(&source.data, source.sheet.as_deref());
        }
        if source.data.len() > MAX_BYTES {
            return refuse("Contact files must be at most 2 MiB");
        }
        let text = source.data.trim_start_matches('\u{feff}');
        match source.format {
            Format::Json => objects(text),
            Format::Tsv => delimited(text, '\t'),
            _ => delimited(text, ','),
        }
    }
}

#[derive(Default)]
struct Delimited {
    rows: Vec<(i64, Vec<String>)>,
    row: Vec<String>,
    field: String,
    closed: bool,
}

impl Delimited {
    fn end_field(&mut self) -> Result<()> {
        self.row.push(std::mem::take(&mut self.field));
        self.closed = false;
        if self.row.len() > MAX_COLUMNS {
            return refuse("At most 100 columns per import");
        }
        Ok(())
    }

    fn end_row(&mut self, line: i64) -> Result<()> {
        self.end_field()?;
        let row = std::mem::take(&mut self.row);
        if row.iter().any(|text| !text.is_empty()) {
            self.rows.push((line, row));
        }
        if self.rows.len() > MAX_ROWS + 1 {
            return refuse("At most 5,000 contacts per import");
        }
        Ok(())
    }
}

fn delimited(text: &str, delimiter: char) -> Result<Table> {
    let mut found = Delimited::default();
    let mut quoted = false;
    let (mut line, mut start) = (1, 1);
    let mut characters = text.chars().peekable();
    while let Some(character) = characters.next() {
        if quoted {
            match character {
                '"' if characters.next_if_eq(&'"').is_some() => found.field.push('"'),
                '"' => {
                    quoted = false;
                    found.closed = true;
                }
                other => {
                    found.field.push(other);
                    let ends = other == '\n'
                        || other == '\r' && characters.peek().is_none_or(|next| *next != '\n');
                    line += i64::from(ends);
                }
            }
        } else if character == '"' && found.field.is_empty() && !found.closed {
            quoted = true;
        } else if character == delimiter {
            found.end_field()?;
        } else if matches!(character, '\r' | '\n') {
            if character == '\r' {
                characters.next_if_eq(&'\n');
            }
            found.end_row(start)?;
            line += 1;
            start = line;
        } else if found.closed || character == '"' {
            return refuse(format!(
                "Line {line} has a quote in the wrong place. Put the whole cell in quotes and write a quote inside it twice."
            ));
        } else {
            found.field.push(character);
        }
        if found.field.len() > 4 * MAX_CELL {
            return refuse("Contact cells must be at most 4,000 characters");
        }
    }
    if quoted {
        return refuse(format!(
            "The quote opened in the row at line {start} is never closed."
        ));
    }
    found.end_row(start)?;
    Table::new(found.rows)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Entry {
    Nested(IndexMap<String, Value>),
    Plain(Value),
}

fn flatten(item: IndexMap<String, Entry>) -> Result<IndexMap<String, String>, String> {
    let mut row = IndexMap::new();
    for (key, entry) in &item {
        if is_reserved(key) {
            return Err("reserved field name".into());
        }
        match entry {
            Entry::Nested(fields) if key == "properties" => {
                for (name, value) in fields {
                    let target = format!("properties.{name}");
                    if !is_key(name) {
                        return Err("invalid property name".into());
                    }
                    if item.contains_key(&target) {
                        return Err(format!("duplicate flattened property {target}"));
                    }
                    row.insert(target, cell(value).map_err(|error| error.message)?);
                }
            }
            Entry::Nested(_) => {
                return Err("Contact cells must contain text, numbers, booleans or null".into());
            }
            Entry::Plain(value) => {
                row.insert(key.clone(), cell(value).map_err(|error| error.message)?);
            }
        }
    }
    Ok(row)
}

fn objects(text: &str) -> Result<Table> {
    let items: Vec<Value> = match serde_json::from_str(text) {
        Ok(Value::Array(items)) => items,
        Ok(_) => return refuse("JSON must be an array containing 1–5,000 contact objects"),
        Err(error) => {
            return refuse(format!(
                "Invalid JSON; provide an array of contact objects ({error})"
            ));
        }
    };
    if !(1..=MAX_ROWS).contains(&items.len()) {
        return refuse("JSON must be an array containing 1–5,000 contact objects");
    }
    if let Some(index) = items.iter().position(|item| !item.is_object()) {
        return refuse(format!("Row {}: JSON contacts must be objects", index + 1));
    }
    let items: Vec<IndexMap<String, Entry>> = serde_json::from_str(text)?;
    let mut names = IndexSet::new();
    let mut rows = Vec::with_capacity(items.len());
    for (index, item) in items.into_iter().enumerate() {
        let row =
            flatten(item).or_else(|message| refuse(format!("Row {}: {message}", index + 1)))?;
        names.extend(row.keys().cloned());
        if names.len() > MAX_COLUMNS {
            return refuse("At most 100 columns per import");
        }
        rows.push(row);
    }
    let lines = std::iter::once(0).chain(1..);
    let header: Vec<String> = names.into_iter().collect();
    let rows: Vec<Vec<String>> = rows
        .iter()
        .map(|row| {
            header
                .iter()
                .map(|name| row.get(name).cloned().unwrap_or_default())
                .collect()
        })
        .collect();
    Table::new(lines.zip(std::iter::once(header).chain(rows)).collect())
}

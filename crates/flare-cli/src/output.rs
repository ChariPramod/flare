use crate::redact;
use serde_json::Value;
use std::io::Write;

const WIDEST_CELL: usize = 60;

#[derive(Clone, Copy)]
pub struct Output {
    pub json: bool,
}

impl Output {
    pub fn show(self, value: &Value, describe: impl FnOnce(&Value) -> String) {
        let value = &redact::value(value);
        if self.json {
            line(&format!("{value:#}"));
        } else {
            line(&describe(value));
        }
    }

    pub fn event(self, value: &Value, describe: impl FnOnce(&Value) -> String) {
        let value = &redact::value(value);
        if self.json {
            line(&value.to_string());
        } else {
            line(&describe(value));
        }
    }
}

pub fn line(text: &str) {
    if writeln!(std::io::stdout(), "{text}").is_err() {
        std::process::exit(0);
    }
}

pub fn clean(text: &str) -> String {
    text.chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect()
}

pub fn text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => clean(text),
        Value::Array(items) => items.iter().map(text).collect::<Vec<_>>().join(", "),
        other => other.to_string(),
    }
}

pub fn time(value: &Value) -> String {
    let text = text(value);
    match text.get(..19) {
        Some(start) if start.is_ascii() => start.replace('T', " "),
        _ => text,
    }
}

pub fn count(number: u64, noun: &str) -> String {
    if number == 1 {
        format!("1 {noun}")
    } else {
        format!("{number} {noun}s")
    }
}

pub fn rows(value: &Value) -> &[Value] {
    value["data"].as_array().map_or(&[], Vec::as_slice)
}

pub fn shorten(cell: &str) -> String {
    if cell.chars().count() <= WIDEST_CELL {
        return cell.to_owned();
    }
    let start: String = cell.chars().take(WIDEST_CELL - 1).collect();
    format!("{start}…")
}

pub fn table(headers: &[&str], rows: Vec<Vec<String>>) -> String {
    let headers = headers.iter().map(|header| (*header).to_owned()).collect();
    let lines: Vec<Vec<String>> = std::iter::once(headers).chain(rows).collect();
    let columns = lines.iter().map(Vec::len).max().unwrap_or(0);
    let widths: Vec<usize> = (0..columns)
        .map(|column| {
            lines
                .iter()
                .filter_map(|line| line.get(column))
                .map(|cell| cell.chars().count())
                .max()
                .unwrap_or(0)
        })
        .collect();
    lines
        .iter()
        .map(|line| {
            let cells: Vec<String> = line
                .iter()
                .zip(&widths)
                .map(|(cell, width)| format!("{cell:width$}"))
                .collect();
            cells.join("  ").trim_end().to_owned()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn listing(
    value: &Value,
    empty: &str,
    headers: &[&str],
    row: impl Fn(&Value) -> Vec<String>,
) -> String {
    let rows: Vec<Vec<String>> = rows(value)
        .iter()
        .map(|item| row(item).iter().map(|cell| shorten(cell)).collect())
        .collect();
    if rows.is_empty() {
        return empty.to_owned();
    }
    let mut text = table(headers, rows);
    if value["has_more"] == true {
        text.push_str("\n\nMore are available. Pass `--after` with the last id.");
    }
    text
}

pub fn fields(pairs: &[(&str, String)]) -> String {
    let rows = pairs
        .iter()
        .filter(|(_, value)| !value.is_empty())
        .map(|(name, value)| vec![(*name).to_owned(), value.clone()])
        .collect::<Vec<_>>();
    let width = rows
        .iter()
        .map(|row| row[0].chars().count())
        .max()
        .unwrap_or(0);
    rows.iter()
        .map(|row| format!("{:width$}  {}", row[0], row[1]))
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tables_line_up_and_cannot_be_hijacked_by_content() {
        let value = json!({"has_more": false, "data": [
            {"id": "1", "subject": "Héllo\u{1b}[2J"},
            {"id": "22", "subject": "x".repeat(80)},
        ]});
        let shown = listing(&value, "none", &["ID", "SUBJECT"], |row| {
            vec![text(&row["id"]), text(&row["subject"])]
        });
        let lines: Vec<&str> = shown.lines().collect();
        assert_eq!(lines[0], "ID  SUBJECT");
        assert_eq!(lines[1], "1   Héllo [2J");
        assert!(lines[2].ends_with('…'));
        assert_eq!(
            listing(&json!({"data": []}), "none", &["ID"], |_| vec![]),
            "none"
        );
    }

    #[test]
    fn times_are_short() {
        assert_eq!(
            time(&json!("2026-12-19T02:03:04.123Z")),
            "2026-12-19 02:03:04"
        );
        assert_eq!(time(&Value::Null), "");
    }
}

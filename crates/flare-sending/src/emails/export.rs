use super::{
    filter::{Filter, check_names},
    model::{Row, Summary},
};
use crate::table::{self, Format, Line, PAGE};
use axum::{extract::State, response::Response};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{App, Page, Params, Principal, Result, page::Cursor};
use serde::Deserialize;
use serde_json::Value;

const COLUMNS: [&str; 13] = [
    "id",
    "message_id",
    "from",
    "to",
    "cc",
    "bcc",
    "reply_to",
    "subject",
    "status",
    "last_event",
    "tags",
    "created_at",
    "scheduled_at",
];

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    format: Format,
}

fn time(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn tags(tags: &Value) -> String {
    let pairs: Vec<String> = tags
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|tag| {
            Some(format!(
                "{}:{}",
                tag["name"].as_str()?,
                tag["value"].as_str()?
            ))
        })
        .collect();
    pairs.join(", ")
}

fn line(row: Row) -> Result<Line> {
    let email = Summary::from(row);
    let list =
        |addresses: &Option<Vec<String>>| addresses.as_deref().unwrap_or_default().join(", ");
    Ok(Line {
        id: email.id,
        cells: vec![
            email.id.to_string(),
            email.message_id.clone(),
            email.from.clone(),
            email.to.join(", "),
            list(&email.cc),
            list(&email.bcc),
            list(&email.reply_to),
            email.subject.clone().unwrap_or_default(),
            email.status.clone(),
            email.last_event.clone(),
            tags(&email.tags),
            time(email.created_at),
            email.scheduled_at.map(time).unwrap_or_default(),
        ],
        value: serde_json::to_value(email)?,
    })
}

async fn page(app: App, principal: Principal, filter: Filter, cursor: Cursor) -> Result<Vec<Line>> {
    let mut query = filter.select(&principal)?;
    let page = Page {
        limit: PAGE,
        cursor,
    };
    page.push(&mut query, "messages");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    page.finish(rows).data.into_iter().map(line).collect()
}

pub async fn export(
    State(app): State<App>,
    principal: Principal,
    Params(names): Params<Vec<(String, String)>>,
    Params(options): Params<Options>,
    Params(filter): Params<Filter>,
) -> Result<Response> {
    let names = names.iter().map(|(name, _)| name.as_str());
    check_names(names.filter(|name| *name != "format"))?;
    table::download(options.format, "emails", &COLUMNS, move |cursor| {
        Box::pin(page(app.clone(), principal.clone(), filter.clone(), cursor))
    })
    .await
}

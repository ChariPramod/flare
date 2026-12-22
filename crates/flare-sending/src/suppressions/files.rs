use super::{Origin, Row, SELECT, Suppression, address};
use crate::{
    audit,
    table::{self, Format, Line, PAGE},
};
use axum::{Json, body::Bytes, extract::State, response::Response};
use chrono::{DateTime, SecondsFormat, Utc};
use csv::StringRecord;
use flare_core::{ApiError, App, Page, Params, Principal, Result, Tenant, db::Tx, page::Cursor};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::collections::BTreeMap;
use uuid::Uuid;

const COLUMNS: [&str; 5] = ["email", "reason", "source_id", "created_at", "protected"];
const MAX_ROWS: usize = 10_000;
const MAX_ERRORS: usize = 100;

#[derive(Clone, Copy, Deserialize)]
pub struct Options {
    origin: Option<Origin>,
    #[serde(default)]
    format: Format,
}

async fn page(
    app: App,
    tenant: Tenant,
    origin: Option<Origin>,
    cursor: Cursor,
) -> Result<Vec<Line>> {
    let mut query = QueryBuilder::new(SELECT);
    if let Some(origin) = origin {
        query
            .push(" and suppressions.reason = any(")
            .push_bind(origin.reasons())
            .push(")");
    }
    let page = Page {
        limit: PAGE,
        cursor,
    };
    page.push(&mut query, "suppressions");
    let mut tx = app.tenant(tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    page.finish(rows)
        .data
        .into_iter()
        .map(|row| {
            let entry = Suppression::from(row);
            Ok(Line {
                id: entry.id,
                cells: vec![
                    entry.email.clone(),
                    entry.reason.clone(),
                    entry.source_id.map(|id| id.to_string()).unwrap_or_default(),
                    entry
                        .created_at
                        .to_rfc3339_opts(SecondsFormat::Millis, true),
                    entry.protected.to_string(),
                ],
                value: serde_json::to_value(entry)?,
            })
        })
        .collect()
}

pub async fn export(
    State(app): State<App>,
    principal: Principal,
    Params(options): Params<Options>,
) -> Result<Response> {
    let tenant = principal.tenant;
    table::download(options.format, "suppressions", &COLUMNS, move |cursor| {
        Box::pin(page(app.clone(), tenant, options.origin, cursor))
    })
    .await
}

fn reason(value: &str) -> Result<&'static str> {
    Ok(match value.trim().to_ascii_lowercase().as_str() {
        "" | "manual" => "manual",
        "hard_bounce" | "bounce" => "hard_bounce",
        "soft_bounce" => "soft_bounce",
        "unknown_bounce" => "unknown_bounce",
        "complaint" => "complaint",
        other => {
            return Err(ApiError::validation(format!(
                "`{other:.40}` is not a reason. Use manual, hard_bounce, soft_bounce, unknown_bounce or complaint."
            )));
        }
    })
}

struct Columns {
    email: usize,
    reason: Option<usize>,
}

fn columns(first: &StringRecord) -> Result<(Columns, bool)> {
    let find = |names: &[&str]| {
        first
            .iter()
            .position(|cell| names.contains(&cell.to_ascii_lowercase().as_str()))
    };
    if let Some(email) = find(&["email", "email_address", "address"]) {
        let reason = find(&["reason"]);
        return Ok((Columns { email, reason }, true));
    }
    if first.len() == 1 && first[0].contains('@') {
        let columns = Columns {
            email: 0,
            reason: None,
        };
        return Ok((columns, false));
    }
    Err(ApiError::validation(
        "The first row must name the columns, and one of them must be `email`.",
    ))
}

type Entries = BTreeMap<String, &'static str>;

fn read(file: &[u8]) -> Result<(Entries, Vec<Value>, usize)> {
    let records = table::read(file, MAX_ROWS)?;
    let Some((_, first)) = records.first() else {
        return Err(ApiError::validation("The file is empty."));
    };
    let (columns, titled) = columns(first)?;
    let mut entries = Entries::new();
    let mut errors = Vec::new();
    let mut refused = 0;
    for (line, record) in records.iter().skip(usize::from(titled)) {
        let cell = |index| record.get(index).unwrap_or_default();
        let entry = address(table::unguarded(cell(columns.email))).and_then(|email| {
            let reason = reason(columns.reason.map(cell).unwrap_or_default())?;
            Ok((email, reason))
        });
        match entry {
            Ok((email, reason)) => {
                entries.entry(email).or_insert(reason);
            }
            Err(error) => {
                refused += 1;
                if errors.len() < MAX_ERRORS {
                    errors.push(json!({"line": line, "message": error.message}));
                }
            }
        }
    }
    Ok((entries, errors, refused))
}

async fn insert(tx: &mut Tx, tenant: Tenant, entries: &Entries) -> Result<usize> {
    let addresses: Vec<&str> = entries.keys().map(String::as_str).collect();
    let reasons: Vec<&str> = entries.values().copied().collect();
    let added: Vec<(Uuid, String, String, DateTime<Utc>)> = sqlx::query_as(
        "insert into suppressions(org_id, address, reason)
         select $1, entry.address, entry.reason from unnest($2::text[], $3::text[]) as entry(address, reason)
         order by entry.address on conflict (org_id, address) do nothing
         returning id, address, reason, created_at",
    )
    .bind(tenant.org_id)
    .bind(&addresses)
    .bind(&reasons)
    .fetch_all(&mut **tx)
    .await?;
    let events: Vec<Value> = added
        .into_iter()
        .map(|(id, address, reason, created_at)| {
            serde_json::to_value(Suppression::from(Row {
                id,
                address,
                reason,
                protected: false,
                created_at,
                source_id: None,
            }))
        })
        .collect::<serde_json::Result<_>>()?;
    sqlx::query(
        "insert into event_outbox(org_id, environment_id, type, data)
         select $1, $2, 'suppression.added', data from unnest($3::jsonb[]) as added(data)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&events)
    .execute(&mut **tx)
    .await?;
    Ok(events.len())
}

pub async fn import(
    State(app): State<App>,
    principal: Principal,
    file: Bytes,
) -> Result<Json<Value>> {
    let (entries, errors, refused) = read(&file)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let added = insert(&mut tx, principal.tenant, &entries).await?;
    audit::record(
        &mut tx,
        &principal,
        "suppressions.imported",
        None,
        json!({"added": added}),
    )
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({
        "object": "suppression_import",
        "added": added,
        "already_suppressed": entries.len() - added,
        "refused": refused,
        "errors": errors,
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_with_and_without_titles_are_read() {
        let (entries, errors, refused) =
            read(b"Reason,Email\nbounce,Ada@Example.org\n,bob@example.org\nspam,c@example.org\nmanual,nobody\n")
                .unwrap();
        assert_eq!(entries["ada@example.org"], "hard_bounce");
        assert_eq!(entries["bob@example.org"], "manual");
        assert_eq!((entries.len(), refused), (2, 2));
        assert_eq!(errors[0]["line"], 4);
        let (entries, _, _) = read(b"ada@example.org\nada@example.org\n").unwrap();
        assert_eq!(entries.len(), 1);
        assert!(read(b"").is_err());
        assert!(read(b"name,reason\nAda,manual\n").is_err());
    }
}

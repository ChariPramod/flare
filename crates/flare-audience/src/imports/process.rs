use super::{Plan, Target};
use crate::{contacts, input, properties::read_bool};
use csv::{Position, ReaderBuilder, StringRecord};
use flare_core::{App, Tenant, db::Tx};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet, btree_map::Entry};
use uuid::Uuid;

const BATCH: usize = 1000;
const MAX_ERRORS: i32 = 10_000;

pub async fn run(app: &App) -> anyhow::Result<u64> {
    sqlx::query(
        "delete from contact_imports where status = 'uploading' and created_at < now() - interval '1 hour'",
    )
    .execute(&app.db)
    .await?;
    let open: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select distinct on (org_id) id, org_id, environment_id from contact_imports
         where status in ('queued', 'in_progress') order by org_id, created_at, id",
    )
    .fetch_all(&app.db)
    .await?;
    let (mut done, mut problem) = (0, None);
    for (id, org_id, environment_id) in open {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        match advance(app, tenant, id).await {
            Ok(progress) => done += u64::from(progress),
            Err(error) if is_permanent(&error) => {
                tracing::error!(import = %id, %error, "contact import failed");
                fail(app, tenant, id).await?;
            }
            Err(error) => {
                tracing::error!(import = %id, %error, "contact import will be retried");
                problem = Some(error);
            }
        }
    }
    match problem {
        Some(error) if done == 0 => Err(error.into()),
        _ => Ok(done),
    }
}

fn is_permanent(error: &sqlx::Error) -> bool {
    error
        .as_database_error()
        .and_then(|error| error.code())
        .is_some_and(|code| code.starts_with("22") || code.starts_with("23"))
        || matches!(error, sqlx::Error::ColumnDecode { .. })
}

async fn fail(app: &App, tenant: Tenant, id: Uuid) -> sqlx::Result<()> {
    let mut tx = app.tenant(tenant).await?;
    sqlx::query(
        "update contact_imports set status = 'failed', completed_at = now(),
            error = 'The rest of the file could not be imported.' where id = $1",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from contact_import_parts where import_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await
}

#[derive(sqlx::FromRow)]
struct Part {
    position: i32,
    first_line: i64,
    data: Vec<u8>,
}

#[derive(Default)]
struct Counts {
    created: usize,
    updated: usize,
    skipped: usize,
}

struct Failure {
    line: i64,
    email: String,
    message: String,
}

#[derive(Default, Serialize)]
struct Row {
    first_name: Option<String>,
    last_name: Option<String>,
    unsubscribed: bool,
    properties: Map<String, Value>,
}

impl Row {
    fn absorb(&mut self, later: Self) {
        self.first_name = later.first_name.or(self.first_name.take());
        self.last_name = later.last_name.or(self.last_name.take());
        self.unsubscribed |= later.unsubscribed;
        self.properties.extend(later.properties);
    }
}

async fn advance(app: &App, tenant: Tenant, id: Uuid) -> sqlx::Result<bool> {
    let mut tx = app.tenant(tenant).await?;
    let claimed: Option<(sqlx::types::Json<Plan>, i32)> = sqlx::query_as(
        "select plan, failed from contact_imports
         where id = $1 and status in ('queued', 'in_progress') for update skip locked",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((plan, failed)) = claimed else {
        return Ok(false);
    };
    let part: Option<Part> = sqlx::query_as(
        "select position, first_line, data from contact_import_parts where import_id = $1 order by position limit 1",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(part) = part else {
        sqlx::query(
            "update contact_imports set status = 'completed', completed_at = now() where id = $1",
        )
        .bind(id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Ok(true);
    };
    let (rows, duplicates, failures) = read(&part, &plan);
    let mut counts = Counts::default();
    let rows: Vec<(String, Row)> = rows.into_iter().collect();
    for batch in rows.chunks(BATCH) {
        store(&mut tx, tenant, &plan, batch, &mut counts).await?;
    }
    if plan.skip_existing {
        counts.skipped += duplicates;
    } else {
        counts.updated += duplicates;
    }
    report(&mut tx, tenant, id, failed, &failures).await?;
    sqlx::query(
        "update contact_imports set status = 'in_progress', created = created + $2, updated = updated + $3,
            skipped = skipped + $4, failed = failed + $5 where id = $1",
    )
    .bind(id)
    .bind(counts.created as i32)
    .bind(counts.updated as i32)
    .bind(counts.skipped as i32)
    .bind(failures.len() as i32)
    .execute(&mut *tx)
    .await?;
    sqlx::query("delete from contact_import_parts where import_id = $1 and position = $2")
        .bind(id)
        .bind(part.position)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(true)
}

fn read(part: &Part, plan: &Plan) -> (BTreeMap<String, Row>, usize, Vec<Failure>) {
    let mut reader = ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(plan.delimiter)
        .from_reader(part.data.as_slice());
    let mut rows: BTreeMap<String, Row> = BTreeMap::new();
    let mut duplicates = 0;
    let mut failures = Vec::new();
    for record in reader.byte_records() {
        let Ok(record) = record else { break };
        let line = part.first_line
            + record
                .position()
                .map_or(0, |at| lines_before(&part.data, at));
        let record = match StringRecord::from_byte_record(record) {
            Ok(record) => record,
            Err(_) => {
                failures.push(Failure {
                    line,
                    email: String::new(),
                    message: "The row is not valid UTF-8 text.".into(),
                });
                continue;
            }
        };
        match parse(&record, plan) {
            Ok((email, row)) => match rows.entry(email) {
                Entry::Vacant(entry) => {
                    entry.insert(row);
                }
                Entry::Occupied(mut entry) => {
                    duplicates += 1;
                    if !plan.skip_existing {
                        entry.get_mut().absorb(row);
                    }
                }
            },
            Err((email, message)) => failures.push(Failure {
                line,
                email,
                message,
            }),
        }
    }
    (rows, duplicates, failures)
}

fn lines_before(data: &[u8], at: &Position) -> i64 {
    let breaks = data[at.byte() as usize..]
        .iter()
        .take_while(|byte| matches!(byte, b'\r' | b'\n'))
        .filter(|byte| **byte == b'\n')
        .count();
    at.line() as i64 - 1 + breaks as i64
}

fn parse(record: &StringRecord, plan: &Plan) -> Result<(String, Row), (String, String)> {
    let mut email = None;
    let mut row = Row::default();
    let mut problem = None;
    for column in &plan.columns {
        let cell = record.get(column.index).unwrap_or_default().trim();
        let name = |cell: &str| {
            input::text("name", cell, 200)
                .map(|text| Some(text).filter(|text| !text.is_empty()))
                .map_err(|error| error.message)
        };
        let outcome = match &column.target {
            Target::Email => {
                email = Some(cell);
                Ok(())
            }
            Target::FirstName => name(cell).map(|value| row.first_name = value),
            Target::LastName => name(cell).map(|value| row.last_name = value),
            Target::Unsubscribed if cell.is_empty() => Ok(()),
            Target::Unsubscribed => read_bool(cell)
                .map(|value| row.unsubscribed = value)
                .ok_or_else(|| format!("`{cell:.40}` is not a boolean such as true or false.")),
            Target::Property { .. } if cell.is_empty() => Ok(()),
            Target::Property { key, kind } => kind
                .read(cell)
                .map(|value| {
                    row.properties.insert(key.clone(), value);
                })
                .map_err(|message| format!("Invalid `{key}`: {message}")),
        };
        if let Err(message) = outcome {
            problem.get_or_insert(message);
        }
    }
    let cell = email.unwrap_or_default();
    let shown = || cell.chars().filter(|c| *c != '\0').take(320).collect();
    if cell.is_empty() {
        return Err((String::new(), "The email address is missing.".into()));
    }
    match (input::email(cell), problem) {
        (Err(_), _) => Err((shown(), "The email address is not valid.".into())),
        (Ok(_), Some(message)) => Err((shown(), message)),
        (Ok(email), None) => Ok((email, row)),
    }
}

async fn store(
    tx: &mut Tx,
    tenant: Tenant,
    plan: &Plan,
    batch: &[(String, Row)],
    counts: &mut Counts,
) -> sqlx::Result<()> {
    let emails: Vec<&str> = batch.iter().map(|(email, _)| email.as_str()).collect();
    let unsubscribed: Vec<bool> = batch.iter().map(|(_, row)| row.unsubscribed).collect();
    let column = |pick: fn(&Row) -> &Option<String>| -> Vec<&str> {
        batch
            .iter()
            .map(|(_, row)| pick(row).as_deref().unwrap_or_default())
            .collect()
    };
    let properties: Vec<Value> = batch
        .iter()
        .map(|(_, row)| Value::Object(row.properties.clone()))
        .collect();
    let deleted: HashSet<Uuid> = sqlx::query_scalar(
        "select id from contacts where email = any($1) and deleted_at is not null order by email for update",
    )
    .bind(&emails)
    .fetch_all(&mut **tx)
    .await?
    .into_iter()
    .collect();
    let saved: Vec<(Uuid, bool)> = sqlx::query_as(
        "insert into contacts as c (org_id, environment_id, email, first_name, last_name, unsubscribed, properties)
         select $1, $2, r.email, r.first_name, r.last_name, r.unsubscribed, r.properties
         from unnest($3::text[], $4::text[], $5::text[], $6::boolean[], $7::jsonb[])
            as r(email, first_name, last_name, unsubscribed, properties)
         order by r.email
         on conflict (org_id, environment_id, email) do update set
            first_name = case when excluded.first_name = '' and c.deleted_at is null then c.first_name else excluded.first_name end,
            last_name = case when excluded.last_name = '' and c.deleted_at is null then c.last_name else excluded.last_name end,
            properties = case when c.deleted_at is null then c.properties else '{}' end || excluded.properties,
            unsubscribed = c.unsubscribed or excluded.unsubscribed,
            created_at = case when c.deleted_at is null then c.created_at else now() end,
            deleted_at = null, updated_at = now()
         where c.deleted_at is not null or not $8
         returning id, xmax = 0",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&emails)
    .bind(column(|row| &row.first_name))
    .bind(column(|row| &row.last_name))
    .bind(&unsubscribed)
    .bind(&properties)
    .bind(plan.skip_existing)
    .fetch_all(&mut **tx)
    .await?;
    let members: Vec<Uuid> = if plan.skip_existing {
        sqlx::query_scalar("select id from contacts where email = any($1) and deleted_at is null")
            .bind(&emails)
            .fetch_all(&mut **tx)
            .await?
    } else {
        saved.iter().map(|(id, _)| *id).collect()
    };
    counts.skipped += batch.len() - saved.len();
    let (created, updated): (Vec<_>, Vec<_>) = saved
        .into_iter()
        .partition(|(id, inserted)| *inserted || deleted.contains(id));
    counts.created += created.len();
    counts.updated += updated.len();
    sqlx::query(
        "insert into contact_list_members(org_id, environment_id, list_id, contact_id)
         select $1, $2, l.id, c.id from contact_lists l cross join unnest($3::uuid[]) as c(id)
         where l.id = any($4) on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&members)
    .bind(&plan.segments)
    .execute(&mut **tx)
    .await?;
    for (topic, enabled) in &plan.topics {
        sqlx::query(
            "insert into contact_topic_preferences as p (org_id, environment_id, contact_id, topic_id, enabled)
             select $1, $2, c.id, t.id, $5 from audience_topics t cross join unnest($3::uuid[]) as c(id)
             where t.id = $4
             on conflict (org_id, environment_id, contact_id, topic_id) do update set enabled = false
             where not excluded.enabled and p.enabled",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(&members)
        .bind(topic)
        .bind(enabled)
        .execute(&mut **tx)
        .await?;
    }
    for (kind, contacts) in [("contact.created", created), ("contact.updated", updated)] {
        let ids: Vec<Uuid> = contacts.into_iter().map(|(id, _)| id).collect();
        contacts::emit(tx, tenant, kind, &ids).await?;
    }
    Ok(())
}

async fn report(
    tx: &mut Tx,
    tenant: Tenant,
    id: Uuid,
    already: i32,
    failures: &[Failure],
) -> sqlx::Result<()> {
    let room = (MAX_ERRORS - already).max(0) as usize;
    let kept = &failures[..failures.len().min(room)];
    let lines: Vec<i64> = kept.iter().map(|failure| failure.line).collect();
    let emails: Vec<&str> = kept.iter().map(|failure| failure.email.as_str()).collect();
    let messages: Vec<&str> = kept
        .iter()
        .map(|failure| failure.message.as_str())
        .collect();
    sqlx::query(
        "insert into contact_import_errors(org_id, environment_id, import_id, line, email, message)
         select $1, $2, $3, e.line, nullif(e.email, ''), e.message
         from unnest($4::bigint[], $5::text[], $6::text[]) as e(line, email, message)
         on conflict do nothing",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .bind(&lines)
    .bind(&emails)
    .bind(&messages)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

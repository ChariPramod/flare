use super::{
    Plan,
    rows::{Failure, Rows},
    store::{keep_opt_outs, store},
};
use csv::{Position, ReaderBuilder, StringRecord};
use flare_core::{
    App, Tenant,
    cause::{SYSTEM, caused_by},
    db::Tx,
};
use uuid::Uuid;

const MAX_ERRORS: i32 = 10_000;

pub async fn run(app: &App) -> anyhow::Result<u64> {
    sqlx::query(
        "delete from contact_imports where status = 'uploading' and created_at < now() - interval '1 hour'",
    )
    .execute(&app.db)
    .await?;
    let open: Vec<(Uuid, Uuid, Uuid, Option<String>)> = sqlx::query_as(
        "select distinct on (org_id) id, org_id, environment_id, plan->>'actor' from contact_imports
         where status in ('queued', 'in_progress') order by org_id, created_at, id",
    )
    .fetch_all(&app.db)
    .await?;
    let (mut done, mut problem) = (0, None);
    for (id, org_id, environment_id, actor) in open {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let actor = actor.unwrap_or_else(|| SYSTEM.to_owned());
        match caused_by(actor, advance(app, tenant, id)).await {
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
    let mut rows = read(&part, &plan);
    let failures = std::mem::take(&mut rows.failures);
    let duplicates = rows.duplicates;
    let (rows, opt_outs) = rows.finish();
    let mut counts = store(app, &mut tx, tenant, &plan, &rows).await?;
    if plan.skip_existing {
        counts.skipped += duplicates;
    } else {
        counts.updated += duplicates;
        keep_opt_outs(&mut tx, tenant, &opt_outs).await?;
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

fn read<'a>(part: &Part, plan: &'a Plan) -> Rows<'a> {
    let mut reader = ReaderBuilder::new()
        .has_headers(false)
        .flexible(true)
        .delimiter(plan.delimiter)
        .from_reader(part.data.as_slice());
    let mut rows = Rows::new(plan);
    for record in reader.byte_records() {
        let Ok(record) = record else { break };
        let line = part.first_line
            + record
                .position()
                .map_or(0, |at| lines_before(&part.data, at));
        match StringRecord::from_byte_record(record) {
            Ok(record) => rows.add(line, &record.iter().collect::<Vec<_>>()),
            Err(_) => rows.fail(
                line,
                String::new(),
                "The row is not valid UTF-8 text".into(),
            ),
        }
    }
    rows
}

fn lines_before(data: &[u8], at: &Position) -> i64 {
    let breaks = data[at.byte() as usize..]
        .iter()
        .take_while(|byte| matches!(byte, b'\r' | b'\n'))
        .filter(|byte| **byte == b'\n')
        .count();
    at.line() as i64 - 1 + breaks as i64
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

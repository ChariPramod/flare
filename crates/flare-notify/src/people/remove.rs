use flare_core::{ApiError, Result, db::Tx};
use uuid::Uuid;

const FORGET_WAITING: &str = "delete from workflow_executions where subscriber_id = $1 and (status in ('queued', 'waiting')
    or merged_into in (select id from workflow_executions where subscriber_id = $1 and digest_key is not null))";

const FORGET_STEPS: &str = "update workflow_execution_steps set output = null, message_id = null,
    error = case when error is not null then '[deleted]' end
 where execution_id in (select id from workflow_executions where subscriber_id = $1)";

const FORGET_TRIGGERS: &str = "update workflow_runs r set payload = case
    when kept.people = '[]' then (r.payload - 'overrides' - 'actor') || '{\"to\": [], \"payload\": {}, \"context\": {}}'
    else r.payload || jsonb_build_object('to', kept.people) end
 from (select t.id, coalesce((select jsonb_agg(person) from jsonb_array_elements(
            case jsonb_typeof(t.payload->'to') when 'array' then t.payload->'to' else '[]' end) person
        where coalesce(person->>'subscriberId', person #>> '{}') <> $1), '[]') as people
    from workflow_runs t where t.id = any($2)) kept
 where r.id = kept.id";

pub async fn remove(tx: &mut Tx, id: &str) -> Result<Uuid> {
    let triggers: Vec<Uuid> = sqlx::query_scalar(
        "select run_id from workflow_executions where subscriber_id = $1 order by id for update",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    let row: Uuid =
        sqlx::query_scalar("select id from subscribers where subscriber_id = $1 for update")
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Subscriber"))?;
    for statement in [FORGET_WAITING, FORGET_STEPS] {
        sqlx::query(statement).bind(id).execute(&mut **tx).await?;
    }
    sqlx::query(FORGET_TRIGGERS)
        .bind(id)
        .bind(triggers)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "update workflow_executions set subscriber_id = $2, error = case when error is not null then '[deleted]' end
         where subscriber_id = $1",
    )
    .bind(id)
    .bind(format!("deleted-{row}"))
    .execute(&mut **tx)
    .await?;
    sqlx::query("delete from subscribers where id = $1")
        .bind(row)
        .execute(&mut **tx)
        .await?;
    Ok(row)
}

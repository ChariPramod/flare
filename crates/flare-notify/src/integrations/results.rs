use chrono::{DateTime, Utc};
use serde::Serialize;
use uuid::Uuid;

pub const LISTED: &str = "select i.id, i.identifier, i.name, i.provider, i.channel, i.active, i.is_primary, i.priority,
        i.credential_cipher, i.conditions, i.created_at, last.started_at as last_used_at, last.error as last_error,
        last.execution_id as last_run_id, last.workflow_id as last_workflow_id, recent.sent_30d, recent.failed_30d
     from integrations i
     left join lateral (select s.started_at, s.error, s.execution_id, e.workflow_id
        from workflow_execution_steps s join workflow_executions e on e.id = s.execution_id
        where s.org_id = i.org_id and s.environment_id = i.environment_id and s.integration_id = i.id
        order by s.started_at desc limit 1) last on true
     cross join lateral (select count(*) filter (where s.status = 'completed') as sent_30d,
            count(*) filter (where s.status = 'failed') as failed_30d
        from workflow_execution_steps s
        where s.org_id = i.org_id and s.environment_id = i.environment_id and s.integration_id = i.id
            and s.started_at > now() - interval '30 days') recent
     order by i.channel, i.priority";

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Results {
    last_used_at: Option<DateTime<Utc>>,
    last_error: Option<String>,
    last_run_id: Option<Uuid>,
    last_workflow_id: Option<String>,
    sent_30d: i64,
    failed_30d: i64,
}

use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub const EMAILS_OF_CONTACT: &str = "(messages.contact_id = {} or messages.id in (
    select r.message_id from message_recipients r join contacts c
        on c.org_id = r.org_id and c.environment_id = r.environment_id and c.email = r.address
    where c.id = {}))";

pub const EMAILS_OF_TEMPLATE: &str = "(messages.template_id = {}
    or messages.broadcast_id in (select b.id from broadcasts b where b.template_id = {})
    or messages.id in (
        select s.message_id from workflows w
        cross join lateral jsonb_path_query(coalesce(w.source_definition, w.definition),
            '$.steps[*] ? (@.controlValues.templateId == $id)', jsonb_build_object('id', {})) step
        join workflow_executions e on e.org_id = w.org_id and e.environment_id = w.environment_id and e.workflow_id = w.identifier
        join workflow_execution_steps s on s.org_id = e.org_id and s.environment_id = e.environment_id
            and s.execution_id = e.id and s.step_id = step ->> 'stepId'))";

pub const EMAILS_OF_AUTOMATION: &str = "messages.automation_run_id in (
    select r.id from automation_runs r where r.automation_id = {})";

pub const EMAILS_OF_LOG: &str = "messages.request_id = {}::text
    and messages.created_at between (select l.created_at - interval '1 minute' from request_logs l where l.id = {})
        and (select l.created_at + make_interval(secs => l.latency_ms / 1000.0) + interval '1 minute' from request_logs l where l.id = {})";

pub const AUTOMATIONS_OF_TEMPLATE: &str = "(
    jsonb_path_exists(automations.definition, '$.steps[*] ? (@.template_id == $id)', jsonb_build_object('id', {}))
    or jsonb_path_exists(automations.graph, '$.**.template.id ? (@ == $id || @ == $alias)',
        jsonb_build_object('id', {}, 'alias', (select t.identifier from email_templates t where t.id = {}))))";

pub const AUTOMATIONS_OF_LIST: &str = "jsonb_path_exists(automations.graph, '$.**.segment_id ? (@ == $id)', jsonb_build_object('id', {}))";

pub const AUTOMATIONS_OF_TOPIC: &str = "jsonb_path_exists(automations.graph, '$.**.topic_id ? (@ == $id)', jsonb_build_object('id', {}))";

pub const BROADCASTS_OF_CONTACT: &str = "exists (select 1 from broadcast_recipients r
    where r.org_id = broadcasts.org_id and r.environment_id = broadcasts.environment_id
        and r.broadcast_id = broadcasts.id and r.contact_id = {})";

pub const CONTACTS_OF_BROADCAST: &str = "exists (select 1 from broadcast_recipients r
    where r.org_id = contacts.org_id and r.environment_id = contacts.environment_id
        and r.broadcast_id = {} and r.contact_id = contacts.id)";

pub fn push(query: &mut QueryBuilder<Postgres>, condition: &str, id: Uuid) {
    let mut parts = condition.split("{}");
    query.push(" and ").push(parts.next().unwrap_or_default());
    for part in parts {
        query.push_bind(id).push(part);
    }
}

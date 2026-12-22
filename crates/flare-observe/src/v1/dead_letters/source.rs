use super::Kind;
use crate::mistakes::{EMAIL, LINK, LONG_ID, NUMBER, UUID};
use flare_notify::RETRY_DAYS;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const LONGEST: i32 = 200;
const NONE: &str = "none";
const OTHERS: &str = "
     union all select 'email', m.id, m.status, m.error,
        (select count(*)::int from transport_attempts a where a.message_id = m.id), m.created_at,
        m.claim_id is null and m.content_purged_at is null and not exists(select 1 from transport_attempts a
            where a.message_id = m.id and a.status in ('started', 'ambiguous')),
        coalesce(m.subject, m.request ->> 'subject'), null
     from messages m where m.status = 'failed'
     union all select 'webhook', d.id, d.status, d.error, d.attempts, d.created_at, true,
        (select o.type from event_outbox o where o.id = d.event_id), d.endpoint_id::text
     from webhook_deliveries d where d.status = 'failed'
     union all select 'inbound', id, status, error, attempts, created_at, true, subject, domain_id::text
     from inbound_messages where status = 'failed'
     union all select 'forward', f.id, f.status, f.error, f.attempts, f.created_at, true,
        (select i.subject from inbound_messages i where i.id = f.inbound_id), f.inbound_id::text
     from inbound_forwards f where f.status = 'failed'
     union all select 'automation', r.id, r.status, r.error, r.attempts, r.created_at, true,
        (select a.name from automations a where a.id = r.automation_id), r.automation_id::text
     from automation_runs r where r.status = 'failed'
     union all select 'publication', id, status, error, 0, created_at, false, null, null
     from publication_operations where status = 'failed'";

pub fn failures(query: &mut QueryBuilder<Postgres>, kind: Option<Kind>, id: Option<Uuid>) {
    query
        .push(
            "(select * from (select 'workflow' as kind, e.id, e.status, e.error, e.attempts, e.created_at,
            e.finished_at > now() - make_interval(days => ",
        )
        .push_bind(RETRY_DAYS as i32)
        .push(
            ") as redrivable, coalesce((select nullif(w.definition ->> 'name', '') from workflows w
                where w.identifier = e.workflow_id), e.workflow_id) as name, e.workflow_id as parent_id
         from workflow_executions e where e.status = 'failed'",
        )
        .push(OTHERS)
        .push(") found where true");
    if let Some(kind) = kind {
        query.push(" and kind = ").push_bind(kind.as_str());
    }
    if let Some(id) = id {
        query.push(" and id = ").push_bind(id);
    }
    query.push(")");
}

pub fn cause(query: &mut QueryBuilder<Postgres>) {
    query
        .push("case when error is null or error = '' then '")
        .push(NONE)
        .push("' else ");
    query.push("left(md5(");
    for _ in 0..5 {
        query.push("regexp_replace(");
    }
    query.push("left(error, ").push_bind(LONGEST).push(")");
    for (pattern, name, flags) in [
        (LINK, "{link}", "gi"),
        (EMAIL, "{address}", "g"),
        (UUID, "{id}", "gi"),
        (LONG_ID, "{id}", "g"),
        (NUMBER, "{number}", "g"),
    ] {
        query
            .push(", ")
            .push_bind(pattern)
            .push(", ")
            .push_bind(name)
            .push(", ")
            .push_bind(flags)
            .push(")");
    }
    query.push("), 16) end");
}

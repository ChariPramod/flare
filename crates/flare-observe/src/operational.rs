use flare_core::App;
use sqlx::{Postgres, QueryBuilder};
use std::{
    sync::{LazyLock, Mutex, PoisonError},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub const DUE: [&str; 9] = [
    "workflow",
    "email",
    "webhook",
    "inbound",
    "forward",
    "automation",
    "publication",
    "broadcast",
    "outbox",
];
pub const FAILURES: [&str; 7] = [
    "workflow",
    "email",
    "webhook",
    "inbound",
    "forward",
    "automation",
    "publication",
];
pub const SAFETY: [&str; 5] = [
    "ambiguous_email",
    "held_email",
    "suspended_organizations",
    "stale_dns",
    "stale_transport",
];
pub const PENDING: [&str; 3] = ["workflow", "email", "webhook"];

const PROBE: Duration = Duration::from_millis(2500);

const DUE_WORK: [&str; 9] = [
    "select 'workflow' as kind, next_step_at as due_at from workflow_executions
        where status in ('queued', 'waiting') and next_step_at <= statement_timestamp()",
    "select 'publication', created_at from publication_operations where status in ('pending', 'running')",
    "select 'email', greatest(scheduled_at, next_attempt_at) from messages
        where delivery_finished_at is null and status in ('queued', 'scheduled', 'sent', 'delivery_delayed')
            and claim_id is null and greatest(scheduled_at, next_attempt_at) <= statement_timestamp()",
    "select 'webhook', d.next_attempt_at from webhook_deliveries d
        join webhook_endpoints e on e.id = d.endpoint_id
        where d.status in ('pending', 'delivering') and e.enabled and d.next_attempt_at <= statement_timestamp()",
    "select 'inbound', next_attempt_at from inbound_messages
        where status = 'pending' and next_attempt_at <= statement_timestamp()",
    "select 'forward', next_attempt_at from inbound_forwards
        where status = 'pending' and next_attempt_at <= statement_timestamp()",
    "select 'automation', next_step_at from automation_runs
        where status in ('queued', 'waiting') and next_step_at <= statement_timestamp()",
    "select 'broadcast', next_dispatch_at from broadcasts
        where status in ('scheduled', 'sending') and next_dispatch_at <= statement_timestamp()",
    "select 'outbox', created_at from event_outbox
        where dispatched_at is null or automation_dispatched_at is null",
];

const FAILED_WORK: [&str; 7] = [
    "select 'workflow' as kind from workflow_executions where status = 'failed'",
    "select 'email' from messages where status = 'failed'",
    "select 'webhook' from webhook_deliveries where status = 'failed'",
    "select 'inbound' from inbound_messages where status = 'failed'",
    "select 'forward' from inbound_forwards where status = 'failed'",
    "select 'automation' from automation_runs where status = 'failed'",
    "select 'publication' from publication_operations where status = 'failed'",
];

const UNSAFE: [&str; 5] = [
    "select 'ambiguous_email' as kind from messages m where exists(select 1 from transport_attempts a
        where a.message_id = m.id and a.org_id = m.org_id and a.environment_id = m.environment_id
            and a.status = 'ambiguous')",
    "select 'held_email' from messages where status = 'held' and delivery_finished_at is null",
    "select 'suspended_organizations' from sending_policies where state = 'suspended'",
    "select 'stale_dns' from domains d join environments e on e.id = d.environment_id and e.org_id = d.org_id
        where e.name = 'Production' and d.sending and d.status = 'verified'
            and (d.checked_at is null or d.checked_at < statement_timestamp() - interval '24 hours'
                or d.checked_at > statement_timestamp())",
    "select 'stale_transport' from domain_transport_readiness r
        join domains d on d.id = r.domain_id and d.org_id = r.org_id and d.environment_id = r.environment_id
        join environments e on e.id = r.environment_id and e.org_id = r.org_id
        where e.name = 'Production' and d.sending and r.revoked_at is null
            and (r.checked_at < statement_timestamp() - interval '24 hours' or r.checked_at > statement_timestamp())",
];

const PENDING_WORK: [&str; 3] = [
    "select 'workflow' as kind from workflow_executions where status in ('queued', 'waiting')",
    "select 'email' from messages where delivery_finished_at is null
        and status in ('queued', 'scheduled', 'sent', 'delivery_delayed')",
    "select 'webhook' from webhook_deliveries where status in ('pending', 'delivering')",
];

static LAST: LazyLock<Mutex<Option<Snapshot>>> = LazyLock::new(Mutex::default);

#[derive(Clone, sqlx::FromRow)]
struct Count {
    metric: String,
    kind: String,
    n: i64,
    age: f64,
}

#[derive(Clone)]
pub struct Snapshot {
    counts: Vec<Count>,
    pub taken_at: f64,
}

pub struct Collection {
    pub fresh: bool,
    pub snapshot: Option<Snapshot>,
    pub objects_ready: bool,
}

impl Snapshot {
    fn find(&self, metric: &str, kind: &str) -> Option<&Count> {
        self.counts
            .iter()
            .find(|count| count.metric == metric && count.kind == kind)
    }

    pub fn count(&self, metric: &str, kind: &str) -> i64 {
        self.find(metric, kind).map_or(0, |count| count.n)
    }

    pub fn age(&self, kind: &str) -> f64 {
        self.find("due", kind).map_or(0.0, |count| count.age)
    }
}

fn parts(query: &mut QueryBuilder<Postgres>, name: &str, parts: &[&str], order: &str) {
    query.push(name).push(" as (");
    for (position, part) in parts.iter().enumerate() {
        if position > 0 {
            query.push(" union all ");
        }
        query
            .push("(")
            .push(*part)
            .push(order)
            .push(" limit 10001)");
    }
    query.push(")");
}

async fn read(app: &App) -> sqlx::Result<Snapshot> {
    let mut query = QueryBuilder::new("with ");
    parts(&mut query, "due", &DUE_WORK, " order by 2");
    query.push(", ");
    parts(&mut query, "failures", &FAILED_WORK, "");
    query.push(", ");
    parts(&mut query, "safety", &UNSAFE, "");
    query.push(", ");
    parts(&mut query, "pending", &PENDING_WORK, "");
    query.push(
        " select 'due' as metric, kind, count(*) as n,
            greatest(0, extract(epoch from statement_timestamp() - min(due_at)))::float8 as age
         from due group by kind
         union all select 'failed', kind, count(*), 0 from failures group by kind
         union all select 'safety', kind, count(*), 0 from safety group by kind
         union all select 'pending', kind, count(*), 0 from pending group by kind",
    );
    let mut tx = app.db.begin().await?;
    for limit in [
        "set transaction read only",
        "set local statement_timeout = '2500ms'",
        "set local lock_timeout = '500ms'",
    ] {
        sqlx::query(limit).execute(&mut *tx).await?;
    }
    let counts = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let taken_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |now| now.as_secs_f64());
    Ok(Snapshot { counts, taken_at })
}

pub async fn collect(app: &App) -> Collection {
    let probe = tokio::time::timeout(PROBE, app.store.ready());
    let (taken, objects) = tokio::join!(read(app), probe);
    let objects_ready = matches!(objects, Ok(Ok(())));
    let mut last = LAST.lock().unwrap_or_else(PoisonError::into_inner);
    match taken {
        Ok(snapshot) => {
            *last = Some(snapshot.clone());
            Collection {
                fresh: true,
                snapshot: Some(snapshot),
                objects_ready,
            }
        }
        Err(error) => {
            tracing::error!(error = %error, "could not read the operational metrics");
            Collection {
                fresh: false,
                snapshot: last.clone(),
                objects_ready,
            }
        }
    }
}

use crate::process::{self, Waiting};
use flare_core::{App, Job};
use sqlx::QueryBuilder;
use std::{collections::HashMap, hash::Hash, time::Duration};
use tokio::{
    task::{Id, JoinSet},
    time::sleep,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const WORKERS: usize = 16;
const PER_ORGANIZATION: usize = 8;
const PER_SENDER: usize = 4;
const POLL: Duration = Duration::from_secs(1);
const DUE: &str = "m.status = 'pending' and m.next_attempt_at <= now()";

struct Origin {
    org_id: Uuid,
    sender_domain: String,
    remote_ip: Option<String>,
}

#[derive(Default)]
struct Pool {
    tasks: JoinSet<()>,
    origins: HashMap<Id, Origin>,
}

#[derive(Debug, Default)]
struct Crowded {
    organizations: Vec<Uuid>,
    sender_domains: Vec<String>,
    addresses: Vec<String>,
}

fn repeated<'a, T: Clone + Eq + Hash + 'a>(
    values: impl Iterator<Item = &'a T>,
    limit: usize,
) -> Vec<T> {
    let mut counts: HashMap<&T, usize> = HashMap::new();
    for value in values {
        *counts.entry(value).or_default() += 1;
    }
    counts
        .into_iter()
        .filter(|(_, count)| *count >= limit)
        .map(|(value, _)| value.clone())
        .collect()
}

impl Pool {
    fn start(&mut self, app: App, rows: Vec<Waiting>) {
        let Some(first) = rows.first() else {
            return;
        };
        let origin = Origin {
            org_id: first.org_id,
            sender_domain: first.sender_domain.clone(),
            remote_ip: first.remote_ip.clone(),
        };
        let task = self
            .tasks
            .spawn(async move { process::finish(&app, rows).await });
        self.origins.insert(task.id(), origin);
    }

    async fn finish_one(&mut self) {
        let id = match self.tasks.join_next_with_id().await {
            Some(Ok((id, ()))) => id,
            Some(Err(error)) => {
                tracing::error!(%error, "inbound parsing stopped unexpectedly");
                error.id()
            }
            None => return,
        };
        self.origins.remove(&id);
    }

    fn crowded(&self) -> Crowded {
        let origins = || self.origins.values();
        Crowded {
            organizations: repeated(origins().map(|origin| &origin.org_id), PER_ORGANIZATION),
            sender_domains: repeated(origins().map(|origin| &origin.sender_domain), PER_SENDER),
            addresses: repeated(
                origins().filter_map(|origin| origin.remote_ip.as_ref()),
                PER_SENDER,
            ),
        }
    }

    async fn fill(&mut self, app: &App) -> sqlx::Result<u64> {
        let mut started = 0;
        while self.tasks.len() < WORKERS {
            let rows = claim(app, &self.crowded()).await?;
            if rows.is_empty() {
                break;
            }
            self.start(app.clone(), rows);
            started += 1;
        }
        Ok(started)
    }
}

pub fn job() -> Job {
    Job::until_stopped("inbox.parse", POLL, run)
}

async fn run(app: App, stop: CancellationToken) -> anyhow::Result<u64> {
    let mut pool = Pool::default();
    let mut started = 0;
    while !stop.is_cancelled() {
        match pool.fill(&app).await {
            Ok(count) => started += count,
            Err(error) if pool.tasks.is_empty() => return Err(error.into()),
            Err(error) => tracing::error!(%error, "received mail could not be claimed"),
        }
        if pool.tasks.is_empty() {
            return Ok(started);
        }
        tokio::select! {
            () = pool.finish_one() => {}
            () = sleep(POLL) => {}
            () = stop.cancelled() => {}
        }
    }
    while !pool.tasks.is_empty() {
        pool.finish_one().await;
    }
    Ok(started)
}

async fn claim(app: &App, crowded: &Crowded) -> sqlx::Result<Vec<Waiting>> {
    let mut query = QueryBuilder::new(
        "with head as materialized (select m.raw_key from inbound_messages m where ",
    );
    query.push(DUE);
    query.push(" and m.org_id <> all(");
    query.push_bind(&crowded.organizations);
    query.push(") and lower(split_part(m.mail_from, '@', 2)) <> all(");
    query.push_bind(&crowded.sender_domains);
    query.push(") and (m.remote_ip is null or m.remote_ip <> all(");
    query.push_bind(&crowded.addresses);
    query.push(
        ")) order by m.next_attempt_at limit 1 for update skip locked),
         due as materialized (select m.id from inbound_messages m join head on head.raw_key = m.raw_key where ",
    );
    query.push(DUE);
    query.push(" for update of m skip locked)");
    query
        .push(process::CLAIM)
        .push("id in (select id from due)");
    query.push(process::CLAIMED);
    query.build_query_as().fetch_all(&app.db).await
}

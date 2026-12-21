use super::Engine;
use crate::{
    policy::release_unused_quota,
    retention,
    state::{State, summarize},
};
use anyhow::Result;
use flare_core::{App, Tenant, db::Tx};
use std::{collections::HashMap, time::Duration};
use tokio::time::sleep;
use uuid::Uuid;

const HEARTBEAT: Duration = Duration::from_secs(20);

pub(crate) struct Claim {
    pub id: Uuid,
    pub claim_id: Uuid,
    pub tenant: Tenant,
    pub sandbox: bool,
}

#[derive(sqlx::FromRow)]
struct Due {
    id: Uuid,
    claim_id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    sandbox: bool,
}

impl Engine {
    pub(super) async fn claim(
        &self,
        app: &App,
        running: &HashMap<Uuid, usize>,
        free: usize,
    ) -> Result<Vec<Claim>> {
        if free == 0 {
            return Ok(Vec::new());
        }
        let share = (self.concurrency * 4).div_ceil(5);
        let mut rooms: HashMap<Uuid, i64> = running
            .iter()
            .map(|(org_id, count)| (*org_id, share.saturating_sub(*count) as i64))
            .collect();
        for org_id in self.paced_organizations() {
            rooms.insert(org_id, 0);
        }
        let (organizations, rooms): (Vec<Uuid>, Vec<i64>) = rooms.into_iter().unzip();
        let due: Vec<Due> = sqlx::query_as(
            "with recursive waiting(org_id) as (
                (select org_id from messages where delivery_finished_at is null and claim_id is null
                 order by org_id limit 1)
                union all
                select (select m.org_id from messages m where m.delivery_finished_at is null
                    and m.claim_id is null and m.org_id > w.org_id order by m.org_id limit 1)
                from waiting w where w.org_id is not null
             ), due as (
                select m.id, m.next_attempt_at,
                    row_number() over (partition by w.org_id order by m.next_attempt_at) as place
                from waiting w
                left join unnest($2::uuid[], $3::bigint[]) as busy(org_id, room) on busy.org_id = w.org_id
                cross join lateral (
                    select id, next_attempt_at from messages
                    where org_id = w.org_id and delivery_finished_at is null and claim_id is null
                        and next_attempt_at <= now() and scheduled_at <= now()
                        and status not in ('canceled', 'suppressed', 'failed')
                    order by next_attempt_at limit least($1, coalesce(busy.room, $4))
                    for update skip locked) m
                where w.org_id is not null
             )
             update messages m set claim_id = gen_random_uuid(), lease_until = now() + interval '2 minutes',
                updated_at = now()
             from (select id from due order by place, next_attempt_at limit $1) chosen
             where m.id = chosen.id
             returning m.id, m.claim_id, m.org_id, m.environment_id, m.sandbox",
        )
        .bind(free as i64)
        .bind(organizations)
        .bind(rooms)
        .bind(share as i64)
        .fetch_all(&app.db)
        .await?;
        Ok(due
            .into_iter()
            .map(|row| Claim {
                id: row.id,
                claim_id: row.claim_id,
                tenant: Tenant {
                    org_id: row.org_id,
                    environment_id: row.environment_id,
                },
                sandbox: row.sandbox,
            })
            .collect())
    }
}

impl Claim {
    pub async fn keep_alive(&self, app: &App) {
        loop {
            sleep(HEARTBEAT).await;
            let renewed = sqlx::query(
                "update messages set lease_until = now() + interval '2 minutes'
                 where id = $1 and claim_id = $2",
            )
            .bind(self.id)
            .bind(self.claim_id)
            .execute(&app.db)
            .await;
            match renewed {
                Ok(result) if result.rows_affected() == 0 => {
                    tracing::warn!(message_id = %self.id, "delivery lease lost");
                    std::future::pending::<()>().await;
                }
                Ok(_) => {}
                Err(error) => tracing::warn!(message_id = %self.id, %error, "lease renewal failed"),
            }
        }
    }

    pub async fn postpone(&self, app: &App, wait: Duration) -> Result<()> {
        sqlx::query(
            "update messages set claim_id = null, lease_until = null,
                next_attempt_at = case when $3 > 0 then now() + $3 * interval '1 second' else next_attempt_at end
             where id = $1 and claim_id = $2",
        )
        .bind(self.id)
        .bind(self.claim_id)
        .bind(wait.as_secs_f64())
        .execute(&app.db)
        .await?;
        Ok(())
    }

    pub async fn settle(&self, tx: &mut Tx, wait: Duration) -> Result<Settled> {
        let states: Vec<String> =
            sqlx::query_scalar("select status from message_recipients where message_id = $1")
                .bind(self.id)
                .fetch_all(&mut **tx)
                .await?;
        let states: Vec<State> = states.iter().map(|state| State::parse(state)).collect();
        if states.contains(&State::Queued) {
            sqlx::query(
                "update messages set claim_id = null, lease_until = null, updated_at = now(),
                    next_attempt_at = now() + $3 * interval '1 second'
                 where id = $1 and claim_id = $2",
            )
            .bind(self.id)
            .bind(self.claim_id)
            .bind(wait.as_secs_f64())
            .execute(&mut **tx)
            .await?;
            return Ok(Settled::Waiting);
        }
        if !self.sandbox {
            release_unused_quota(tx, self.tenant, self.id).await?;
        }
        let unwanted: Option<bool> = sqlx::query_scalar(
            "update messages set claim_id = null, lease_until = null, updated_at = now(),
                delivery_finished_at = now(), hold_reason = null, status = $3,
                last_event = case when status = $3 then last_event else $3 end
             where id = $1 and claim_id = $2
             returning exists(select 1 from environment_settings s where s.org_id = messages.org_id
                and s.environment_id = messages.environment_id and not s.store_content)",
        )
        .bind(self.id)
        .bind(self.claim_id)
        .bind(summarize(&states, false).as_str())
        .fetch_optional(&mut **tx)
        .await?;
        Ok(if unwanted == Some(true) {
            Settled::ContentUnwanted
        } else {
            Settled::Finished
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Settled {
    Waiting,
    Finished,
    ContentUnwanted,
}

impl Settled {
    pub async fn clean_up(self, app: &App, id: Uuid) {
        if self == Self::ContentUnwanted
            && let Err(error) = retention::purge(app, &[id]).await
        {
            tracing::warn!(message_id = %id, error = %format!("{error:#}"), "content purge postponed");
        }
    }
}

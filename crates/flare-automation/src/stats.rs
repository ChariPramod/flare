use crate::{
    step::{Action, Step},
    store,
};
use axum::{Json, Router, extract::State, routing::get};
use flare_core::{App, Id, Principal, Result};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

pub fn router() -> Router<App> {
    Router::new().route("/automations/{id}/stats", get(retrieve))
}

#[derive(Debug, Serialize, sqlx::FromRow)]
struct Runs {
    total: i64,
    running: i64,
    completed: i64,
    failed: i64,
    cancelled: i64,
    skipped: i64,
    goal_reached: i64,
}

#[derive(Debug, Default, Serialize, sqlx::FromRow)]
struct Counts {
    #[serde(skip)]
    step_id: String,
    entered: i64,
    completed: i64,
    waiting: i64,
    failed: i64,
    skipped: i64,
    #[serde(skip)]
    #[sqlx(flatten)]
    emails: Emails,
}

#[derive(Debug, Default, sqlx::FromRow)]
struct Emails {
    emails: i64,
    delivered: i64,
    opened: i64,
    clicked: i64,
    bounced: i64,
    complained: i64,
}

impl Emails {
    fn describe(&self) -> Value {
        let rate = |count: i64| (self.delivered > 0).then(|| count as f64 / self.delivered as f64);
        json!({
            "total": self.emails,
            "delivered": self.delivered,
            "opened": self.opened,
            "clicked": self.clicked,
            "bounced": self.bounced,
            "complained": self.complained,
            "open_rate": rate(self.opened),
            "click_rate": rate(self.clicked),
        })
    }
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let graph = store::find(&mut tx, id).await?.graph()?;
    let runs: Runs = sqlx::query_as(
        "select count(*) as total, count(*) filter (where status in ('queued', 'waiting')) as running,
            count(*) filter (where status = 'completed') as completed, count(*) filter (where status = 'failed') as failed,
            count(*) filter (where status = 'canceled') as cancelled, count(*) filter (where status = 'skipped') as skipped,
            count(*) filter (where status_reason = 'goal_reached') as goal_reached
         from automation_runs where automation_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    let counts: Vec<Counts> = sqlx::query_as(
        "select s.step_id, count(*) as entered, count(*) filter (where s.status = 'completed') as completed,
            count(*) filter (where s.status = 'waiting') as waiting, count(*) filter (where s.status = 'failed') as failed,
            count(*) filter (where s.status in ('skipped', 'canceled')) as skipped,
            count(s.message_id) as emails, count(m.delivered_at) as delivered,
            count(coalesce(m.opened_at, m.clicked_at)) as opened, count(m.clicked_at) as clicked,
            count(m.bounced_at) as bounced, count(m.complained_at) as complained
         from automation_steps s join automation_runs r on r.id = s.run_id
         left join message_recipients m on m.message_id = s.message_id
         where r.automation_id = $1 group by s.step_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let arriving: Vec<(String, i64)> = sqlx::query_as(
        "select r.current_step, count(*) from automation_runs r
         where r.automation_id = $1 and r.status in ('queued', 'waiting') and r.current_step is not null
            and not exists(select 1 from automation_steps s where s.run_id = r.id and s.step_id = r.current_step)
         group by r.current_step",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    let mut counts: HashMap<String, Counts> = counts
        .into_iter()
        .map(|row| (row.step_id.clone(), row))
        .collect();
    for (step, amount) in arriving {
        counts.entry(step).or_default().entered += amount;
    }
    let steps: Vec<Value> = graph
        .in_order()
        .into_iter()
        .map(|step| describe(step, counts.remove(&step.key), runs.total))
        .collect();
    Ok(Json(json!({
        "object": "automation_stats", "id": id, "runs": runs, "steps": steps,
    })))
}

fn describe(step: &Step, counts: Option<Counts>, runs: i64) -> Value {
    let mut counts = counts.unwrap_or_default();
    if matches!(step.action, Action::Trigger(_)) {
        counts.entered = runs;
        counts.completed = runs;
    }
    let mut body = json!(counts);
    body["key"] = json!(step.key);
    body["type"] = json!(step.action.kind());
    if matches!(step.action, Action::SendEmail(_)) {
        body["emails"] = counts.emails.describe();
    }
    body
}

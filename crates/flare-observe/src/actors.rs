use crate::events::Event;
use flare_core::{App, db::Tx};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Default)]
pub struct Actors {
    keys: HashMap<Uuid, String>,
    people: HashMap<Uuid, String>,
    runs: HashMap<Uuid, (Uuid, String)>,
}

fn parse(actor: &str) -> Option<(&str, Uuid)> {
    let (kind, id) = actor.split_once(':')?;
    Some((kind, id.parse().ok()?))
}

fn ids(events: &[Event], wanted: &str) -> Vec<Uuid> {
    events
        .iter()
        .filter_map(|event| parse(event.actor.as_deref()?))
        .filter(|(kind, _)| *kind == wanted)
        .map(|(_, id)| id)
        .collect()
}

impl Actors {
    pub async fn load(app: &App, tx: &mut Tx, events: &[Event]) -> sqlx::Result<Self> {
        let keys: Vec<(Uuid, String)> =
            sqlx::query_as("select id, name from api_keys where id = any($1)")
                .bind(ids(events, "api_key"))
                .fetch_all(&mut **tx)
                .await?;
        let runs: Vec<(Uuid, Uuid, String)> = sqlx::query_as(
            "select r.id, a.id, a.name from automation_runs r join automations a on a.id = r.automation_id
             where r.id = any($1)",
        )
        .bind(ids(events, "automation_run"))
        .fetch_all(&mut **tx)
        .await?;
        let people = ids(events, "user");
        let people: Vec<(Uuid, String)> = match people.is_empty() {
            true => Vec::new(),
            false => {
                sqlx::query_as("select id, name from users where id = any($1)")
                    .bind(people)
                    .fetch_all(&app.db)
                    .await?
            }
        };
        Ok(Self {
            keys: keys.into_iter().collect(),
            people: people.into_iter().collect(),
            runs: runs
                .into_iter()
                .map(|(run, automation, name)| (run, (automation, name)))
                .collect(),
        })
    }

    pub fn describe(&self, actor: Option<&str>) -> Value {
        let Some(actor) = actor else {
            return Value::Null;
        };
        match parse(actor) {
            Some(("api_key", id)) => {
                json!({"type": "api_key", "id": id, "name": self.keys.get(&id)})
            }
            Some(("user", id)) => {
                json!({"type": "person", "id": id, "name": self.people.get(&id)})
            }
            Some(("automation_run", run)) => {
                let (id, name) = self.runs.get(&run).cloned().unzip();
                json!({"type": "automation", "id": id, "name": name, "run_id": run})
            }
            Some(("contact", _)) => {
                json!({"type": "system", "id": null, "name": "The contact"})
            }
            _ => json!({"type": "system", "id": null, "name": "Flare"}),
        }
    }
}

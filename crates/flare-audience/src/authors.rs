use flare_core::{App, Result, db::Tx};
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

pub struct Authors {
    keys: HashMap<Uuid, String>,
    people: HashMap<Uuid, String>,
}

impl Authors {
    pub async fn load(app: &App, mut tx: Tx, ids: Vec<Uuid>) -> Result<Self> {
        let keys: HashMap<Uuid, String> =
            sqlx::query_as("select id, name from api_keys where id = any($1)")
                .bind(&ids)
                .fetch_all(&mut *tx)
                .await?
                .into_iter()
                .collect();
        tx.commit().await?;
        let others: Vec<Uuid> = ids
            .into_iter()
            .filter(|id| !keys.contains_key(id))
            .collect();
        let people = if others.is_empty() {
            HashMap::new()
        } else {
            sqlx::query_as("select id, name from users where id = any($1)")
                .bind(others)
                .fetch_all(&app.db)
                .await?
                .into_iter()
                .collect()
        };
        Ok(Self { keys, people })
    }

    pub fn json(&self, id: Option<Uuid>) -> Value {
        let Some(id) = id else {
            return Value::Null;
        };
        let (kind, name) = match (self.keys.get(&id), self.people.get(&id)) {
            (Some(name), _) => ("api_key", Some(name)),
            (None, name) => ("person", name),
        };
        json!({"id": id, "type": kind, "name": name})
    }
}

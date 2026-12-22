use super::{kind::Kind, source};
use chrono::{DateTime, Utc};
use flare_core::{Result, db::Tx};
use serde::Serialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::BTreeMap;
use uuid::Uuid;

pub const NAMED: usize = 5;
pub const COUNTED: i64 = 1000;

pub type Filter = BTreeMap<&'static str, String>;

#[derive(Debug, Serialize)]
pub struct Object {
    pub kind: Kind,
    pub id: String,
    name: Option<String>,
    status: Option<String>,
    #[serde(skip)]
    pub key: Uuid,
    #[serde(skip)]
    pub address: Option<String>,
    #[serde(skip)]
    pub events: Vec<Uuid>,
}

impl Object {
    fn given(&self) -> Value {
        json!({"key": self.key, "id": self.id, "address": self.address, "events": self.events})
    }

    pub fn item(self) -> Item {
        Item {
            id: Some(self.id),
            name: self.name,
            status: self.status,
            ..Item::empty(self.kind)
        }
    }
}

#[derive(Debug, Serialize)]
pub struct Item {
    pub kind: Kind,
    pub id: Option<String>,
    pub parent_id: Option<String>,
    pub name: Option<String>,
    pub status: Option<String>,
    pub at: Option<DateTime<Utc>>,
    pub count: Option<i64>,
    pub more: bool,
    pub filter: Filter,
}

impl Item {
    pub fn empty(kind: Kind) -> Self {
        Self {
            kind,
            id: None,
            parent_id: None,
            name: None,
            status: None,
            at: None,
            count: None,
            more: false,
            filter: Filter::new(),
        }
    }

    pub fn counted(kind: Kind, found: i64, filter: Filter) -> Self {
        Self {
            count: Some(found.min(COUNTED)),
            more: found > COUNTED,
            filter,
            ..Self::empty(kind)
        }
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    id: String,
    parent_id: Option<String>,
    name: Option<String>,
    status: Option<String>,
    at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
struct Found {
    key: Uuid,
    id: String,
    name: Option<String>,
    status: Option<String>,
    address: Option<String>,
}

pub struct Relation {
    kind: Kind,
    when: String,
    filter: Filter,
    parent: Option<String>,
    status: Option<&'static str>,
    named: bool,
    overflow: bool,
    rare: bool,
}

impl Relation {
    pub fn named(kind: Kind, when: impl Into<String>) -> Self {
        Self {
            kind,
            when: when.into(),
            filter: Filter::new(),
            parent: None,
            status: None,
            named: true,
            overflow: true,
            rare: false,
        }
    }

    pub fn counted(kind: Kind, when: impl Into<String>) -> Self {
        Self {
            named: false,
            ..Self::named(kind, when)
        }
    }

    pub fn filter(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.filter.insert(name, value.into());
        self
    }

    pub fn inside(mut self, parent: impl Into<String>) -> Self {
        self.parent = Some(parent.into());
        self
    }

    pub fn status(mut self, status: &'static str) -> Self {
        self.status = Some(status);
        self
    }

    pub fn rare(mut self) -> Self {
        self.rare = true;
        self
    }

    pub fn at_most_five(mut self) -> Self {
        self.overflow = false;
        self
    }

    fn found(&self) -> String {
        let when = self
            .when
            .replace(":key", "($1::jsonb ->> 'key')::uuid")
            .replace(":id", "($1::jsonb ->> 'id')")
            .replace(":address", "($1::jsonb ->> 'address')")
            .replace(
                ":events",
                "(select value::uuid from jsonb_array_elements_text($1::jsonb -> 'events'))",
            );
        format!("{}({when})", source::rows(self.kind))
    }

    pub async fn read(self, tx: &mut Tx, object: &Object) -> Result<Vec<Item>> {
        let given = object.given();
        let found = self.found();
        let mut items = Vec::new();
        if self.named {
            let rows: Vec<Row> = QueryBuilder::<Postgres>::new(format!(
                "{found} order by at desc nulls last, id limit {}",
                NAMED + 1
            ))
            .build_query_as()
            .bind(&given)
            .fetch_all(&mut **tx)
            .await?;
            let all = rows.len() <= NAMED;
            items.extend(rows.into_iter().take(NAMED).map(|row| Item {
                id: Some(row.id),
                parent_id: row.parent_id,
                name: row.name,
                status: row.status,
                at: row.at,
                ..Item::empty(self.kind)
            }));
            if !items.is_empty() && (all || !self.overflow) {
                return Ok(items);
            }
        }
        for (parent, count) in self.count(tx, &given, &found).await? {
            if count == 0 && self.rare {
                continue;
            }
            items.push(Item {
                parent_id: parent,
                status: self.status.map(str::to_owned),
                ..Item::counted(self.kind, count, self.filter.clone())
            });
        }
        Ok(items)
    }

    async fn count(
        &self,
        tx: &mut Tx,
        given: &Value,
        found: &str,
    ) -> Result<Vec<(Option<String>, i64)>> {
        let limit = COUNTED + 1;
        let by_parent = self.parent.is_none() && self.kind.lives_in_parent();
        let query = match by_parent {
            true => format!(
                "select parent_id, count(*) from ({found} limit {limit}) found group by parent_id order by 2 desc, 1 limit {NAMED}"
            ),
            false => format!("select null::text, count(*) from ({found} limit {limit}) found"),
        };
        let mut counts: Vec<(Option<String>, i64)> = QueryBuilder::<Postgres>::new(query)
            .build_query_as()
            .bind(given)
            .fetch_all(&mut **tx)
            .await?;
        if counts.is_empty() {
            counts.push((None, 0));
        }
        if let Some(parent) = &self.parent {
            counts[0].0 = Some(parent.clone());
        }
        Ok(counts)
    }
}

pub async fn find(tx: &mut Tx, kind: Kind, reference: &str) -> Result<Option<Object>> {
    if reference.contains('\0') {
        return Ok(None);
    }
    let (object, key) = source::object(kind);
    if let Some(column) = kind.other_reference() {
        let found = QueryBuilder::<Postgres>::new(format!("{object}{column} = $1"))
            .build_query_as()
            .bind(kind.normal(reference))
            .fetch_optional(&mut **tx)
            .await?;
        if let Some(found) = found {
            return Ok(Some(named(kind, found)));
        }
    }
    let Ok(id) = reference.parse::<Uuid>() else {
        return Ok(None);
    };
    let found = QueryBuilder::<Postgres>::new(format!("{object}{key} = $1"))
        .build_query_as()
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?;
    Ok(found.map(|found| named(kind, found)))
}

fn named(kind: Kind, found: Found) -> Object {
    Object {
        kind,
        id: found.id,
        name: found.name,
        status: found.status,
        key: found.key,
        address: found.address,
        events: Vec::new(),
    }
}

use super::{
    kind::Kind,
    relation::{self, COUNTED, Filter, Item, NAMED, Object},
};
use flare_core::{App, Result, Tenant, db::Tx};
use sqlx::Row;
use uuid::Uuid;

const SECTIONS: &[(&str, Kind)] = &[
    ("emails", Kind::Email),
    ("contacts", Kind::Contact),
    ("domains", Kind::Domain),
    ("api-keys", Kind::ApiKey),
    ("webhooks", Kind::Webhook),
    ("templates", Kind::Template),
    ("broadcasts", Kind::Broadcast),
    ("automations", Kind::Automation),
    ("workflows", Kind::Workflow),
    ("subscribers", Kind::Subscriber),
    ("workflow-topics", Kind::Topic),
    ("layouts", Kind::Layout),
    ("integrations", Kind::Integration),
    ("images", Kind::Image),
    ("inboxes", Kind::Inbox),
    ("inbound", Kind::Inbound),
    ("suppressions", Kind::Suppression),
    ("audience-segments", Kind::Segment),
    ("contact-lists", Kind::List),
    ("audience-topics", Kind::AudienceTopic),
];

pub async fn person(app: &App, tenant: Tenant, id: Option<Uuid>) -> Result<Option<Item>> {
    let Some(id) = id else { return Ok(None) };
    let name: Option<String> = sqlx::query_scalar(
        "select coalesce(nullif(u.name, ''), u.email) from memberships m join users u on u.id = m.user_id
         where m.org_id = $1 and u.id = $2",
    )
    .bind(tenant.org_id)
    .bind(id)
    .fetch_optional(&app.db)
    .await?;
    Ok(name.map(|name| Item {
        id: Some(id.to_string()),
        name: Some(name),
        ..Item::empty(Kind::Person)
    }))
}

pub async fn creator(tx: &mut Tx, key: Uuid) -> Result<Option<Uuid>> {
    Ok(
        sqlx::query_scalar("select created_by from api_keys where id = $1")
            .bind(key)
            .fetch_one(&mut **tx)
            .await?,
    )
}

pub async fn members(tx: &mut Tx, object: &Object) -> Result<Item> {
    let (name, found) = match object.kind {
        Kind::AudienceTopic => (
            "topic_id",
            flare_audience::count_opted_in(tx, object.key, COUNTED + 1).await?,
        ),
        Kind::List => (
            "list_id",
            flare_audience::count_members(tx, object.key, COUNTED + 1).await?,
        ),
        _ => (
            "segment_id",
            flare_audience::count_members(tx, object.key, COUNTED + 1).await?,
        ),
    };
    let filter = Filter::from([(name, object.id.clone())]);
    Ok(Item::counted(Kind::Contact, found, filter))
}

pub async fn segments(tx: &mut Tx, contact: Uuid) -> Result<Vec<Item>> {
    let found = flare_audience::segments_of(tx, contact).await?;
    if found.is_empty() {
        return Ok(vec![Item::counted(Kind::Segment, 0, Filter::new())]);
    }
    Ok(found
        .into_iter()
        .take(NAMED)
        .map(|(id, name)| Item {
            id: Some(id.to_string()),
            name: Some(name),
            ..Item::empty(Kind::Segment)
        })
        .collect())
}

pub async fn touched(tx: &mut Tx, log: Uuid) -> Result<(Option<Item>, Option<Uuid>)> {
    let row = sqlx::query(
        "select path, key_id is null as signed_in, actor_id,
            coalesce(response_body ->> 'id', response_body -> 'data' ->> 'id') as answered
         from request_logs where id = $1",
    )
    .bind(log)
    .fetch_one(&mut **tx)
    .await?;
    let path: String = row.try_get("path")?;
    let answered: Option<String> = row.try_get("answered")?;
    let actor: Option<String> = row.try_get("actor_id")?;
    let signed_in: bool = row.try_get("signed_in")?;
    let person = actor
        .filter(|_| signed_in)
        .and_then(|actor| actor.parse().ok());
    Ok((named(tx, &path, answered).await?, person))
}

async fn named(tx: &mut Tx, path: &str, answered: Option<String>) -> Result<Option<Item>> {
    let Some((sections, reference)) = place(path) else {
        return Ok(None);
    };
    let Some(reference) = reference.map(str::to_owned).or(answered) else {
        return Ok(None);
    };
    for kind in sections {
        if let Some(object) = relation::find(tx, kind, &reference).await? {
            return Ok(Some(object.item()));
        }
    }
    Ok(None)
}

fn place(path: &str) -> Option<(Vec<Kind>, Option<&str>)> {
    let v1 = path.starts_with("/v1/");
    let mut parts = path
        .trim_start_matches("/v1")
        .split('/')
        .filter(|part| !part.is_empty());
    let section = parts.next()?;
    let mut reference = parts.next();
    let kinds = match (section, v1) {
        ("topics", true) => vec![Kind::Topic],
        ("topics", false) => vec![Kind::AudienceTopic],
        ("segments" | "audiences", _) => vec![Kind::List, Kind::Segment],
        ("emails", false) if reference == Some("receiving") => {
            reference = parts.next();
            vec![Kind::Inbound]
        }
        _ => vec![SECTIONS.iter().find(|(name, _)| *name == section)?.1],
    };
    let reference = reference.filter(|part| !part.starts_with(':'));
    Some((kinds, reference))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_path_of_a_request_names_its_object() {
        for (path, kinds, reference) in [
            ("/webhooks/w1/test", vec![Kind::Webhook], Some("w1")),
            ("/v1/broadcasts/:id", vec![Kind::Broadcast], None),
            ("/broadcasts", vec![Kind::Broadcast], None),
            ("/topics/t1", vec![Kind::AudienceTopic], Some("t1")),
            ("/v1/topics", vec![Kind::Topic], None),
            ("/emails/receiving/i1", vec![Kind::Inbound], Some("i1")),
            ("/segments/s1", vec![Kind::List, Kind::Segment], Some("s1")),
        ] {
            assert_eq!(place(path), Some((kinds, reference)), "{path}");
        }
        assert_eq!(place("/metrics/latency"), None);
        assert_eq!(place("/"), None);
    }
}

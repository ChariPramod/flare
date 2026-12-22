use crate::{
    contacts::{self, Create, Ready, Saved},
    properties::Definitions,
};
use axum::{
    Json, Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
};
use flare_core::{
    ApiError, App, Body, Principal, Result, consent, extract::parse_value, idempotency,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const MAX_CONTACTS: usize = 1000;

pub fn router() -> Router<App> {
    Router::new().route("/contacts/batch", post(save))
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Outcome {
    Created { index: usize, id: Uuid },
    Updated { index: usize, id: Uuid },
    Failed { index: usize, error: Value },
}

impl Outcome {
    fn new(index: usize, saved: Result<Saved>) -> Result<Self> {
        match saved {
            Ok(Saved { contact, created }) if created => Ok(Self::Created {
                index,
                id: contact.id,
            }),
            Ok(Saved { contact, .. }) => Ok(Self::Updated {
                index,
                id: contact.id,
            }),
            Err(error) if error.status.is_server_error() => Err(error),
            Err(error) => Ok(Self::Failed {
                index,
                error: json!({"name": error.name, "message": error.message}),
            }),
        }
    }

    fn index(&self) -> usize {
        match self {
            Self::Created { index, .. }
            | Self::Updated { index, .. }
            | Self::Failed { index, .. } => *index,
        }
    }
}

fn read(row: &Value) -> Result<Ready> {
    let mut ready = parse_value::<Create>(row.clone())?.check()?;
    ready.fields.in_bulk = true;
    Ok(ready)
}

async fn save(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let rows = body
        .as_array()
        .filter(|rows| (1..=MAX_CONTACTS).contains(&rows.len()))
        .ok_or_else(|| {
            ApiError::validation(format!(
                "Send a list of 1 to {MAX_CONTACTS} contacts, each written as in `POST /contacts`."
            ))
        })?;
    let claim =
        match idempotency::begin(&app, &principal, &headers, "contacts.batch", &body).await? {
            idempotency::Request::Replayed(response) => return Ok(response),
            idempotency::Request::Fresh(claim) => claim,
        };
    let mut outcomes = Vec::with_capacity(rows.len());
    let mut ready = Vec::with_capacity(rows.len());
    for (index, row) in rows.iter().enumerate() {
        match read(row) {
            Ok(contact) => ready.push((index, contact)),
            Err(error) => outcomes.push(Outcome::new(index, Err(error))?),
        }
    }
    ready.sort_by(|(_, a), (_, b)| a.email.cmp(&b.email));
    let mut tx = app.tenant(principal.tenant).await?;
    consent::given_by(&mut tx, &principal).await?;
    let definitions = Definitions::load(&mut tx).await?;
    let (mut created, mut updated) = (HashSet::new(), HashSet::new());
    for (index, contact) in ready {
        let saved = contacts::save(&app, &mut tx, principal.tenant, &definitions, contact).await;
        let outcome = Outcome::new(index, saved)?;
        match &outcome {
            Outcome::Created { id, .. } => created.insert(*id),
            Outcome::Updated { id, .. } if !created.contains(id) => updated.insert(*id),
            _ => false,
        };
        outcomes.push(outcome);
    }
    for (kind, ids) in [("contact.created", created), ("contact.updated", updated)] {
        let ids: Vec<Uuid> = ids.into_iter().collect();
        contacts::emit(&mut tx, principal.tenant, kind, &ids).await?;
    }
    outcomes.sort_by_key(Outcome::index);
    let count = |wanted: fn(&Outcome) -> bool| outcomes.iter().filter(|one| wanted(one)).count();
    let answer = json!({
        "object": "contact_batch",
        "created": count(|one| matches!(one, Outcome::Created { .. })),
        "updated": count(|one| matches!(one, Outcome::Updated { .. })),
        "failed": count(|one| matches!(one, Outcome::Failed { .. })),
        "data": outcomes,
    });
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &answer).await?;
    tx.commit().await?;
    Ok(Json(answer).into_response())
}

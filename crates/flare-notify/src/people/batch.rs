use crate::{audience, audit, model::Profile, steps::http::without_nul};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Principal, Result,
    extract::parse_value,
    idempotency::{self, Request},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::HashSet;

const MAX_ROWS: usize = 500;

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Person {
    pub subscriber_id: String,
    first_name: Option<String>,
    last_name: Option<String>,
    email: Option<String>,
    phone: Option<String>,
    avatar: Option<String>,
    locale: Option<String>,
    timezone: Option<String>,
    data: Option<Map<String, Value>>,
}

impl Person {
    pub fn profile(self) -> Result<Profile> {
        let profile = Profile {
            subscriber_id: self.subscriber_id,
            first_name: self.first_name,
            last_name: self.last_name,
            email: self.email,
            phone: self.phone,
            avatar: self.avatar,
            locale: self.locale,
            timezone: self.timezone,
            data: self.data,
        };
        profile.check().map_err(ApiError::validation)?;
        Ok(profile)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    subscribers: Vec<Value>,
}

pub fn refused(index: usize, row: &Value, error: &ApiError) -> Value {
    let mut body = json!({
        "index": index, "subscriber_id": row["subscriber_id"].as_str(), "status": "failed",
        "error": {"name": error.name, "message": error.message},
    });
    if let Some(hint) = &error.hint {
        body["error"]["hint"] = json!(hint);
    }
    body
}

fn read(row: &Value, seen: &mut HashSet<String>) -> Result<Profile> {
    let profile = parse_value::<Person>(row.clone())?.profile()?;
    if !seen.insert(profile.subscriber_id.clone()) {
        return Err(ApiError::validation(format!(
            "`{}` is in this request more than once. Only its first row was saved.",
            profile.subscriber_id
        )));
    }
    Ok(profile)
}

pub async fn batch(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(without_nul(body.clone()))?;
    if !(1..=MAX_ROWS).contains(&input.subscribers.len()) {
        return Err(ApiError::validation(format!(
            "The `subscribers` must have between 1 and {MAX_ROWS} rows."
        )));
    }
    let claim =
        match idempotency::begin(&app, &principal, &headers, "subscribers-batch", &body).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let mut seen = HashSet::new();
    let rows: Vec<Result<Profile>> = input
        .subscribers
        .iter()
        .map(|row| read(row, &mut seen))
        .collect();
    let mut profiles: Vec<&Profile> = rows.iter().flatten().collect();
    profiles.sort_by(|a, b| a.subscriber_id.cmp(&b.subscriber_id));
    let mut tx = app.tenant(principal.tenant).await?;
    let created: HashSet<String> = audience::update_all(&mut tx, principal.tenant, &profiles)
        .await?
        .into_iter()
        .collect();
    let data: Vec<Value> = rows
        .iter()
        .enumerate()
        .map(|(index, row)| match row {
            Ok(profile) => {
                let id = &profile.subscriber_id;
                let status = if created.contains(id) {
                    "created"
                } else {
                    "updated"
                };
                json!({"index": index, "subscriber_id": id, "status": status})
            }
            Err(error) => refused(index, &input.subscribers[index], error),
        })
        .collect();
    if !profiles.is_empty() {
        audit::record(
            &mut tx,
            &principal,
            "subscribers.imported",
            &profiles.len().to_string(),
        )
        .await?;
    }
    let answer = json!({"object": "list", "data": data});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &answer).await?;
    tx.commit().await?;
    Ok(Json(answer).into_response())
}

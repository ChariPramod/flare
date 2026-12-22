use super::{
    filter::{Filter, check_names},
    model, send,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Page, Principal, Result,
    extract::parse_value,
    idempotency::{self, Request},
    page::Cursor,
};
use flare_delivery::{Outcome, Submission, commit, prepare, submit::change_schedule};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashSet;
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 100;
const COUNTED: i64 = 10_000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    ids: Option<Vec<Uuid>>,
    filter: Option<Map<String, Value>>,
    limit: Option<i64>,
    after: Option<Uuid>,
    #[serde(default)]
    dry_run: bool,
}

enum Selection {
    Ids(Vec<Uuid>),
    Filter(Box<Filter>, Page),
}

struct Operation {
    object: &'static str,
    max: i64,
    eligible: &'static str,
}

const CANCEL: Operation = Operation {
    object: "email_bulk_cancel",
    max: 1_000,
    eligible: " and messages.status in ('queued', 'scheduled', 'held') and messages.delivery_started_at is null",
};
const RESEND: Operation = Operation {
    object: "email_bulk_resend",
    max: 100,
    eligible: " and messages.content_purged_at is null",
};

impl Input {
    fn selection(self, max: i64) -> Result<Selection> {
        match (self.ids, self.filter) {
            (Some(ids), None) => {
                if self.limit.is_some() || self.after.is_some() {
                    return Err(ApiError::validation(
                        "The `limit` and `after` fields go with `filter`, not with `ids`.",
                    ));
                }
                let mut seen = HashSet::new();
                let ids: Vec<Uuid> = ids.into_iter().filter(|id| seen.insert(*id)).collect();
                if ids.is_empty() || ids.len() as i64 > max {
                    return Err(ApiError::validation(format!(
                        "The `ids` field must contain between 1 and {max} ids."
                    )));
                }
                Ok(Selection::Ids(ids))
            }
            (None, Some(filter)) => {
                check_names(filter.keys().map(String::as_str))?;
                if filter.values().all(Value::is_null) {
                    return Err(ApiError::validation(
                        "The `filter` field must name at least one condition.",
                    ));
                }
                let limit = self.limit.unwrap_or(DEFAULT_LIMIT);
                if !(1..=max).contains(&limit) {
                    return Err(ApiError::validation(format!(
                        "The `limit` must be between 1 and {max}."
                    )));
                }
                let filter = parse_value(Value::Object(filter))?;
                let cursor = self.after.map_or(Cursor::Start, Cursor::After);
                Ok(Selection::Filter(filter, Page { limit, cursor }))
            }
            _ => Err(ApiError::validation(
                "Provide either `ids` or `filter`, but not both.",
            )),
        }
    }
}

impl Selection {
    fn push(
        &self,
        query: &mut QueryBuilder<Postgres>,
        principal: &Principal,
        operation: &Operation,
    ) -> Result<()> {
        match self {
            Self::Ids(ids) => {
                query
                    .push(" and messages.id = any(")
                    .push_bind(ids.clone())
                    .push(")");
                Filter::default().push(query, principal)?;
            }
            Self::Filter(filter, _) => filter.push(query, principal)?,
        }
        query.push(operation.eligible);
        Ok(())
    }

    async fn count(
        &self,
        app: &App,
        principal: &Principal,
        operation: &Operation,
    ) -> Result<Value> {
        let mut query =
            QueryBuilder::new("select count(*) from (select 1 from messages where true");
        self.push(&mut query, principal, operation)?;
        query
            .push(" limit ")
            .push_bind(COUNTED)
            .push(") as matching");
        let mut tx = app.tenant(principal.tenant).await?;
        let matched: i64 = query.build_query_scalar().fetch_one(&mut *tx).await?;
        tx.commit().await?;
        Ok(json!({"object": operation.object, "dry_run": true, "matched": matched}))
    }

    async fn ids(
        self,
        app: &App,
        principal: &Principal,
        operation: &Operation,
    ) -> Result<(Vec<Uuid>, bool)> {
        let mut query = QueryBuilder::new("select messages.id from messages where true");
        self.push(&mut query, principal, operation)?;
        let page = match self {
            Self::Ids(ids) => return Ok((ids, false)),
            Self::Filter(_, page) => page,
        };
        page.push(&mut query, "messages");
        let mut tx = app.tenant(principal.tenant).await?;
        let rows: Vec<Uuid> = query.build_query_scalar().fetch_all(&mut *tx).await?;
        tx.commit().await?;
        let listing = page.finish(rows);
        Ok((listing.data, listing.has_more))
    }
}

fn failure(id: Uuid, error: &ApiError) -> Value {
    json!({"object": "email", "id": id, "error": {"name": error.name, "message": error.message}})
}

fn answer(operation: &Operation, has_more: bool, data: Vec<Value>) -> Value {
    json!({"object": operation.object, "dry_run": false, "has_more": has_more, "data": data})
}

pub async fn cancel(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Input>,
) -> Result<Json<Value>> {
    let dry_run = input.dry_run;
    let selection = input.selection(CANCEL.max)?;
    if dry_run {
        return Ok(Json(selection.count(&app, &principal, &CANCEL).await?));
    }
    let (ids, has_more) = selection.ids(&app, &principal, &CANCEL).await?;
    let mut data = Vec::with_capacity(ids.len());
    for id in ids {
        data.push(match change_schedule(&app, &principal, id, None).await {
            Ok(()) => json!({"object": "email", "id": id, "status": "canceled"}),
            Err(error) => {
                if error.is_internal() {
                    tracing::error!(message_id = %id, ?error, "could not cancel an email");
                }
                failure(id, &error)
            }
        });
    }
    Ok(Json(answer(&CANCEL, has_more, data)))
}

struct Copies {
    results: Vec<(Uuid, Option<Value>)>,
    requests: Vec<Value>,
}

async fn copies(app: &App, principal: &Principal, ids: Vec<Uuid>) -> Result<Copies> {
    let mut results = Vec::with_capacity(ids.len());
    let mut requests = Vec::new();
    let mut size = 0;
    for id in ids {
        let mut tx = app.tenant(principal.tenant).await?;
        let email = model::load(&mut tx, principal, id).await;
        tx.commit().await?;
        let request = match email {
            Ok(email) => {
                size += email.size_bytes.unwrap_or_default() as usize;
                if size > app.config.body_limit_bytes {
                    return Err(ApiError::new(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "validation_error",
                        "These emails are too large to resend in one request.",
                    )
                    .hint("Name fewer `ids`, or lower the `limit`."));
                }
                send::again(app, &email, None).await
            }
            Err(error) => Err(error),
        };
        match request {
            Ok(request) => {
                requests.push(request);
                results.push((id, None));
            }
            Err(error) if error.is_internal() => return Err(error),
            Err(error) => results.push((id, Some(failure(id, &error)))),
        }
    }
    Ok(Copies { results, requests })
}

fn merge(results: Vec<(Uuid, Option<Value>)>, outcome: Outcome) -> Vec<Value> {
    let mut accepted = outcome.data.into_iter();
    let mut errors = outcome.errors.into_iter().peekable();
    let mut index = 0;
    results
        .into_iter()
        .map(|(id, failed)| {
            if let Some(failed) = failed {
                return failed;
            }
            let position = index;
            index += 1;
            if let Some(error) = errors.next_if(|error| error.index == position) {
                return failure(id, &ApiError::validation(error.message));
            }
            let copy = accepted.next().map(|copy| copy.id);
            json!({"object": "email", "id": id, "new_id": copy})
        })
        .collect()
}

pub async fn resend(
    State(app): State<App>,
    principal: Principal,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: Input = parse_value(body.clone())?;
    let dry_run = input.dry_run;
    let selection = input.selection(RESEND.max)?;
    if dry_run {
        let count = selection.count(&app, &principal, &RESEND).await?;
        return Ok(Json(count).into_response());
    }
    let claim = match idempotency::begin(&app, &principal, &headers, "emails.resend", &body).await?
    {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    let (ids, has_more) = selection.ids(&app, &principal, &RESEND).await?;
    let Copies { results, requests } = copies(&app, &principal, ids).await?;
    let submission = Submission {
        batch: true,
        permissive: true,
        idempotency_key: None,
        defaults: false,
        ..send::submission(&headers)?
    };
    let prepared = if requests.is_empty() {
        None
    } else {
        Some(prepare(&app, &principal, requests, submission).await?)
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let outcome = match prepared {
        Some(prepared) => commit(&app, &mut tx, &principal, prepared).await?,
        None => Outcome::default(),
    };
    let body = answer(&RESEND, has_more, merge(results, outcome));
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &body).await?;
    tx.commit().await?;
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
    Ok(Json(body).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_delivery::{Accepted, ItemError};

    #[test]
    fn results_keep_the_order_of_the_request() {
        let ids: Vec<Uuid> = (0..4).map(|_| Uuid::new_v4()).collect();
        let copies = [Uuid::new_v4(), Uuid::new_v4()];
        let missing = failure(ids[1], &ApiError::not_found("Email"));
        let results = vec![
            (ids[0], None),
            (ids[1], Some(missing)),
            (ids[2], None),
            (ids[3], None),
        ];
        let outcome = Outcome {
            data: copies
                .iter()
                .map(|id| Accepted {
                    id: *id,
                    warnings: Vec::new(),
                })
                .collect(),
            errors: vec![ItemError {
                index: 1,
                message: "Too many".into(),
            }],
        };
        let merged = merge(results, outcome);
        assert_eq!(merged[0]["new_id"], json!(copies[0]));
        assert_eq!(merged[1]["error"]["name"], "not_found");
        assert_eq!(merged[2]["error"]["message"], "Too many");
        assert_eq!(merged[3]["new_id"], json!(copies[1]));
    }
}

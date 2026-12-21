use crate::{
    emails::{self, SUMMARY, Stored, Summary, address},
    input::pattern,
    inspect::{self, Bodies},
    settings,
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Page, Params, Principal, Result,
    config::DeliveryMode,
    db::Tx,
    page::{Cursor, PageQuery},
};
use flare_delivery::EnvironmentSettings;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex, PoisonError},
};
use tokio::time::{Instant, sleep, timeout_at};
use uuid::Uuid;

const DEFAULT_WAIT: u64 = 30;
const MAX_WAIT: u64 = 60;
const MAX_WAITING: usize = 50;
const RECENT: Duration = Duration::seconds(60);
const POLL: std::time::Duration = std::time::Duration::from_millis(400);
const CAPTURED: &str = " and messages.sandbox and messages.status not in ('canceled', 'suppressed')
    and messages.scheduled_at <= now()
    and messages.created_at > coalesce((select test_inbox_cleared_at from environment_settings), '-infinity')";

pub fn router() -> Router<App> {
    Router::new()
        .route("/test-inbox", get(list).delete(clear))
        .route("/test-inbox/wait", get(wait))
        .route("/test-inbox/{id}", get(retrieve))
}

#[derive(Default)]
struct Filter {
    to: Option<String>,
    subject: Option<String>,
    since: Option<DateTime<Utc>>,
}

impl Filter {
    fn new(
        to: Option<String>,
        subject: Option<String>,
        since: Option<DateTime<Utc>>,
    ) -> Result<Self> {
        Ok(Self {
            to: to.map(|to| address("to", &to)).transpose()?,
            subject,
            since,
        })
    }

    fn query(&self, principal: &Principal) -> QueryBuilder<Postgres> {
        let mut query = QueryBuilder::new(SUMMARY);
        query.push(CAPTURED);
        if let Some(domain_id) = principal.domain_id {
            query
                .push(" and messages.domain_id = ")
                .push_bind(domain_id);
        }
        if let Some(to) = &self.to {
            query
                .push(" and exists (select 1 from message_recipients r where r.org_id = messages.org_id and r.environment_id = messages.environment_id and r.message_id = messages.id and r.address = ")
                .push_bind(to.clone())
                .push(")");
        }
        if let Some(subject) = &self.subject {
            query
                .push(" and messages.subject ilike ")
                .push_bind(pattern(subject));
        }
        if let Some(since) = self.since {
            query.push(" and messages.created_at >= ").push_bind(since);
        }
        query
    }

    async fn newest(&self, tx: &mut Tx, principal: &Principal) -> Result<Option<Summary>> {
        let page = Page {
            limit: 1,
            cursor: Cursor::Start,
        };
        let mut query = self.query(principal);
        page.push(&mut query, "messages");
        let rows: Vec<emails::Row> = query.build_query_as().fetch_all(&mut **tx).await?;
        Ok(rows.into_iter().next().map(Summary::from))
    }
}

#[derive(Deserialize)]
struct ListQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    to: Option<String>,
    subject: Option<String>,
    since: Option<DateTime<Utc>>,
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<ListQuery>,
) -> Result<Json<Listing<Summary>>> {
    let page = Page::try_from(PageQuery {
        limit: query.limit,
        after: query.after,
        before: query.before,
    })?;
    let filter = Filter::new(query.to, query.subject, query.since)?;
    let mut query = filter.query(&principal);
    page.push(&mut query, "messages");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<emails::Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(page.finish(rows).map(Summary::from)))
}

async fn bodies(app: &App, email: &Stored) -> Result<Bodies> {
    let text = |field: &str| email.row.request[field].as_str().map(str::to_owned);
    let stored = Bodies {
        html: text("html"),
        text: text("text"),
    };
    if stored.html.is_some() || stored.text.is_some() || email.content_purged_at.is_some() {
        return Ok(stored);
    }
    match &email.mime_key {
        Some(key) => {
            let raw = app.store.get(key, app.config.mime_max_bytes).await?;
            Ok(inspect::bodies(&raw))
        }
        None => Ok(stored),
    }
}

async fn view(app: &App, principal: &Principal, id: Uuid) -> Result<Value> {
    let missing = || ApiError::not_found("Test email");
    let mut tx = app.tenant(principal.tenant).await?;
    let email = emails::find(&mut *tx, id)
        .await?
        .filter(|email| email.sandbox)
        .filter(|email| {
            principal
                .domain_id
                .is_none_or(|scoped| scoped == email.row.domain_id)
        })
        .ok_or_else(missing)?;
    tx.commit().await?;
    let bodies = bodies(app, &email).await?;
    let findings = inspect::inspect(&bodies);
    let attachments = emails::describe(app, &email)?;
    let headers = email.row.request["headers"].clone();
    let mut body = serde_json::to_value(Summary::from(email.row))?;
    body["object"] = "test_email".into();
    body["headers"] = headers;
    body["html"] = bodies.html.into();
    body["text"] = bodies.text.into();
    body["links"] = serde_json::to_value(findings.links)?;
    body["codes"] = findings.codes.into();
    body["attachments"] = serde_json::to_value(attachments)?;
    Ok(body)
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    view(&app, &principal, id).await.map(Json)
}

#[derive(Deserialize)]
struct WaitQuery {
    to: Option<String>,
    subject: Option<String>,
    since: Option<DateTime<Utc>>,
    timeout: Option<u64>,
}

static WAITING: LazyLock<Mutex<HashMap<Uuid, usize>>> = LazyLock::new(Mutex::default);

struct Place(Uuid);

impl Place {
    fn take(org_id: Uuid) -> Option<Self> {
        let mut waiting = WAITING.lock().unwrap_or_else(PoisonError::into_inner);
        let taken = waiting.entry(org_id).or_default();
        if *taken >= MAX_WAITING {
            return None;
        }
        *taken += 1;
        Some(Self(org_id))
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let mut waiting = WAITING.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(taken) = waiting.get_mut(&self.0) {
            *taken -= 1;
            if *taken == 0 {
                waiting.remove(&self.0);
            }
        }
    }
}

async fn wait(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<WaitQuery>,
) -> Result<Json<Value>> {
    let seconds = query.timeout.unwrap_or(DEFAULT_WAIT);
    if !(1..=MAX_WAIT).contains(&seconds) {
        return Err(ApiError::validation(format!(
            "The `timeout` must be between 1 and {MAX_WAIT} seconds."
        )));
    }
    let deadline = Instant::now() + std::time::Duration::from_secs(seconds);
    let since = query.since.unwrap_or_else(|| Utc::now() - RECENT);
    let filter = Filter::new(query.to, query.subject, Some(since))?;
    let _place = Place::take(principal.tenant.org_id).ok_or_else(|| {
        ApiError::too_many(
            "rate_limit_exceeded",
            format!("At most {MAX_WAITING} requests of an organization can wait at the same time."),
            1,
        )
    })?;
    loop {
        let sent = app.mail_ready.notified();
        let mut tx = app.tenant(principal.tenant).await?;
        let found = filter.newest(&mut tx, &principal).await?;
        tx.commit().await?;
        if let Some(found) = found {
            return view(&app, &principal, found.id).await.map(Json);
        }
        let next = async {
            tokio::select! {
                () = sent => {}
                () = sleep(POLL) => {}
            }
        };
        if timeout_at(deadline, next).await.is_err() {
            return Err(nothing_arrived(&app, &principal, seconds).await?);
        }
    }
}

async fn nothing_arrived(app: &App, principal: &Principal, seconds: u64) -> Result<ApiError> {
    let mut tx = app.tenant(principal.tenant).await?;
    let settings = EnvironmentSettings::load(app, &mut tx, principal.tenant).await?;
    let newest = Filter::default().newest(&mut tx, principal).await?;
    tx.commit().await?;
    let hint = match newest {
        _ if settings.delivery_mode != DeliveryMode::Capture => {
            "Emails are only captured when the environment's `delivery_mode` is `capture`. Change it with PATCH /settings.".to_owned()
        }
        Some(email) => format!(
            "The newest captured email went to {} with the subject \"{}\" at {}. Pass `since` to match emails older than a minute.",
            email.to.join(", "),
            email.subject.unwrap_or_default(),
            email.created_at.to_rfc3339(),
        ),
        None => "No email was captured in this environment yet. Check that your application uses an API key of this environment.".to_owned(),
    };
    Ok(ApiError::new(
        StatusCode::REQUEST_TIMEOUT,
        "timeout",
        format!("No matching email arrived within {seconds} seconds."),
    )
    .hint(hint))
}

async fn clear(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new("select count(*) from messages where true");
    query.push(CAPTURED);
    let deleted: i64 = query.build_query_scalar().fetch_one(&mut *tx).await?;
    settings::ensure_row(&mut tx).await?;
    sqlx::query("update environment_settings set test_inbox_cleared_at = $1")
        .bind(Utc::now())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "test_inbox", "deleted": true, "count": deleted}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waiting_places_are_limited_and_given_back() {
        let org_id = Uuid::new_v4();
        let places: Vec<Place> = (0..MAX_WAITING)
            .filter_map(|_| Place::take(org_id))
            .collect();
        assert_eq!(places.len(), MAX_WAITING);
        assert!(Place::take(org_id).is_none());
        assert!(Place::take(Uuid::new_v4()).is_some());
        drop(places);
        assert!(Place::take(org_id).is_some());
    }
}

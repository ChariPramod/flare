use crate::{audit, suppressions};
use axum::{
    Json, Router,
    extract::State,
    http::StatusCode,
    routing::{delete, get},
};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Principal, Result, outbox,
    v1::{Body, bad_request},
};
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/suppressions", get(list).post(create))
        .route("/v1/suppressions/summary", get(summary))
        .route("/v1/suppressions/{email}", delete(remove))
}

#[derive(Serialize, sqlx::FromRow)]
struct Suppression {
    email: String,
    reason: String,
    protected: bool,
    created_at: DateTime<Utc>,
}

async fn list(State(app): State<App>, principal: Principal) -> Result<Json<Vec<Suppression>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let rows = sqlx::query_as(
        "select address as email, reason, protected, created_at from suppressions
         order by created_at desc limit 100",
    )
    .fetch_all(&mut *tx)
    .await?;
    Ok(Json(rows))
}

#[derive(Serialize, sqlx::FromRow)]
struct Reason {
    reason: String,
    count: i64,
}

#[derive(Serialize)]
struct Summary {
    total: i64,
    reasons: Vec<Reason>,
}

async fn summary(State(app): State<App>, principal: Principal) -> Result<Json<Summary>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let reasons: Vec<Reason> = sqlx::query_as(
        "select reason, count(*) as count from suppressions group by reason order by count(*) desc, reason",
    )
    .fetch_all(&mut *tx)
    .await?;
    let total = reasons.iter().map(|reason| reason.count).sum();
    Ok(Json(Summary { total, reasons }))
}

fn bare(value: &str) -> Result<String> {
    Mailbox::parse(value)
        .ok()
        .map(|mailbox| mailbox.address)
        .filter(|address| address.eq_ignore_ascii_case(value))
        .ok_or_else(|| {
            bad_request(ApiError::validation(
                "The `email` must be one address such as `person@example.com`.",
            ))
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    email: String,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(input): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let email = bare(&input.email)?;
    let mut tx = app.tenant(principal.tenant).await?;
    suppressions::add(&mut tx, &principal, &email).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(json!({"email": email}))))
}

async fn remove(
    State(app): State<App>,
    principal: Principal,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> Result<Json<Value>> {
    let email = bare(&email)?;
    let mut tx = app.tenant(principal.tenant).await?;
    suppressions::lock(&mut tx, &principal, &email).await?;
    let known: Option<String> =
        sqlx::query_scalar("select reason from suppressions where address = $1")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await?;
    match known.as_deref() {
        Some("manual") => {
            let selector = suppressions::Selector::Email(email.clone());
            suppressions::take(&mut tx, &principal, &selector).await?;
        }
        Some(_) => {
            return Err(ApiError::conflict(
                "suppression_protected",
                "Provider feedback suppressions cannot be removed through this endpoint",
            ));
        }
        None => {
            let details = json!({"email": email});
            outbox::emit(
                &mut tx,
                principal.tenant,
                "suppression.removed",
                details.clone(),
            )
            .await?;
            audit::record(&mut tx, &principal, "suppression.removed", None, details).await?;
        }
    }
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({"email": email, "deleted": true})))
}

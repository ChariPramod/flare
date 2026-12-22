use crate::{
    app::App,
    auth::Principal,
    crypto::sha256_hex,
    db::Tx,
    error::{ApiError, Result, violates},
};
use axum::{
    Json,
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};

const MAX_KEY: usize = 256;

pub struct Claim {
    operation: &'static str,
    key: String,
    hash: String,
}

pub enum Request {
    Replayed(Response),
    Fresh(Option<Claim>),
}

pub async fn begin(
    app: &App,
    principal: &Principal,
    headers: &HeaderMap,
    operation: &'static str,
    body: &Value,
) -> Result<Request> {
    let Some(key) = headers.get("idempotency-key") else {
        return Ok(Request::Fresh(None));
    };
    let key = key
        .to_str()
        .ok()
        .filter(|key| !key.is_empty() && key.len() <= MAX_KEY)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "invalid_idempotency_key",
                "Idempotency keys must have between 1 and 256 characters.",
            )
        })?;
    let claim = Claim {
        operation,
        key: key.to_owned(),
        hash: sha256_hex(body.to_string()),
    };
    let mut tx = app.tenant(principal.tenant).await?;
    let stored: Option<(String, Value)> = sqlx::query_as(
        "select body_hash, response from idempotency
         where operation = $1 and key = $2 and expires_at > now()",
    )
    .bind(operation)
    .bind(key)
    .fetch_optional(&mut *tx)
    .await?;
    tx.commit().await?;
    match stored {
        None => Ok(Request::Fresh(Some(claim))),
        Some((hash, _)) if hash != claim.hash => Err(ApiError::conflict(
            "invalid_idempotent_request",
            "This idempotency key was already used with a different request.",
        )),
        Some((_, stored)) => Ok(Request::Replayed(replay(stored))),
    }
}

fn replay(stored: Value) -> Response {
    let status = stored["status"]
        .as_u64()
        .and_then(|status| StatusCode::from_u16(status as u16).ok())
        .unwrap_or(StatusCode::OK);
    let mut response = (status, Json(stored["body"].clone())).into_response();
    response.headers_mut().insert(
        HeaderName::from_static("idempotent-replayed"),
        HeaderValue::from_static("true"),
    );
    response
}

pub async fn finish(
    tx: &mut Tx,
    principal: &Principal,
    claim: Option<Claim>,
    status: StatusCode,
    body: &Value,
) -> Result<()> {
    let Some(claim) = claim else {
        return Ok(());
    };
    sqlx::query(
        "delete from idempotency where operation = $1 and key = $2 and expires_at <= now()",
    )
    .bind(claim.operation)
    .bind(&claim.key)
    .execute(&mut **tx)
    .await?;
    let inserted = sqlx::query(
        "insert into idempotency(org_id, environment_id, operation, key, body_hash, response)
         values ($1, $2, $3, $4, $5, $6)",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(claim.operation)
    .bind(&claim.key)
    .bind(&claim.hash)
    .bind(json!({"status": status.as_u16(), "body": body}))
    .execute(&mut **tx)
    .await;
    match inserted {
        Ok(_) => Ok(()),
        Err(error) if violates(&error, "idempotency_pkey") => Err(ApiError::conflict(
            "concurrent_idempotent_requests",
            "Another request with this idempotency key was still running. Try again.",
        )),
        Err(error) => Err(error.into()),
    }
}

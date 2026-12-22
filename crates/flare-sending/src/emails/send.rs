use super::{
    attachments::{self, File},
    model,
};
use crate::{inspect, simulation};
use axum::{Json, extract::State, http::HeaderMap};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{ApiError, App, Body, Id, Params, Principal, Result, Sender};
use flare_delivery::{Submission, submit};
use flare_mail::lint;
use mail_parser::MessageParser;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const VALIDATION_HEADER: &str = "x-batch-validation";

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Result<Option<&'a str>> {
    headers
        .get(name)
        .map(|value| {
            value.to_str().map_err(|_| {
                ApiError::validation(format!("The `{name}` header must be ASCII text."))
            })
        })
        .transpose()
}

pub fn submission(headers: &HeaderMap) -> Result<Submission> {
    Ok(Submission {
        idempotency_key: header(headers, "idempotency-key")?.map(str::to_owned),
        request_id: header(headers, "x-request-id")?.map(str::to_owned),
        defaults: true,
        ..Submission::default()
    })
}

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    dry_run: bool,
}

pub async fn send(
    State(app): State<App>,
    Sender(principal): Sender,
    Params(options): Params<Options>,
    headers: HeaderMap,
    Body(request): Body<Value>,
) -> Result<Json<Value>> {
    if options.dry_run {
        let preview = simulation::run(&app, &principal, request).await?;
        return Ok(Json(json!({
            "object": "email",
            "dry_run": true,
            "valid": true,
            "status": preview.email.row.status,
            "subject": preview.email.row.subject,
            "recipients": preview.recipients,
            "size_bytes": preview.email.size_bytes,
            "warnings": preview.warnings,
        })));
    }
    deliver(&app, &principal, request, submission(&headers)?).await
}

fn message_headers(raw: &[u8]) -> BTreeMap<String, String> {
    MessageParser::default()
        .parse_headers(raw)
        .map(|message| {
            message
                .headers()
                .iter()
                .map(|header| {
                    let value = String::from_utf8_lossy(header.raw_value());
                    (header.raw_name().to_owned(), value.trim().to_owned())
                })
                .collect()
        })
        .unwrap_or_default()
}

pub async fn check(
    State(app): State<App>,
    Sender(principal): Sender,
    Body(request): Body<Value>,
) -> Result<Json<Value>> {
    let preview = simulation::run(&app, &principal, request).await?;
    let email = &preview.email;
    let rendered = inspect::bodies(&preview.raw);
    let field = |name: &str| email.row.request[name].as_str();
    let report = lint::check(&lint::Input {
        from: field("from").unwrap_or(&email.row.envelope_from),
        subject: email.row.subject.as_deref().unwrap_or_default(),
        html: field("html").or(rendered.html.as_deref()),
        text: field("text").or(rendered.text.as_deref()),
        headers: &message_headers(&preview.raw),
        marketing: email.traffic_class.as_deref() == Some("marketing"),
        tracking_domain: None,
    });
    Ok(Json(json!({
        "object": "email_check",
        "score": report.score,
        "findings": report.findings,
        "status": email.row.status,
        "recipients": preview.recipients,
        "size_bytes": email.size_bytes,
        "warnings": preview.warnings,
    })))
}

async fn deliver(
    app: &App,
    principal: &Principal,
    request: Value,
    submission: Submission,
) -> Result<Json<Value>> {
    let outcome = submit(app, principal, vec![request], submission).await?;
    let accepted = outcome
        .data
        .first()
        .ok_or_else(|| ApiError::internal(anyhow::anyhow!("an accepted email has no id")))?;
    Ok(Json(serde_json::to_value(accepted)?))
}

pub async fn batch(
    State(app): State<App>,
    Sender(principal): Sender,
    headers: HeaderMap,
    Body(requests): Body<Value>,
) -> Result<Json<Value>> {
    let Value::Array(requests) = requests else {
        return Err(ApiError::validation(
            "The request body must be an array of emails.",
        ));
    };
    let permissive = match header(&headers, VALIDATION_HEADER)? {
        None | Some("strict") => false,
        Some("permissive") => true,
        Some(_) => {
            return Err(ApiError::validation(format!(
                "The `{VALIDATION_HEADER}` header must be `strict` or `permissive`."
            )));
        }
    };
    let submission = Submission {
        batch: true,
        permissive,
        ..submission(&headers)?
    };
    let outcome = submit(&app, &principal, requests, submission).await?;
    let mut body = json!({ "data": outcome.data });
    if permissive {
        body["errors"] = serde_json::to_value(outcome.errors)?;
    }
    Ok(Json(body))
}

#[derive(Deserialize)]
pub struct Resend {
    to: Option<Value>,
}

pub async fn resend(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    headers: HeaderMap,
    Body(input): Body<Resend>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = model::load(&mut tx, &principal, id).await?;
    tx.commit().await?;
    let request = again(&app, &email, input.to).await?;
    deliver(&app, &principal, request, submission(&headers)?).await
}

pub async fn again(app: &App, email: &model::Stored, to: Option<Value>) -> Result<Value> {
    if email.content_purged_at.is_some() {
        return Err(attachments::purged());
    }
    let stored = &email.row.request;
    if stored["html"].is_null() && stored["text"].is_null() {
        return Err(ApiError::validation(
            "The content of this email was not stored, so it cannot be sent again.",
        )
        .hint("Turn on `store_content` with PATCH /settings to resend future emails."));
    }
    let mut request: Map<String, Value> = [
        "from",
        "to",
        "cc",
        "bcc",
        "reply_to",
        "subject",
        "html",
        "text",
        "headers",
        "tags",
        "topic_id",
        "traffic_class",
    ]
    .into_iter()
    .filter(|field| !stored[field].is_null())
    .map(|field| (field.to_owned(), stored[field].clone()))
    .collect();
    if let Some(to) = to {
        request.insert("to".into(), to);
        request.remove("cc");
        request.remove("bcc");
    }
    let mut files = Vec::new();
    for file in attachments::files(email) {
        files.push(load(app, file).await?);
    }
    request.insert("attachments".into(), files.into());
    Ok(Value::Object(request))
}

async fn load(app: &App, file: File) -> Result<Value> {
    let content = app.store.get(&file.key, app.config.mime_max_bytes).await?;
    Ok(json!({
        "filename": file.filename.as_deref().unwrap_or("attachment"),
        "content_type": file.content_type,
        "content_id": file.content_id,
        "content": STANDARD.encode(content),
    }))
}

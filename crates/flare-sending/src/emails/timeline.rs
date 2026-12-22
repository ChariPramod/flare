use super::model;
use axum::{Json, extract::State};
use chrono::{DateTime, Duration, Utc};
use flare_core::{App, Id, Principal, Result, db::Tx};
use flare_delivery::visitor;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Debug, Serialize)]
struct Entry {
    at: DateTime<Utc>,
    #[serde(rename = "type")]
    kind: String,
    summary: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recipient: Option<String>,
    #[serde(skip_serializing_if = "Value::is_null")]
    data: Value,
}

pub async fn timeline(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let email = model::load(&mut tx, &principal, id).await?;
    let mut entries = deliveries(&mut tx, id).await?;
    let known: HashSet<(String, Option<String>)> = entries
        .iter()
        .map(|entry| (entry.kind.clone(), entry.recipient.clone()))
        .collect();
    entries.extend(
        outbox(&mut tx, id)
            .await?
            .into_iter()
            .filter(|entry| !known.contains(&(entry.kind.clone(), entry.recipient.clone()))),
    );
    entries.extend(attempts(&mut tx, id).await?);
    entries.extend(exchanges(&mut tx, id).await?);
    entries.extend(webhooks(&mut tx, id).await?);
    tx.commit().await?;
    if let Some(reason) = &email.row.hold_reason {
        entries.push(Entry {
            at: email.updated_at,
            kind: "email.held".into(),
            summary: format!("Waiting: {}", reason.replace('_', " ")),
            recipient: None,
            data: json!({"reason": reason}),
        });
    }
    if email.sandbox {
        for entry in &mut entries {
            if let Some(summary) = describe_captured(&entry.kind) {
                summary.clone_into(&mut entry.summary);
            }
        }
    }
    entries.sort_by_key(|entry| entry.at);
    Ok(Json(json!({
        "object": "email_timeline",
        "id": id,
        "status": email.row.status,
        "data": entries,
    })))
}

fn describe_captured(kind: &str) -> Option<&'static str> {
    match kind {
        "email.sent" => Some("Captured in the test inbox; nothing left this server"),
        "email.delivered" => Some("Marked as delivered for this test"),
        _ => None,
    }
}

fn visited(visit: &Value) -> String {
    let place = match (visit["client"].as_str(), visit["os"].as_str()) {
        (Some(client), Some(os)) => format!(" in {client} on {os}"),
        (Some(client), None) => format!(" in {client}"),
        (None, Some(os)) => format!(" on {os}"),
        (None, None) => String::new(),
    };
    if visit["actor"] == "machine" {
        format!(" by a machine, not a person{place}")
    } else {
        place
    }
}

fn describe(kind: &str, data: &Value) -> String {
    let detail = |pointer: &str| data.pointer(pointer).and_then(Value::as_str);
    let with = |text: &str, detail: Option<&str>| match detail {
        Some(detail) => format!("{text}: {detail}"),
        None => text.to_owned(),
    };
    match kind {
        "email.queued" => "Accepted and queued for delivery".into(),
        "email.scheduled" => with("Scheduled", detail("/scheduled_at")),
        "email.canceled" => "Canceled before delivery".into(),
        "email.suppressed" => "Not sent because the address is suppressed".into(),
        "email.sent" => "Handed over to the next mail server".into(),
        "email.delivered" => "Accepted by the recipient's mail server".into(),
        "email.delivery_delayed" => with(
            "Delivery is delayed and will be retried",
            detail("/delay/message"),
        ),
        "email.bounced" => with(
            "Bounced",
            detail("/bounce/message").or(detail("/diagnostic")),
        ),
        "email.complained" => "Reported as spam by the recipient".into(),
        "email.failed" => with("Failed", detail("/failed/reason").or(detail("/reason"))),
        "email.opened" => format!("Opened{}", visited(&data["open"])),
        "email.clicked" => with(
            &format!("Link clicked{}", visited(&data["click"])),
            detail("/click/link").or(detail("/url")),
        ),
        other => other.to_owned(),
    }
}

async fn deliveries(tx: &mut Tx, id: Uuid) -> Result<Vec<Entry>> {
    let rows: Vec<(String, Option<String>, Value, DateTime<Utc>)> = sqlx::query_as(
        "select type, recipient, data - 'occurred_at',
            coalesce((data->>'occurred_at')::timestamptz, created_at)
         from delivery_events where message_id = $1 order by created_at",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(kind, recipient, mut data, at)| {
            let kind = format!("email.{kind}");
            visitor::annotate(&mut data);
            Entry {
                at,
                summary: describe(&kind, &data),
                kind,
                recipient,
                data,
            }
        })
        .collect())
}

async fn outbox(tx: &mut Tx, id: Uuid) -> Result<Vec<Entry>> {
    let rows: Vec<(String, Value, DateTime<Utc>, Option<String>)> = sqlx::query_as(
        "select type, data - 'email_id' - 'recipient', created_at, data->>'recipient' from event_outbox
         where data->>'email_id' = $1 and type like 'email.%' and target_endpoint_id is null order by created_at, id",
    )
    .bind(id.to_string())
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|(kind, data, at, recipient)| Entry {
            at,
            summary: describe(&kind, &data),
            recipient,
            kind,
            data,
        })
        .collect())
}

#[derive(sqlx::FromRow)]
struct Attempt {
    ordinal: i32,
    provider: String,
    status: String,
    error: Option<String>,
    diagnostics: Value,
    started_at: DateTime<Utc>,
    finished_at: Option<DateTime<Utc>>,
}

async fn attempts(tx: &mut Tx, id: Uuid) -> Result<Vec<Entry>> {
    let rows: Vec<Attempt> = sqlx::query_as(
        "select ordinal, provider, status, error, diagnostics, started_at, finished_at
         from transport_attempts where message_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    let mut entries = Vec::new();
    for attempt in rows {
        entries.push(Entry {
            at: attempt.started_at,
            kind: "attempt.started".into(),
            summary: format!(
                "Attempt {} started over {}",
                attempt.ordinal, attempt.provider
            ),
            recipient: None,
            data: json!({"attempt": attempt.ordinal, "transport": attempt.provider}),
        });
        if let Some(at) = attempt.finished_at {
            let outcome = attempt.status.replace('_', " ");
            entries.push(Entry {
                at,
                kind: "attempt.finished".into(),
                summary: match &attempt.error {
                    Some(error) => format!("Attempt {}: {outcome}, {error}", attempt.ordinal),
                    None => format!("Attempt {}: {outcome}", attempt.ordinal),
                },
                recipient: None,
                data: json!({
                    "attempt": attempt.ordinal,
                    "status": attempt.status,
                    "error": attempt.error,
                    "diagnostics": attempt.diagnostics,
                }),
            });
        }
    }
    Ok(entries)
}

#[derive(sqlx::FromRow)]
struct Exchange {
    destination: String,
    host: Option<String>,
    remote_ip: Option<String>,
    tls_version: Option<String>,
    steps: Value,
    duration_ms: i32,
    created_at: DateTime<Utc>,
}

async fn exchanges(tx: &mut Tx, id: Uuid) -> Result<Vec<Entry>> {
    let rows: Vec<Exchange> = sqlx::query_as(
        "select destination, host, remote_ip, tls_version, steps, duration_ms, created_at
         from smtp_exchanges where message_id = $1 order by created_at",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    let mut entries = Vec::new();
    for exchange in rows {
        let mut at = exchange.created_at - Duration::milliseconds(exchange.duration_ms.into());
        for step in exchange.steps.as_array().into_iter().flatten() {
            at += Duration::milliseconds(step["ms"].as_i64().unwrap_or(0));
            let name = step["name"].as_str().unwrap_or("step");
            let host = exchange.host.as_deref().unwrap_or(&exchange.destination);
            let reply = [
                step["code"].to_string(),
                step["reply"].as_str().unwrap_or_default().into(),
            ]
            .into_iter()
            .filter(|part| !part.is_empty() && part != "null")
            .collect::<Vec<_>>()
            .join(" ");
            entries.push(Entry {
                at,
                kind: "smtp.step".into(),
                summary: format!("{name} ({host}) {reply}").trim_end().to_owned(),
                recipient: None,
                data: json!({
                    "step": name,
                    "code": step["code"],
                    "reply": step["reply"],
                    "ms": step["ms"],
                    "destination": exchange.destination,
                    "host": exchange.host,
                    "ip": exchange.remote_ip,
                    "tls": exchange.tls_version,
                }),
            });
        }
    }
    Ok(entries)
}

#[derive(sqlx::FromRow)]
struct Webhook {
    event: String,
    endpoint_id: Uuid,
    url: String,
    status: String,
    attempts: i32,
    error: Option<String>,
    created_at: DateTime<Utc>,
    delivered_at: Option<DateTime<Utc>>,
}

async fn webhooks(tx: &mut Tx, id: Uuid) -> Result<Vec<Entry>> {
    let rows: Vec<Webhook> = sqlx::query_as(
        "select e.type as event, w.id as endpoint_id, w.url, d.status, d.attempts, d.error, d.created_at, d.delivered_at
         from event_outbox e
         join webhook_deliveries d on d.event_id = e.id and d.org_id = e.org_id and d.environment_id = e.environment_id
         join webhook_endpoints w on w.id = d.endpoint_id
         where e.data->>'email_id' = $1 order by d.created_at",
    )
    .bind(id.to_string())
    .fetch_all(&mut **tx)
    .await?;
    Ok(rows
        .into_iter()
        .map(|hook| Entry {
            at: hook.delivered_at.unwrap_or(hook.created_at),
            kind: format!("webhook.{}", hook.status),
            summary: match hook.status.as_str() {
                "delivered" => format!("Webhook for {} delivered to {}", hook.event, hook.url),
                "failed" => format!("Webhook for {} to {} failed", hook.event, hook.url),
                _ => format!("Webhook for {} to {} is pending", hook.event, hook.url),
            },
            recipient: None,
            data: json!({
                "event": hook.event,
                "endpoint_id": hook.endpoint_id,
                "attempts": hook.attempts,
                "error": hook.error,
            }),
        })
        .collect())
}

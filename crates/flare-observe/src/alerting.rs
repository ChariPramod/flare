use crate::{
    alerts::{Metric, RULES, Rule},
    events::iso,
};
use anyhow::Context;
use chrono::{DateTime, Utc};
use flare_core::{App, Job, Principal, Role, Tenant, auth::Actor, db::Tx, outbox};
use flare_delivery::{Submission, policy::recipients_used, submit};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::time::Duration;
use uuid::Uuid;

const BATCH: i64 = 100;
const EVERY: Duration = Duration::from_secs(60);
const RECOVERY: chrono::Duration = chrono::Duration::minutes(10);

pub fn jobs() -> Vec<Job> {
    vec![
        Job::new(
            "alert-rules",
            EVERY,
            |app| async move { evaluate(&app).await },
        ),
        Job::new(
            "alert-emails",
            EVERY,
            |app| async move { notify(&app).await },
        ),
    ]
}

async fn evaluate(app: &App) -> anyhow::Result<u64> {
    let due: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "with due as materialized (select id from alert_rules
            where enabled and (evaluated_at is null or evaluated_at < now() - interval '50 seconds')
            order by evaluated_at nulls first limit $1 for update skip locked)
         update alert_rules r set evaluated_at = now() from due where r.id = due.id
         returning r.id, r.org_id, r.environment_id",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let count = due.len() as u64;
    for (id, org_id, environment_id) in due {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        if let Err(error) = judge(app, tenant, id).await {
            tracing::error!(rule_id = %id, %error, "alert rule evaluation failed");
        }
    }
    Ok(count)
}

async fn judge(app: &App, tenant: Tenant, id: Uuid) -> sqlx::Result<()> {
    let mut tx = app.tenant(tenant).await?;
    let mut query = QueryBuilder::<Postgres>::new(RULES);
    query
        .push(" and enabled and id = ")
        .push_bind(id)
        .push(" for update");
    let rule: Option<Rule> = query.build_query_as().fetch_optional(&mut *tx).await?;
    let Some((rule, metric)) =
        rule.and_then(|rule| Metric::parse(&rule.metric).map(|metric| (rule, metric)))
    else {
        return Ok(());
    };
    let value = measure(&mut tx, tenant, &rule, metric).await?;
    let open: Option<(Uuid, DateTime<Utc>)> = sqlx::query_as(
        "select id, created_at from operation_alerts where rule_id = $1 and resolved_at is null for update",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let breached = value.is_some_and(|value| value >= rule.threshold);
    let now = Utc::now();
    let recovering_since = match open {
        Some(_) if !breached => Some(rule.recovering_since.unwrap_or(now)),
        _ => None,
    };
    let recovered = recovering_since.is_some_and(|since| now - since >= RECOVERY);
    let mut changed = true;
    match (open, breached) {
        (None, true) => trigger(&mut tx, tenant, &rule, metric, value.unwrap_or_default()).await?,
        (Some((alert, opened_at)), false) if recovered => {
            resolve(&mut tx, tenant, &rule, metric, value, alert, opened_at).await?;
        }
        _ => changed = false,
    }
    sqlx::query("update alert_rules set last_value = $2, recovering_since = $3 where id = $1")
        .bind(id)
        .bind(value)
        .bind(recovering_since.filter(|_| !recovered))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    if changed {
        app.events_ready.notify_waiters();
    }
    Ok(())
}

async fn measure(
    tx: &mut Tx,
    tenant: Tenant,
    rule: &Rule,
    metric: Metric,
) -> sqlx::Result<Option<f64>> {
    let round = |value: f64| (value * 100.0).round() / 100.0;
    let value = match metric {
        Metric::BounceRate => rate(tx, rule, "bounced", "sent").await?,
        Metric::ComplaintRate => rate(tx, rule, "complained", "delivered").await?,
        Metric::DeliveryLatency => {
            sqlx::query_scalar(
                "select percentile_cont(0.95) within group (order by
                    greatest(extract(epoch from r.sent_at - greatest(m.created_at, m.scheduled_at)), 0)::float8)
                 from delivery_events e join messages m on m.id = e.message_id and not m.sandbox
                 join message_recipients r on r.org_id = m.org_id and r.environment_id = m.environment_id
                    and r.message_id = m.id and r.address = e.recipient
                 where e.type = 'sent' and e.created_at > now() - make_interval(mins => $1)",
            )
            .bind(rule.window_minutes)
            .fetch_one(&mut **tx)
            .await?
        }
        Metric::QueueDepth => {
            sqlx::query_scalar(
                "select count(*)::float8 from messages where delivery_finished_at is null and not sandbox
                    and next_attempt_at <= now() and scheduled_at <= now()
                    and status in ('queued', 'scheduled', 'sent', 'delivery_delayed')",
            )
            .fetch_one(&mut **tx)
            .await?
        }
        Metric::WebhookFailures => {
            sqlx::query_scalar(
                "select count(*)::float8 from webhook_attempts
                 where error is not null and started_at > now() - make_interval(mins => $1)",
            )
            .bind(rule.window_minutes)
            .fetch_one(&mut **tx)
            .await?
        }
        Metric::QuotaUsage => {
            let used = recipients_used(tx, tenant).await?;
            let limit: i32 = sqlx::query_scalar("select daily_limit from sending_policies")
                .fetch_one(&mut **tx)
                .await?;
            Some(used as f64 / f64::from(limit.max(1)) * 100.0)
        }
    };
    Ok(value.map(round))
}

async fn rate(
    tx: &mut Tx,
    rule: &Rule,
    part: &'static str,
    whole: &'static str,
) -> sqlx::Result<Option<f64>> {
    let (part, whole): (i64, i64) = sqlx::query_as(
        "select count(distinct (e.message_id, e.recipient)) filter (where e.type = $1),
            count(distinct (e.message_id, e.recipient)) filter (where e.type = $2)
         from delivery_events e join messages m on m.id = e.message_id and not m.sandbox
         where e.type in ($1, $2) and e.created_at > now() - make_interval(mins => $3)",
    )
    .bind(part)
    .bind(whole)
    .bind(rule.window_minutes)
    .fetch_one(&mut **tx)
    .await?;
    let enough = whole > 0 && whole >= i64::from(rule.minimum_sent);
    Ok(enough.then(|| part as f64 / whole as f64 * 100.0))
}

fn describe(rule: &Rule, metric: Metric, value: Option<f64>) -> Value {
    json!({
        "rule_id": rule.id,
        "name": rule.name,
        "metric": rule.metric,
        "unit": metric.unit(),
        "value": value,
        "threshold": rule.threshold,
        "window_minutes": rule.window_minutes,
    })
}

async fn trigger(
    tx: &mut Tx,
    tenant: Tenant,
    rule: &Rule,
    metric: Metric,
    value: f64,
) -> sqlx::Result<()> {
    let message = metric.breach(value, rule.threshold);
    let mut details = describe(rule, metric, Some(value));
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "insert into operation_alerts(org_id, environment_id, kind, resource_id, rule_id, message,
            details, email_pending)
         values ($1, $2, $3, $4, $4, $5, $6, $7) returning id, created_at",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(metric.as_str())
    .bind(rule.id)
    .bind(&message)
    .bind(&details)
    .bind(!rule.emails.is_empty())
    .fetch_one(&mut **tx)
    .await?;
    details["id"] = json!(id);
    details["message"] = message.into();
    details["triggered_at"] = iso(created_at).into();
    outbox::emit(tx, tenant, "alert.triggered", details).await?;
    Ok(())
}

async fn resolve(
    tx: &mut Tx,
    tenant: Tenant,
    rule: &Rule,
    metric: Metric,
    value: Option<f64>,
    alert: Uuid,
    opened_at: DateTime<Utc>,
) -> sqlx::Result<()> {
    let resolved_at: DateTime<Utc> = sqlx::query_scalar(
        "update operation_alerts set resolved_at = now(), email_pending = $2 where id = $1
         returning resolved_at",
    )
    .bind(alert)
    .bind(!rule.emails.is_empty())
    .fetch_one(&mut **tx)
    .await?;
    let mut details = describe(rule, metric, value);
    details["id"] = json!(alert);
    details["message"] = match value {
        Some(value) => format!("{} is back to {}.", metric.label(), metric.show(value)),
        None => format!("{} is back to normal.", metric.label()),
    }
    .into();
    details["triggered_at"] = iso(opened_at).into();
    details["resolved_at"] = iso(resolved_at).into();
    outbox::emit(tx, tenant, "alert.resolved", details).await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct Notice {
    id: Uuid,
    org_id: Uuid,
    environment_id: Uuid,
    message: String,
    resolved: bool,
    stale: bool,
    name: Option<String>,
    emails: Option<Vec<String>>,
    sender: Option<String>,
    production: bool,
    webhook: bool,
}

async fn notify(app: &App) -> anyhow::Result<u64> {
    let notices: Vec<Notice> = sqlx::query_as(
        "select a.id, a.org_id, a.environment_id, a.message, a.resolved_at is not null as resolved,
            coalesce(a.resolved_at, a.created_at) < now() - interval '1 day' as stale, 
            coalesce(r.name, (select w.name from webhook_endpoints w where w.id = a.resource_id)) as name,
            case when a.kind = 'webhook.disabled' then array(select u.email from memberships m
                join users u on u.id = m.user_id where m.org_id = a.org_id and m.role = 'owner'
                order by u.created_at limit 10) else r.emails end as emails,
            a.kind = 'webhook.disabled' as webhook,
            (select d.name from domains d where d.org_id = a.org_id and d.environment_id = a.environment_id
                and d.status = 'verified' and d.sending and d.deleted_at is null
                order by d.created_at limit 1) as sender,
            e.name = 'Production' as production
         from operation_alerts a left join alert_rules r on r.id = a.rule_id
         join environments e on e.id = a.environment_id
         where a.email_pending order by a.created_at limit $1",
    )
    .bind(BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut sent = 0;
    for notice in notices {
        match email(app, &notice).await {
            Ok(()) => sent += 1,
            Err(error) if notice.stale => {
                tracing::error!(alert_id = %notice.id, error = %format!("{error:#}"), "alert email given up");
            }
            Err(error) => {
                tracing::warn!(alert_id = %notice.id, error = %format!("{error:#}"), "alert email not sent yet");
                continue;
            }
        }
        sqlx::query(
            "update operation_alerts set email_pending = false
             where id = $1 and (resolved_at is not null) = $2",
        )
        .bind(notice.id)
        .bind(notice.resolved)
        .execute(&app.db)
        .await?;
    }
    Ok(sent)
}

async fn email(app: &App, notice: &Notice) -> anyhow::Result<()> {
    let recipients = notice.emails.as_deref().unwrap_or_default();
    if recipients.is_empty() {
        return Ok(());
    }
    let sender = notice
        .sender
        .as_deref()
        .context("alert emails need a verified sending domain")?;
    let name = notice.name.as_deref().unwrap_or("Alert");
    let (state, subject) = match notice.resolved {
        _ if notice.webhook => ("paused", format!("Webhook paused: {name}")),
        true => ("resolved", format!("Resolved: {name}")),
        false => ("triggered", format!("Alert: {name}")),
    };
    let text = match notice.resolved {
        _ if notice.webhook => format!(
            "{}\n\nOpen {} and choose the webhook to resume it.",
            notice.message, app.config.web_origin
        ),
        true => format!(
            "The alert \"{name}\" is resolved.\n\nIt started with: {}",
            notice.message
        ),
        false => format!(
            "{}\n\nOpen {} to see what is happening. You will get one more email when it is back to normal.",
            notice.message, app.config.web_origin
        ),
    };
    let request = json!({
        "from": format!("Flare alerts <alerts@{sender}>"),
        "to": recipients,
        "subject": subject,
        "text": text,
    });
    let principal = Principal {
        tenant: Tenant {
            org_id: notice.org_id,
            environment_id: notice.environment_id,
        },
        actor: Actor::Session {
            user_id: Uuid::nil(),
            session_id: Uuid::nil(),
        },
        role: Role::Developer,
        sending_only: false,
        domain_id: None,
        can_manage_keys: false,
        allow_publish: false,
        production: notice.production,
    };
    let submission = Submission {
        idempotency_key: Some(format!("alert/{}/{state}", notice.id)),
        ..Submission::default()
    };
    submit(app, &principal, vec![request], submission).await?;
    Ok(())
}

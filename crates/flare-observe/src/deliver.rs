use crate::{events::Event, fanout, headers::Headers};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use chrono::{DateTime, Utc};
use flare_core::{
    App, Job, Tenant, crypto::hmac_sha256, db::Tx, http::SafeRequest, outbox, redact::redact,
};
use futures::future::join_all;
use reqwest::{
    Method,
    header::{CONTENT_TYPE, HeaderName, HeaderValue, USER_AGENT},
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};
use tokio::sync::Notify;
use url::Url;
use uuid::Uuid;

pub const RETRY_SECONDS: [i32; 8] = [0, 5, 300, 1800, 7200, 18000, 36000, 36000];
pub const MAX_IN_FLIGHT: i64 = 10;
const FAILING_DAYS: i32 = 5;
const MAX_BATCHES: i64 = 2;
const WORKERS: usize = 32;
const ORGANIZATION_SHARE: i64 = 8;
const SLOW_SHARE: i64 = 8;
const SLOW_MS: i32 = 3_000;
const CANDIDATES: i64 = 16;
const TIMEOUT: Duration = Duration::from_secs(15);
const DEADLINE: Duration = Duration::from_secs(25);
const MAX_RESPONSE: usize = 4096;

#[derive(Clone, Debug, sqlx::FromRow)]
struct Target {
    id: Uuid,
    url: String,
    enabled: bool,
    secret_cipher: String,
    previous_secret_cipher: Option<String>,
    headers_cipher: Option<String>,
}

async fn lock_target(tx: &mut Tx, id: Uuid) -> sqlx::Result<Option<Target>> {
    sqlx::query_as(
        "select id, url, enabled, secret_cipher, headers_cipher,
            case when previous_secret_until > now() then previous_secret_cipher end as previous_secret_cipher
         from webhook_endpoints where id = $1 for no key update",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await
}

#[derive(Clone, Debug)]
pub struct Attempt {
    tenant: Tenant,
    target: Target,
    claim_id: Uuid,
    delivery_id: Uuid,
    event_id: Uuid,
    payload: String,
    ordinal: i32,
    cycle: i32,
}

#[derive(Clone, Debug)]
pub struct Outcome {
    pub status: Option<u16>,
    pub error: Option<String>,
    pub response: Option<String>,
    pub latency_ms: i32,
}

#[derive(Default)]
struct Workers {
    organizations: HashMap<Uuid, i64>,
    slow: i64,
}

#[derive(Default)]
struct Busy(Mutex<Workers>);

struct Slot<'a> {
    busy: &'a Busy,
    org_id: Uuid,
    slow: bool,
}

impl Busy {
    fn lock(&self) -> MutexGuard<'_, Workers> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn enter(&self, org_id: Uuid, slow: bool) -> Option<Slot<'_>> {
        let mut workers = self.lock();
        if slow && workers.slow >= SLOW_SHARE {
            return None;
        }
        let owned = workers.organizations.entry(org_id).or_default();
        if *owned >= ORGANIZATION_SHARE {
            return None;
        }
        *owned += 1;
        workers.slow += i64::from(slow);
        Some(Slot {
            busy: self,
            org_id,
            slow,
        })
    }
}

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        let mut workers = self.busy.lock();
        workers.slow -= i64::from(self.slow);
        if let Some(owned) = workers.organizations.get_mut(&self.org_id) {
            *owned -= 1;
            if *owned == 0 {
                workers.organizations.remove(&self.org_id);
            }
        }
    }
}

pub fn jobs(app: &App) -> Vec<Job> {
    let busy = Arc::new(Busy::default());
    let ready = Arc::new(Notify::new());
    let wake = ready.clone();
    let dispatch = Job::new("webhook-dispatch", Duration::from_secs(1), move |app| {
        let wake = wake.clone();
        async move {
            let recovered = fanout::recover(&app).await?;
            let dispatched = fanout::fan_out(&app).await?;
            wake.notify_one();
            Ok(recovered + dispatched)
        }
    })
    .woken_by(app.events_ready.clone());
    let workers = (0..WORKERS).map(|_| {
        let (wake, busy) = (ready.clone(), busy.clone());
        Job::new("webhook-delivery", Duration::from_secs(30), move |app| {
            let (wake, busy) = (wake.clone(), busy.clone());
            async move { work(&app, &wake, &busy).await }
        })
        .woken_by(ready.clone())
    });
    std::iter::once(dispatch).chain(workers).collect()
}

async fn work(app: &App, wake: &Notify, busy: &Busy) -> Result<u64> {
    let ((organizations, workers), slow_room): ((Vec<Uuid>, Vec<i64>), bool) = {
        let state = busy.lock();
        (
            state.organizations.clone().into_iter().unzip(),
            state.slow < SLOW_SHARE,
        )
    };
    let candidates: Vec<(Uuid, Uuid, Uuid, bool)> = sqlx::query_as(
        "with due as (
            select e.id, e.org_id, e.environment_id, e.slow, coalesce(b.workers, 0)
                + row_number() over (partition by e.org_id order by random()) as place
            from webhook_endpoints e
            cross join lateral (select from webhook_deliveries d
                where d.endpoint_id = e.id and d.status = 'pending' and d.next_attempt_at <= now() limit 1) d
            cross join lateral (select count(*) as requests, count(distinct claim_id) as batches
                from webhook_deliveries where endpoint_id = e.id and status = 'delivering') f
            left join unnest($4::uuid[], $5::bigint[]) as b(org_id, workers) on b.org_id = e.org_id
            where e.enabled and (not e.slow or $7) and f.requests < $1 and f.batches < $2
         )
         select id, org_id, environment_id, slow from due where place <= $3 order by place, random() limit $6",
    )
    .bind(MAX_IN_FLIGHT)
    .bind(MAX_BATCHES)
    .bind(ORGANIZATION_SHARE)
    .bind(&organizations)
    .bind(&workers)
    .bind(CANDIDATES)
    .bind(slow_room)
    .fetch_all(&app.db)
    .await?;
    for (id, org_id, environment_id, slow) in candidates {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let Some(_slot) = busy.enter(org_id, slow) else {
            continue;
        };
        let attempts = claim(app, tenant, id).await?;
        if attempts.is_empty() {
            continue;
        }
        wake.notify_one();
        let count = attempts.len() as u64;
        let finished = join_all(attempts.iter().map(|attempt| async move {
            let outcome = send(app, attempt).await;
            finish(app, attempt, &outcome).await
        }))
        .await;
        finished.into_iter().collect::<sqlx::Result<Vec<()>>>()?;
        return Ok(count);
    }
    Ok(0)
}

pub async fn claim(app: &App, tenant: Tenant, endpoint_id: Uuid) -> sqlx::Result<Vec<Attempt>> {
    let mut tx = app.tenant(tenant).await?;
    let target = lock_target(&mut tx, endpoint_id).await?;
    let Some(target) = target.filter(|target| target.enabled) else {
        return Ok(Vec::new());
    };
    let (requests, batches): (i64, i64) = sqlx::query_as(
        "select count(*), count(distinct claim_id) from webhook_deliveries
         where endpoint_id = $1 and status = 'delivering'",
    )
    .bind(endpoint_id)
    .fetch_one(&mut *tx)
    .await?;
    if requests >= MAX_IN_FLIGHT || batches >= MAX_BATCHES {
        return Ok(Vec::new());
    }
    let claim_id = Uuid::new_v4();
    let claimed: Vec<(Uuid, Uuid, String, i32, i32)> = sqlx::query_as(
        "with due as materialized (select id from webhook_deliveries
            where endpoint_id = $1 and status = 'pending' and next_attempt_at <= now()
            order by next_attempt_at limit $3 for update skip locked)
         update webhook_deliveries d set status = 'delivering', claim_id = $2,
            lease_until = now() + interval '1 minute', attempts = attempts + 1,
            cycle_attempts = cycle_attempts + case when replaying then 0 else 1 end
         from due where d.id = due.id
         returning d.id, d.event_id, d.payload, d.attempts, d.cycle_attempts",
    )
    .bind(endpoint_id)
    .bind(claim_id)
    .bind(MAX_IN_FLIGHT - requests)
    .fetch_all(&mut *tx)
    .await?;
    let attempts: Vec<Attempt> = claimed
        .into_iter()
        .map(|(delivery_id, event_id, payload, ordinal, cycle)| Attempt {
            tenant,
            target: target.clone(),
            claim_id,
            delivery_id,
            event_id,
            payload,
            ordinal,
            cycle,
        })
        .collect();
    record(&mut tx, &attempts).await?;
    tx.commit().await?;
    Ok(attempts)
}

async fn record(tx: &mut Tx, attempts: &[Attempt]) -> sqlx::Result<()> {
    let Some(first) = attempts.first() else {
        return Ok(());
    };
    let deliveries: Vec<Uuid> = attempts.iter().map(|attempt| attempt.delivery_id).collect();
    let ordinals: Vec<i32> = attempts.iter().map(|attempt| attempt.ordinal).collect();
    sqlx::query(
        "insert into webhook_attempts(org_id, environment_id, delivery_id, ordinal, url)
         select $1, $2, a.delivery_id, a.ordinal, $5
         from unnest($3::uuid[], $4::int[]) as a(delivery_id, ordinal)",
    )
    .bind(first.tenant.org_id)
    .bind(first.tenant.environment_id)
    .bind(&deliveries)
    .bind(&ordinals)
    .bind(&first.target.url)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub async fn deliver_test(
    app: &App,
    tenant: Tenant,
    endpoint_id: Uuid,
    event: &Event,
) -> sqlx::Result<Option<Outcome>> {
    let mut tx = app.tenant(tenant).await?;
    let Some(target) = lock_target(&mut tx, endpoint_id).await? else {
        return Ok(None);
    };
    sqlx::query(
        "insert into event_outbox(id, org_id, environment_id, type, data, created_at,
            target_endpoint_id, test, dispatched_at, automation_dispatched_at)
         values ($1, $2, $3, $4, $5, $6, $7, true, now(), now())",
    )
    .bind(event.id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(&event.kind)
    .bind(&event.data)
    .bind(event.created_at)
    .bind(endpoint_id)
    .execute(&mut *tx)
    .await?;
    let payload = event.payload().to_string();
    let claim_id = Uuid::new_v4();
    let delivery_id: Uuid = sqlx::query_scalar(
        "insert into webhook_deliveries(org_id, environment_id, endpoint_id, event_id, payload,
            status, claim_id, lease_until, attempts, replaying)
         values ($1, $2, $3, $4, $5, 'delivering', $6, now() + interval '1 minute', 1, true)
         returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(endpoint_id)
    .bind(event.id)
    .bind(&payload)
    .bind(claim_id)
    .fetch_one(&mut *tx)
    .await?;
    let attempt = Attempt {
        tenant,
        target,
        claim_id,
        delivery_id,
        event_id: event.id,
        payload,
        ordinal: 1,
        cycle: 0,
    };
    record(&mut tx, std::slice::from_ref(&attempt)).await?;
    tx.commit().await?;
    let outcome = send(app, &attempt).await;
    finish(app, &attempt, &outcome).await?;
    Ok(Some(outcome))
}

pub fn secret_scope(tenant: Tenant, endpoint_id: Uuid) -> String {
    format!(
        "{}/{}/webhook/{endpoint_id}",
        tenant.org_id, tenant.environment_id
    )
}

pub fn sign(secret: &str, id: &str, timestamp: i64, body: &str) -> Result<String> {
    let key = secret
        .strip_prefix("whsec_")
        .and_then(|key| STANDARD.decode(key).ok())
        .context("the signing secret is malformed")?;
    ensure!(key.len() >= 24, "the signing secret is too short");
    let head = format!("{id}.{timestamp}.");
    let signature = hmac_sha256(&key, &[head.as_bytes(), body.as_bytes()]);
    Ok(format!("v1,{}", STANDARD.encode(signature)))
}

fn request(app: &App, attempt: &Attempt) -> Result<SafeRequest> {
    let id = attempt.event_id.to_string();
    let timestamp = Utc::now().timestamp();
    let scope = secret_scope(attempt.tenant, attempt.target.id);
    let signatures = std::iter::once(&attempt.target.secret_cipher)
        .chain(&attempt.target.previous_secret_cipher)
        .map(|cipher| {
            let secret = app.cipher.decrypt(cipher, &scope)?;
            sign(&secret, &id, timestamp, &attempt.payload)
        })
        .collect::<Result<Vec<_>>>()
        .context("the signing secret could not be read; rotate it")?
        .join(" ");
    let mut headers = Headers::open(
        app,
        attempt.tenant,
        attempt.target.id,
        attempt.target.headers_cipher.as_deref(),
    )?
    .to_map()?;
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(USER_AGENT, HeaderValue::from_static("Flare-Webhooks/1"));
    for (name, value) in [
        ("svix-id", id),
        ("svix-timestamp", timestamp.to_string()),
        ("svix-signature", signatures),
    ] {
        headers.insert(HeaderName::from_static(name), value.parse()?);
    }
    Ok(SafeRequest {
        method: Method::POST,
        url: Url::parse(&attempt.target.url)?,
        headers,
        body: Bytes::from(attempt.payload.clone()),
        timeout: TIMEOUT,
        max_response_bytes: MAX_RESPONSE,
        truncate: true,
    })
}

pub async fn send(app: &App, attempt: &Attempt) -> Outcome {
    let started = std::time::Instant::now();
    let failed = |error: String| Outcome {
        status: None,
        error: Some(error),
        response: None,
        latency_ms: started.elapsed().as_millis() as i32,
    };
    let request = match request(app, attempt) {
        Ok(request) => request,
        Err(error) => return failed(error.to_string()),
    };
    match tokio::time::timeout(DEADLINE, app.http.send(request)).await {
        Ok(Ok(response)) => Outcome {
            status: Some(response.status),
            error: (!(200..300).contains(&response.status))
                .then(|| format!("The endpoint answered with HTTP {}.", response.status)),
            response: Some(excerpt(&response.body)),
            latency_ms: response.latency.as_millis() as i32,
        },
        Ok(Err(error)) => failed(explain(&error)),
        Err(_) => failed("The endpoint did not answer in time.".into()),
    }
}

fn excerpt(body: &[u8]) -> String {
    let text = String::from_utf8_lossy(body).replace('\0', "");
    match redact(&Value::String(text)) {
        Value::String(clean) => clean,
        _ => String::new(),
    }
}

fn explain(error: &anyhow::Error) -> String {
    match error.downcast_ref::<reqwest::Error>() {
        Some(cause) if cause.is_timeout() => {
            format!(
                "The endpoint did not answer within {} seconds.",
                TIMEOUT.as_secs()
            )
        }
        Some(cause) if cause.is_connect() => {
            "Could not connect. Check that the endpoint is online and its TLS certificate is valid."
                .into()
        }
        Some(_) => "The endpoint closed the connection before answering.".into(),
        None => error.to_string(),
    }
}

pub async fn finish(app: &App, attempt: &Attempt, outcome: &Outcome) -> sqlx::Result<()> {
    let mut tx = app.tenant(attempt.tenant).await?;
    sqlx::query(
        "update webhook_endpoints set failing_since = case when $2 then coalesce(failing_since, now()) end, slow = $3
         where id = $1 and ((failing_since is null) = $2 or slow <> $3)",
    )
    .bind(attempt.target.id)
    .bind(outcome.error.is_some())
    .bind(outcome.latency_ms > SLOW_MS)
    .execute(&mut *tx)
    .await?;
    let held: Option<(bool, Option<DateTime<Utc>>)> = sqlx::query_as(
        "select replaying, resume_at from webhook_deliveries
         where id = $1 and claim_id = $2 and status = 'delivering' for update",
    )
    .bind(attempt.delivery_id)
    .bind(attempt.claim_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((replaying, resume_at)) = held else {
        return Ok(());
    };
    sqlx::query(
        "update webhook_attempts set status_code = $3, error = $4, response_excerpt = $5,
            latency_ms = $6, finished_at = now()
         where delivery_id = $1 and ordinal = $2",
    )
    .bind(attempt.delivery_id)
    .bind(attempt.ordinal)
    .bind(outcome.status.map(i32::from))
    .bind(&outcome.error)
    .bind(&outcome.response)
    .bind(outcome.latency_ms)
    .execute(&mut *tx)
    .await?;
    let delay = RETRY_SECONDS.get(attempt.cycle as usize).copied();
    let exhausted = outcome.error.is_some() && !replaying && delay.is_none();
    let status = match &outcome.error {
        None => "delivered",
        Some(_) if replaying && resume_at.is_none() || exhausted => "failed",
        Some(_) => "pending",
    };
    sqlx::query(
        "update webhook_deliveries set status = $2, error = $3, claim_id = null, lease_until = null,
            replaying = false, resume_at = null, delivered_at = case when $2 = 'delivered' then now() end,
            next_attempt_at = coalesce($4, now() + make_interval(secs => $5 * (1 + random() * 0.1)))
         where id = $1",
    )
    .bind(attempt.delivery_id)
    .bind(status)
    .bind(&outcome.error)
    .bind(resume_at)
    .bind(f64::from(delay.unwrap_or(0)))
    .execute(&mut *tx)
    .await?;
    if exhausted {
        disable_if_failing(&mut tx, attempt.tenant, attempt.target.id).await?;
    }
    tx.commit().await
}

pub async fn disable_if_failing(tx: &mut Tx, tenant: Tenant, id: Uuid) -> sqlx::Result<()> {
    let paused: Option<(String, DateTime<Utc>)> = sqlx::query_as(
        "with failing as (select id, failing_since as since from webhook_endpoints
            where id = $1 and enabled and failing_since <= now() - make_interval(days => $2) for update)
         update webhook_endpoints e set enabled = false, failing_since = null, updated_at = now(),
            disabled_reason = format('Flare turned this webhook off because every delivery has failed since %s UTC.',
                to_char(since at time zone 'UTC', 'YYYY-MM-DD HH24:MI'))
         from failing where e.id = failing.id returning e.disabled_reason, since",
    )
    .bind(id)
    .bind(FAILING_DAYS)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((reason, since)) = paused else {
        return Ok(());
    };
    sqlx::query(
        "insert into operation_alerts(org_id, environment_id, kind, resource_id, message, details,
            email_pending)
         values ($1, $2, 'webhook.disabled', $3, $4, $5, true)",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(id)
    .bind(format!(
        "{reason} Fix the endpoint, then resume the webhook. It can send what it missed."
    ))
    .bind(json!({"failing_since": since}))
    .execute(&mut **tx)
    .await?;
    let data = json!({"endpoint_id": id, "reason": reason});
    outbox::emit(tx, tenant, "webhook.disabled", data).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signatures_match_the_svix_reference() {
        let signature = sign(
            "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
            "msg_p5jXN8AQM9LWM0D4loKWxJek",
            1_614_265_330,
            r#"{"test": 2432232314}"#,
        );
        assert_eq!(
            signature.unwrap(),
            "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="
        );
        assert!(sign("whsec_c2hvcnQ=", "id", 0, "").is_err());
    }
}

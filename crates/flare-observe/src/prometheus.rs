use crate::samples;
use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use dashmap::DashMap;
use flare_core::{
    ApiError, App, Result,
    crypto::{hmac_matches, hmac_sha256},
};
use std::{
    fmt::{Display, Write},
    sync::{
        LazyLock,
        atomic::{AtomicU64, Ordering},
    },
    time::Duration,
};

const BUCKETS: [f64; 7] = [0.01, 0.05, 0.1, 0.5, 1.0, 5.0, 15.0];
const CONTENT_TYPE: &str = "text/plain; version=0.0.4; charset=utf-8";

static EVENTS: LazyLock<DashMap<String, u64>> = LazyLock::new(DashMap::new);
static REQUESTS: LazyLock<DashMap<(String, String, u16), Histogram>> = LazyLock::new(DashMap::new);
static DROPPED_LOGS: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
struct Histogram {
    buckets: [u64; BUCKETS.len()],
    count: u64,
    sum: f64,
}

pub fn router() -> Router<App> {
    Router::new().route("/metrics", get(metrics))
}

pub fn count_events(kinds: &[String]) {
    for kind in kinds {
        if samples::kinds().any(|known| known == kind) {
            *EVENTS.entry(kind.clone()).or_default() += 1;
        }
    }
}

pub fn count_request(method: &str, route: &str, status: u16, latency: Duration) {
    let seconds = latency.as_secs_f64();
    let mut histogram = REQUESTS
        .entry((method.to_owned(), route.to_owned(), status))
        .or_default();
    histogram.count += 1;
    histogram.sum += seconds;
    for (bucket, limit) in histogram.buckets.iter_mut().zip(BUCKETS) {
        if seconds <= limit {
            *bucket += 1;
        }
    }
}

pub fn count_dropped_log() {
    DROPPED_LOGS.fetch_add(1, Ordering::Relaxed);
}

fn authorize(app: &App, headers: &HeaderMap) -> Result<()> {
    let Some(expected) = &app.config.metrics_token else {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "The requested endpoint does not exist.",
        )
        .hint("Set METRICS_TOKEN to turn on the Prometheus endpoint."));
    };
    let given = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .unwrap_or("");
    let key = app.config.jwt_secret.as_bytes();
    let expected = hmac_sha256(key, &[expected.as_bytes()]);
    if hmac_matches(key, &[given.as_bytes()], &expected) {
        return Ok(());
    }
    Err(ApiError::new(
        StatusCode::UNAUTHORIZED,
        "invalid_metrics_token",
        "The metrics token is missing or wrong.",
    )
    .hint("Send `Authorization: Bearer METRICS_TOKEN`."))
}

struct Queue {
    kind: &'static str,
    pending: i64,
    due: i64,
    oldest_seconds: f64,
}

async fn queue(app: &App, kind: &'static str, query: &'static str) -> sqlx::Result<Queue> {
    let (pending, due, oldest_seconds): (i64, i64, f64) =
        sqlx::query_as(query).fetch_one(&app.db).await?;
    Ok(Queue {
        kind,
        pending,
        due,
        oldest_seconds,
    })
}

async fn metrics(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    authorize(&app, &headers)?;
    let mut page = Page::default();
    requests(&mut page);
    events(&mut page);
    pool(&app, &mut page);
    let statuses: Vec<(String, i64)> = sqlx::query_as(
        "select status, count(*) from messages where delivery_finished_at is null
            and status in ('queued', 'scheduled', 'held', 'sent', 'delivery_delayed')
         group by status order by status",
    )
    .fetch_all(&app.db)
    .await?;
    page.family("flare_messages", "gauge", "Unfinished emails by status");
    for (status, count) in statuses {
        page.sample("flare_messages", &[("status", &status)], count);
    }
    let queues = [
        queue(
            &app,
            "email",
            "select count(*), count(*) filter (where due), coalesce(extract(epoch from now()
                - min(greatest(next_attempt_at, scheduled_at)) filter (where due)), 0)::float8
             from (select next_attempt_at, scheduled_at, claim_id is null and next_attempt_at <= now()
                    and scheduled_at <= now() and status <> 'held' as due
                from messages where delivery_finished_at is null
                    and status in ('queued', 'scheduled', 'held', 'sent', 'delivery_delayed')) m",
        )
        .await?,
        queue(
            &app,
            "webhook",
            "select count(*), count(*) filter (where due),
                coalesce(extract(epoch from now() - min(d.next_attempt_at) filter (where due)), 0)::float8
             from (select d.next_attempt_at, e.enabled and d.next_attempt_at <= now() as due
                from webhook_deliveries d join webhook_endpoints e on e.id = d.endpoint_id
                where d.status = 'pending') d",
        )
        .await?,
        queue(
            &app,
            "outbox",
            "select count(*), count(*), coalesce(extract(epoch from now() - min(created_at)), 0)::float8
             from event_outbox where dispatched_at is null",
        )
        .await?,
    ];
    page.family(
        "flare_pending_operations",
        "gauge",
        "Pending durable operations",
    );
    for queue in &queues {
        page.sample(
            "flare_pending_operations",
            &[("kind", queue.kind)],
            queue.pending,
        );
    }
    page.family(
        "flare_due_operations",
        "gauge",
        "Durable operations that could run now",
    );
    for queue in &queues {
        page.sample("flare_due_operations", &[("kind", queue.kind)], queue.due);
    }
    page.family(
        "flare_oldest_due_operation_seconds",
        "gauge",
        "Seconds the oldest due operation has waited",
    );
    for queue in &queues {
        page.sample(
            "flare_oldest_due_operation_seconds",
            &[("kind", queue.kind)],
            queue.oldest_seconds,
        );
    }
    Ok(([(header::CONTENT_TYPE, CONTENT_TYPE)], page.0).into_response())
}

fn requests(page: &mut Page) {
    let name = "flare_http_seconds";
    page.family(name, "histogram", "HTTP response duration");
    let mut rows: Vec<_> = REQUESTS.iter().collect();
    rows.sort_by(|a, b| a.key().cmp(b.key()));
    for row in rows {
        let (method, route, status) = row.key();
        let status = status.to_string();
        let labels = [
            ("method", method.as_str()),
            ("route", route.as_str()),
            ("status", status.as_str()),
        ];
        for (limit, count) in BUCKETS.iter().zip(row.buckets) {
            let limit = limit.to_string();
            let labels = [labels.as_slice(), &[("le", limit.as_str())]].concat();
            page.sample("flare_http_seconds_bucket", &labels, count);
        }
        let labels_inf = [labels.as_slice(), &[("le", "+Inf")]].concat();
        page.sample("flare_http_seconds_bucket", &labels_inf, row.count);
        page.sample("flare_http_seconds_sum", &labels, row.sum);
        page.sample("flare_http_seconds_count", &labels, row.count);
    }
    let name = "flare_request_logs_dropped_total";
    page.family(name, "counter", "Request logs dropped under load");
    page.sample(name, &[], DROPPED_LOGS.load(Ordering::Relaxed));
}

fn events(page: &mut Page) {
    let name = "flare_events_total";
    page.family(
        name,
        "counter",
        "Events dispatched by type, such as email.delivered or email.bounced",
    );
    let mut rows: Vec<_> = EVENTS.iter().collect();
    rows.sort_by(|a, b| a.key().cmp(b.key()));
    for row in rows {
        page.sample(name, &[("type", row.key())], *row.value());
    }
}

fn pool(app: &App, page: &mut Page) {
    let name = "flare_database_connections";
    let idle = app.db.num_idle() as u64;
    let open = u64::from(app.db.size());
    page.family(name, "gauge", "Database pool connections by state");
    page.sample(name, &[("state", "idle")], idle);
    page.sample(name, &[("state", "in_use")], open.saturating_sub(idle));
    page.sample(name, &[("state", "limit")], app.config.database_pool);
}

#[derive(Default)]
struct Page(String);

impl Page {
    fn family(&mut self, name: &str, kind: &str, help: &str) {
        let _ = writeln!(self.0, "# HELP {name} {help}\n# TYPE {name} {kind}");
    }

    fn sample(&mut self, name: &str, labels: &[(&str, &str)], value: impl Display) {
        let labels: Vec<String> = labels
            .iter()
            .map(|(label, value)| format!("{label}=\"{}\"", escape(value)))
            .collect();
        let labels = match labels.is_empty() {
            true => String::new(),
            false => format!("{{{}}}", labels.join(",")),
        };
        let _ = writeln!(self.0, "{name}{labels} {value}");
    }
}

fn escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}

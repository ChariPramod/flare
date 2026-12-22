use crate::{
    operational::{Collection, DUE, FAILURES, PENDING, SAFETY, collect},
    samples,
};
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
    counters::{JOB_RUNS, PROVIDER_ATTEMPTS},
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
    Router::new().route("/internal/metrics", get(metrics))
}

pub fn worker_router() -> Router<App> {
    router().route("/metrics", get(metrics))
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
    let missing = || {
        ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "The requested endpoint does not exist.",
        )
    };
    let Some(expected) = &app.config.metrics_token else {
        return Err(missing().hint("Set METRICS_TOKEN to turn on the Prometheus endpoint."));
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
    Err(missing().hint("Send `Authorization: Bearer METRICS_TOKEN`."))
}

async fn metrics(State(app): State<App>, headers: HeaderMap) -> Result<Response> {
    authorize(&app, &headers)?;
    let mut page = Page::new(&app);
    process(&mut page);
    requests(&mut page);
    events(&mut page);
    jobs(&mut page);
    pool(&app, &mut page);
    operations(&mut page, &collect(&app).await);
    messages(&app, &mut page).await;
    Ok(([(header::CONTENT_TYPE, CONTENT_TYPE)], page.text).into_response())
}

async fn messages(app: &App, page: &mut Page) {
    let statuses: sqlx::Result<Vec<(String, i64)>> = sqlx::query_as(
        "select status, count(*) from messages where delivery_finished_at is null
            and status in ('queued', 'scheduled', 'held', 'sent', 'delivery_delayed')
         group by status order by status",
    )
    .fetch_all(&app.db)
    .await;
    page.family("flare_messages", "gauge", "Unfinished emails by status");
    for (status, count) in statuses.unwrap_or_default() {
        page.sample("flare_messages", &[("status", &status)], count);
    }
}

fn operations(page: &mut Page, collection: &Collection) {
    let name = "flare_operational_collection_success";
    page.family(
        name,
        "gauge",
        "Whether the last durable operational snapshot succeeded",
    );
    page.sample(name, &[], u8::from(collection.fresh));
    let name = "flare_dependency_ready";
    page.family(
        name,
        "gauge",
        "Whether the last probe of a shared dependency succeeded",
    );
    for (dependency, ready) in [
        ("database", collection.fresh),
        ("objects", collection.objects_ready),
    ] {
        page.sample(name, &[("dependency", dependency)], u8::from(ready));
    }
    let Some(snapshot) = &collection.snapshot else {
        return;
    };
    let name = "flare_operational_collection_timestamp_seconds";
    page.family(
        name,
        "gauge",
        "Unix time of the last complete durable operational snapshot",
    );
    page.sample(name, &[], snapshot.taken_at);
    for (name, help, metric, kinds) in [
        (
            "flare_pending_operations",
            "Pending durable operations, capped at 10001",
            "pending",
            PENDING.as_slice(),
        ),
        (
            "flare_due_operations",
            "Durable operations that could run now, capped at 10001",
            "due",
            &DUE,
        ),
        (
            "flare_dead_letters",
            "Persisted terminal failures, capped at 10001",
            "failed",
            &FAILURES,
        ),
        (
            "flare_sending_safety_issues",
            "Sending records that need an inspection, capped at 10001",
            "safety",
            &SAFETY,
        ),
    ] {
        page.family(name, "gauge", help);
        for kind in kinds {
            page.sample(name, &[("kind", kind)], snapshot.count(metric, kind));
        }
    }
    let name = "flare_oldest_due_operation_seconds";
    page.family(
        name,
        "gauge",
        "Seconds the oldest due operation has waited, zero when there is none",
    );
    for kind in DUE {
        page.sample(name, &[("kind", kind)], snapshot.age(kind));
    }
}

fn jobs(page: &mut Page) {
    let name = "flare_jobs_total";
    page.family(name, "counter", "Completed background job invocations");
    for ((queue, outcome), count) in JOB_RUNS.rows() {
        page.sample(name, &[("queue", &queue), ("outcome", &outcome)], count);
    }
    let name = "flare_provider_attempts_total";
    page.family(name, "counter", "Email transport attempts");
    for ((provider, outcome), count) in PROVIDER_ATTEMPTS.rows() {
        let labels = [
            ("provider", provider.as_str()),
            ("outcome", outcome.as_str()),
        ];
        page.sample(name, &labels, count);
    }
}

fn process(page: &mut Page) {
    let status = std::fs::read_to_string("/proc/self/status").unwrap_or_default();
    let Some(bytes) = resident_bytes(&status) else {
        return;
    };
    let name = "flare_process_resident_memory_bytes";
    page.family(name, "gauge", "Resident memory size in bytes");
    page.sample(name, &[], bytes);
}

fn resident_bytes(status: &str) -> Option<u64> {
    let line = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))?;
    let kilobytes: u64 = line.trim().strip_suffix("kB")?.trim().parse().ok()?;
    Some(kilobytes * 1024)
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

struct Page {
    text: String,
    service: String,
}

impl Page {
    fn new(app: &App) -> Self {
        let service = app.config.env.get("OTEL_SERVICE_NAME");
        Self {
            text: String::new(),
            service: service.map_or("flare", String::as_str).to_owned(),
        }
    }

    fn family(&mut self, name: &str, kind: &str, help: &str) {
        let _ = writeln!(self.text, "# HELP {name} {help}\n# TYPE {name} {kind}");
    }

    fn sample(&mut self, name: &str, labels: &[(&str, &str)], value: impl Display) {
        let labels: Vec<String> = labels
            .iter()
            .chain(&[("service", self.service.as_str())])
            .map(|(label, value)| format!("{label}=\"{}\"", escape(value)))
            .collect();
        let _ = writeln!(self.text, "{name}{{{}}} {value}", labels.join(","));
    }
}

fn escape(value: &str) -> String {
    value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_is_read_from_the_process_status() {
        let status = "Name:\tflare\nVmPeak:\t  900 kB\nVmRSS:\t   512 kB\n";
        assert_eq!(resident_bytes(status), Some(524_288));
        assert_eq!(resident_bytes(""), None);
    }
}

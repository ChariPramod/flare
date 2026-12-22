use crate::{
    client::Flare,
    error::{Error, Result},
    page::{List, Page},
    path::segment,
};
use chrono::{DateTime, SecondsFormat, Utc};
use futures::{StreamExt, stream};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{collections::HashSet, time::Duration};
use tokio::time::{Instant, timeout_at};
use uuid::Uuid;

const LARGEST_PAGE: usize = 20;
const LONGEST_CURSOR: usize = 2048;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Trigger {
    name: String,
    to: Vec<Value>,
    #[serde(skip_serializing_if = "Map::is_empty")]
    payload: Map<String, Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transaction_id: Option<String>,
    #[serde(skip)]
    idempotency_key: Option<String>,
}

impl Trigger {
    pub fn new(workflow: impl Into<String>, subscriber: impl Into<Value>) -> Self {
        Self {
            name: workflow.into(),
            to: vec![subscriber.into()],
            ..Self::default()
        }
    }

    pub fn to(mut self, subscriber: impl Into<Value>) -> Self {
        self.to.push(subscriber.into());
        self
    }

    pub fn value(mut self, name: impl Into<String>, value: impl Into<Value>) -> Self {
        self.payload.insert(name.into(), value.into());
        self
    }

    pub fn payload(mut self, payload: Map<String, Value>) -> Self {
        self.payload = payload;
        self
    }

    pub fn transaction_id(mut self, id: impl Into<String>) -> Self {
        self.transaction_id = Some(id.into());
        self
    }

    pub fn idempotency_key(mut self, key: impl Into<String>) -> Self {
        self.idempotency_key = Some(key.into());
        self
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct Triggered {
    pub transaction_id: String,
    #[serde(default)]
    pub ids: Vec<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub recipients: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RunSummary {
    pub id: String,
    pub workflow_id: String,
    pub subscriber_id: String,
    pub transaction_id: String,
    pub status: String,
    #[serde(default)]
    pub status_reason: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub next_step_at: Option<String>,
    pub created_at: String,
    #[serde(default)]
    pub completed_at: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RunStep {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub status: String,
    #[serde(default)]
    pub started_at: Option<String>,
    #[serde(default)]
    pub completed_at: Option<String>,
    #[serde(default)]
    pub output: Value,
    #[serde(default)]
    pub error: Value,
    #[serde(default)]
    pub email_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct WorkflowRun {
    #[serde(flatten)]
    pub summary: RunSummary,
    #[serde(default)]
    pub payload: Value,
    #[serde(default)]
    pub steps: Vec<RunStep>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RunState {
    pub id: String,
    pub status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Observation {
    pub checked_at: Option<String>,
    #[serde(flatten)]
    pub details: Map<String, Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct RunRecord {
    pub id: String,
    pub transaction_id: String,
    pub status: String,
    #[serde(default)]
    pub partial: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_observation: Option<Observation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observation_age_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inspection_error: Option<String>,
    #[serde(flatten)]
    pub details: Map<String, Value>,
}

#[derive(Clone, Debug)]
pub struct Reconcile {
    before: String,
    cursor: Option<String>,
    max_runs: usize,
    concurrency: usize,
    deadline: Duration,
}

impl Reconcile {
    pub fn before(timestamp: impl Into<String>) -> Self {
        Self {
            before: timestamp.into(),
            cursor: None,
            max_runs: 100,
            concurrency: 2,
            deadline: Duration::from_secs(30),
        }
    }

    pub fn cursor(mut self, cursor: impl Into<String>) -> Self {
        self.cursor = Some(cursor.into());
        self
    }

    pub fn max_runs(mut self, runs: usize) -> Self {
        self.max_runs = runs;
        self
    }

    pub fn concurrency(mut self, concurrency: usize) -> Self {
        self.concurrency = concurrency;
        self
    }

    pub fn deadline(mut self, deadline: Duration) -> Self {
        self.deadline = deadline;
        self
    }

    fn check(&self) -> Result<String> {
        let refused = |message: &str| Err(Error::Configuration(message.into()));
        if !(1..=100).contains(&self.max_runs) {
            return refused("the number of runs must be between 1 and 100");
        }
        if !(1..=4).contains(&self.concurrency) {
            return refused("the concurrency must be between 1 and 4");
        }
        if !(1000..=60_000).contains(&self.deadline.as_millis()) {
            return refused("the deadline must be between 1 and 60 seconds");
        }
        if let Some(cursor) = &self.cursor
            && !(1..=LONGEST_CURSOR).contains(&cursor.len())
        {
            return refused("the cursor must have between 1 and 2048 characters");
        }
        match DateTime::parse_from_rfc3339(&self.before) {
            Ok(at) => Ok(at.to_utc().to_rfc3339_opts(SecondsFormat::Millis, true)),
            Err(_) => refused(
                "`before` must be a time with its time zone, such as `2026-12-22T08:00:00Z`",
            ),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StopReason {
    Complete,
    Limit,
    Deadline,
    Unavailable,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Reconciliation {
    pub data: Vec<RunRecord>,
    pub before: String,
    pub next_cursor: Option<String>,
    pub complete: bool,
    pub partial: bool,
    pub inventory_complete: bool,
    pub stop_reason: StopReason,
    pub checked_at: String,
}

#[derive(Deserialize)]
struct Inventory {
    data: Vec<RunRecord>,
    next_cursor: Option<String>,
}

impl Inventory {
    fn advances(&self, size: usize, cursor: Option<&String>, seen: &mut HashSet<String>) -> bool {
        self.data.len() <= size
            && self.data.iter().all(|run| seen.insert(run.id.clone()))
            && (self.next_cursor.is_none()
                || (self.next_cursor.as_ref() != cursor && !self.data.is_empty()))
    }
}

pub struct Workflows<'a>(pub(crate) &'a Flare);

impl Workflows<'_> {
    pub async fn trigger(&self, trigger: Trigger) -> Result<Triggered> {
        self.0
            .post("/v1/events/trigger")
            .json(&trigger)?
            .idempotency_key(trigger.idempotency_key)
            .send()
            .await
    }

    pub async fn runs(&self, workflow: &str, list: List) -> Result<Page<RunSummary>> {
        self.0
            .get(format!("/workflows/{}/runs", segment(workflow)?))
            .query(&list)?
            .send()
            .await
    }

    pub async fn run(&self, workflow: &str, run: &str) -> Result<WorkflowRun> {
        self.0.get(path(workflow, run)?).send().await
    }

    pub async fn cancel_run(&self, workflow: &str, run: &str) -> Result<RunState> {
        self.0
            .post(format!("{}/cancel", path(workflow, run)?))
            .send()
            .await
    }

    pub async fn retry_run(&self, workflow: &str, run: &str) -> Result<RunState> {
        self.0
            .post(format!("{}/retry", path(workflow, run)?))
            .send()
            .await
    }

    pub async fn inspect(&self, run: Uuid) -> Result<RunRecord> {
        self.0
            .get(format!("/v1/activity/{run}/inspection"))
            .send()
            .await
    }

    pub async fn reconcile(&self, wanted: Reconcile) -> Result<Reconciliation> {
        let before = wanted.check()?;
        let deadline = Instant::now() + wanted.deadline;
        let mut seen = HashSet::new();
        let mut report = Reconciliation {
            data: Vec::new(),
            before,
            next_cursor: wanted.cursor,
            complete: false,
            partial: false,
            inventory_complete: false,
            stop_reason: StopReason::Limit,
            checked_at: String::new(),
        };
        while report.data.len() < wanted.max_runs {
            let size = LARGEST_PAGE.min(wanted.max_runs - report.data.len());
            let cursor = report.next_cursor.as_ref();
            let page =
                match timeout_at(deadline, self.inventory(&report.before, cursor, size)).await {
                    Ok(Ok(page)) if page.advances(size, cursor, &mut seen) => page,
                    Ok(Err(error)) if report.data.is_empty() && error.response().is_some() => {
                        return Err(error);
                    }
                    Ok(_) => {
                        report.stop_reason = StopReason::Unavailable;
                        break;
                    }
                    Err(_) => {
                        report.stop_reason = StopReason::Deadline;
                        break;
                    }
                };
            let runs: Vec<RunRecord> = stream::iter(page.data)
                .map(|run| self.observe(run, deadline))
                .buffered(wanted.concurrency)
                .collect()
                .await;
            report.data.extend(runs);
            report.next_cursor = page.next_cursor;
            if report.next_cursor.is_none() {
                report.inventory_complete = true;
                report.stop_reason = StopReason::Complete;
            }
            if Instant::now() >= deadline {
                report.stop_reason = StopReason::Deadline;
                break;
            }
            if report.inventory_complete {
                break;
            }
        }
        report.partial =
            report.stop_reason != StopReason::Complete || report.data.iter().any(|run| run.partial);
        report.complete = report.inventory_complete && !report.partial;
        let now = Utc::now();
        report.checked_at = now.to_rfc3339_opts(SecondsFormat::Millis, true);
        for run in &mut report.data {
            let checked = run
                .engine_observation
                .as_ref()
                .and_then(|observation| observation.checked_at.as_deref())
                .and_then(|at| DateTime::parse_from_rfc3339(at).ok());
            if let Some(checked) = checked {
                run.observation_age_ms = Some((now - checked.to_utc()).num_milliseconds().max(0));
            }
        }
        Ok(report)
    }

    async fn inventory(
        &self,
        before: &str,
        cursor: Option<&String>,
        limit: usize,
    ) -> Result<Inventory> {
        self.0
            .get("/v1/activity/reconciliation")
            .query(&json!({"before": before, "cursor": cursor, "limit": limit}))?
            .send()
            .await
    }

    async fn observe(&self, run: RunRecord, deadline: Instant) -> RunRecord {
        let inspection = async {
            let path = format!("/v1/activity/{}/inspection", segment(&run.id)?);
            self.0.get(path).send::<RunRecord>().await
        };
        let problem = match timeout_at(deadline, inspection).await {
            Ok(Ok(seen)) if seen.id == run.id && seen.transaction_id == run.transaction_id => {
                return seen;
            }
            Ok(_) => "unavailable",
            Err(_) => "deadline",
        };
        RunRecord {
            inspection_error: Some(problem.into()),
            partial: true,
            ..run
        }
    }
}

fn path(workflow: &str, run: &str) -> Result<String> {
    Ok(format!(
        "/workflows/{}/runs/{}",
        segment(workflow)?,
        segment(run)?
    ))
}

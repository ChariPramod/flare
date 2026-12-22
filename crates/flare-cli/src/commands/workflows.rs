use super::{Paging, get, post, request::idempotency_key};
use crate::{
    files,
    output::{Output, count, fields, listing, rows, table, text, time},
};
use anyhow::{Context, Result, bail};
use clap::{Args, Subcommand};
use flare_sdk::{Flare, List, Method, Reconcile, segment};
use serde_json::{Value, json};
use std::{path::PathBuf, time::Duration};
use uuid::Uuid;

#[derive(Subcommand)]
pub enum Workflows {
    #[command(about = "Start a workflow for one or more subscribers")]
    Trigger(Trigger),
    #[command(about = "List the runs of a workflow, newest first")]
    Runs {
        workflow: String,
        #[arg(long, help = "`running`, `completed`, `failed` or `cancelled`")]
        status: Option<String>,
        #[arg(long, value_name = "ID")]
        subscriber: Option<String>,
        #[arg(long, value_name = "ID")]
        transaction: Option<String>,
        #[command(flatten)]
        paging: Paging,
    },
    #[command(about = "Show one run and what each step did")]
    Run { workflow: String, run: String },
    #[command(about = "Stop a run before its next step")]
    Cancel { workflow: String, run: String },
    #[command(about = "Continue a failed run from the step that failed")]
    Retry { workflow: String, run: String },
    #[command(about = "Compare one trigger with what the engine reports about it")]
    Inspect {
        #[arg(value_name = "TRIGGER ID")]
        run: Uuid,
    },
    #[command(about = "Inspect many accepted triggers at once. Changes nothing")]
    Reconcile(Bounds),
}

#[derive(Args)]
pub struct Trigger {
    #[arg(
        required_unless_present = "file",
        conflicts_with = "file",
        help = "Identifier of the workflow, such as `welcome`"
    )]
    workflow: Option<String>,
    #[arg(long, value_name = "SUBSCRIBER", num_args = 1.., required_unless_present = "file", conflicts_with = "file", help = "Ids of the subscribers")]
    to: Vec<String>,
    #[arg(
        long,
        value_name = "JSON",
        conflicts_with = "file",
        help = "Values for the workflow, such as `{\"name\": \"Ann\"}`"
    )]
    payload: Option<String>,
    #[arg(
        long,
        value_name = "ID",
        conflicts_with = "file",
        help = "Your own id for this start; one is made up otherwise"
    )]
    transaction_id: Option<String>,
    #[arg(
        long,
        short,
        value_name = "FILE",
        help = "The whole request as JSON; `-` reads it from the input"
    )]
    file: Option<PathBuf>,
    #[arg(long, value_name = "KEY", value_parser = idempotency_key, help = "The same key never does it twice")]
    idempotency_key: Option<String>,
}

#[derive(Args)]
pub struct Bounds {
    #[arg(
        long,
        value_name = "TIME",
        help = "Only triggers from before this, such as `2026-12-22T08:00:00Z`"
    )]
    before: String,
    #[arg(long, help = "Continue a report that stopped early")]
    cursor: Option<String>,
    #[arg(long, default_value_t = 100, value_parser = clap::value_parser!(u8).range(1..=100), help = "Stop after this many triggers, 1 to 100")]
    max_runs: u8,
    #[arg(long, default_value_t = 2, value_parser = clap::value_parser!(u8).range(1..=4), help = "Triggers looked at together, 1 to 4")]
    concurrency: u8,
    #[arg(long, value_name = "MILLISECONDS", default_value_t = 30_000, value_parser = clap::value_parser!(u64).range(1000..=60_000), help = "Stop after this long, 1000 to 60000")]
    deadline_ms: u64,
}

fn body(arguments: &Trigger) -> Result<Value> {
    if let Some(path) = &arguments.file {
        return files::read_json(path);
    }
    let payload = match &arguments.payload {
        Some(text) => serde_json::from_str::<Value>(text).context("--payload is not valid JSON")?,
        None => json!({}),
    };
    if !payload.is_object() {
        bail!("--payload must be a JSON object");
    }
    let mut body = json!({"name": arguments.workflow, "to": arguments.to, "payload": payload});
    if let Some(id) = &arguments.transaction_id {
        body["transactionId"] = json!(id);
    }
    Ok(body)
}

fn run_fields(run: &Value) -> String {
    fields(&[
        ("id", text(&run["id"])),
        ("workflow", text(&run["workflow_id"])),
        ("subscriber", text(&run["subscriber_id"])),
        ("transaction", text(&run["transaction_id"])),
        ("status", text(&run["status"])),
        ("reason", text(&run["status_reason"])),
        ("error", text(&run["error"])),
        ("next step", time(&run["next_step_at"])),
        ("created", time(&run["created_at"])),
        ("completed", time(&run["completed_at"])),
    ])
}

fn describe(run: &Value) -> String {
    let steps: Vec<Vec<String>> = run["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|step| {
            vec![
                text(&step["id"]),
                text(&step["type"]),
                text(&step["status"]),
                time(&step["completed_at"]),
                text(&step["error"]["message"]),
            ]
        })
        .collect();
    if steps.is_empty() {
        return run_fields(run);
    }
    let headers = ["STEP", "TYPE", "STATUS", "COMPLETED", "ERROR"];
    format!("{}\n\n{}", run_fields(run), table(&headers, steps))
}

fn observed(run: &Value) -> String {
    match run["inspection_error"].as_str() {
        Some("deadline") => "no time left".into(),
        Some(_) => "not available".into(),
        None => text(&run["engine_observation"]["status"]).replace('_', " "),
    }
}

fn reconciled(report: &Value) -> String {
    let runs = rows(report);
    let mut parts = vec![count(runs.len() as u64, "accepted trigger")];
    if !runs.is_empty() {
        let lines = runs
            .iter()
            .map(|run| {
                vec![
                    text(&run["id"]),
                    text(&run["workflow_id"]),
                    text(&run["status"]),
                    observed(run),
                    time(&run["created_at"]),
                ]
            })
            .collect();
        let headers = ["TRIGGER ID", "WORKFLOW", "STATUS", "ENGINE", "CREATED"];
        parts.push(table(&headers, lines));
    }
    if report["complete"] != true {
        let reason = match report["stop_reason"].as_str() {
            Some("limit") => "the limit was reached",
            Some("deadline") => "the time was up",
            Some("unavailable") => "the API stopped answering",
            _ => "some triggers could not be inspected",
        };
        let more = match report["next_cursor"].as_str() {
            Some(cursor) => format!(" Continue with `--cursor {cursor}`."),
            None => String::new(),
        };
        parts.push(format!("This report is not complete: {reason}.{more}"));
    }
    parts.join("\n\n")
}

pub async fn run(flare: &Flare, output: Output, command: Workflows) -> Result<()> {
    match command {
        Workflows::Trigger(arguments) => {
            let request = flare
                .request(Method::POST, "/v1/events/trigger")
                .json(&body(&arguments)?)?
                .idempotency_key(arguments.idempotency_key)
                .retries(0);
            let accepted: Value = request.send().await?;
            output.show(&accepted, |accepted| {
                let recipients = accepted["recipients"].as_u64().unwrap_or(1);
                let started = format!(
                    "Started for {}. Transaction {}",
                    count(recipients, "subscriber"),
                    text(&accepted["transactionId"])
                );
                match accepted["ids"][0].as_str() {
                    Some(id) => {
                        format!("{started}\nFollow it with `flare workflows inspect {id}`")
                    }
                    None => started,
                }
            });
        }
        Workflows::Runs {
            workflow,
            status,
            subscriber,
            transaction,
            paging,
        } => {
            let filter = json!({"status": status, "subscriber_id": subscriber, "transaction_id": transaction});
            let runs: Value = flare
                .request(
                    Method::GET,
                    format!("/workflows/{}/runs", segment(&workflow)?),
                )
                .query(&List::from(paging))?
                .query(&filter)?
                .send()
                .await?;
            output.show(&runs, |runs| {
                listing(
                    runs,
                    "No runs yet.",
                    &["ID", "SUBSCRIBER", "STATUS", "CREATED", "ERROR"],
                    |run| {
                        vec![
                            text(&run["id"]),
                            text(&run["subscriber_id"]),
                            text(&run["status"]),
                            time(&run["created_at"]),
                            text(&run["error"]),
                        ]
                    },
                )
            });
        }
        Workflows::Run { workflow, run } => {
            output.show(&get(flare, path(&workflow, &run)?).await?, describe);
        }
        Workflows::Cancel { workflow, run } => {
            let path = format!("{}/cancel", path(&workflow, &run)?);
            let state = post(flare, path, &json!({})).await?;
            output.show(&state, |state| format!("Canceled {}", text(&state["id"])));
        }
        Workflows::Retry { workflow, run } => {
            let path = format!("{}/retry", path(&workflow, &run)?);
            let state = post(flare, path, &json!({})).await?;
            output.show(&state, |state| {
                format!("{} is {}", text(&state["id"]), text(&state["status"]))
            });
        }
        Workflows::Inspect { run } => {
            let run = get(flare, format!("/v1/activity/{run}/inspection")).await?;
            output.show(&run, |run| {
                let observation = &run["engine_observation"];
                let cancellation = &run["cancellation"];
                let cancel = match cancellation["eligible"].as_bool() {
                    Some(true) => "possible".to_owned(),
                    _ => format!(
                        "not possible: {}",
                        text(&cancellation["reason"]).replace('_', " ")
                    ),
                };
                format!(
                    "{}\n{}",
                    run_fields(run),
                    fields(&[
                        ("engine", observed(run)),
                        ("checked", time(&observation["checked_at"])),
                        ("cancel", cancel),
                    ])
                )
            });
        }
        Workflows::Reconcile(bounds) => {
            let mut wanted = Reconcile::before(bounds.before)
                .max_runs(bounds.max_runs.into())
                .concurrency(bounds.concurrency.into())
                .deadline(Duration::from_millis(bounds.deadline_ms));
            if let Some(cursor) = bounds.cursor {
                wanted = wanted.cursor(cursor);
            }
            let report = flare.workflows().reconcile(wanted).await?;
            output.show(&json!(report), reconciled);
        }
    }
    Ok(())
}

fn path(workflow: &str, run: &str) -> Result<String> {
    Ok(format!(
        "/workflows/{}/runs/{}",
        segment(workflow)?,
        segment(run)?
    ))
}

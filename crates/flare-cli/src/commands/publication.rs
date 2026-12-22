use super::{get, post};
use crate::{
    files,
    output::{Output, count, table, text},
};
use anyhow::{Result, bail, ensure};
use clap::{Args, Subcommand};
use flare_sdk::{Flare, segment};
use serde_json::{Value, json};
use std::path::PathBuf;

const KINDS: [&str; 4] = ["workflows", "automations", "layouts", "translations"];

#[derive(Subcommand)]
pub enum Publication {
    #[command(about = "Show what is different between development and production")]
    Diff,
    #[command(about = "Copy workflows, automations, layouts and translations to production")]
    Publish(Publish),
    #[command(about = "Show how far a publication is")]
    Status { id: String },
    #[command(about = "Continue a publication that failed")]
    Retry { id: String },
}

#[derive(Args)]
pub struct Publish {
    #[arg(long, conflicts_with_all = ["file", "workflow", "automation", "layout", "translation"], help = "Publish everything that is new or changed")]
    all: bool,
    #[arg(long, value_name = "ID", help = "Publish this one; repeat it for more")]
    workflow: Vec<String>,
    #[arg(long, value_name = "ID", help = "Publish this one; repeat it for more")]
    automation: Vec<String>,
    #[arg(long, value_name = "ID", help = "Publish this one; repeat it for more")]
    layout: Vec<String>,
    #[arg(
        long,
        value_name = "WORKFLOW",
        help = "Publish this one; repeat it for more"
    )]
    translation: Vec<String>,
    #[arg(
        long,
        value_name = "TOKEN",
        help = "Refuse if anything changed since the diff that showed this token"
    )]
    diff_token: Option<String>,
    #[arg(long, help = "Only show what would be published")]
    dry_run: bool,
    #[arg(long, short, value_name = "FILE", conflicts_with_all = ["workflow", "automation", "layout", "translation", "diff_token"], help = "The selection as JSON; `-` reads it from the input")]
    file: Option<PathBuf>,
}

fn state(item: &Value) -> &'static str {
    let changed = match item["changed"].as_bool() {
        Some(changed) => changed,
        None => item["development"] != item["production"],
    };
    match (item["production"].is_null(), changed) {
        (true, _) => "new",
        (false, true) => "changed",
        (false, false) => "same",
    }
}

fn waiting(diff: &Value) -> Value {
    let mut selection = json!({"diff_token": diff["diff_token"]});
    for kind in KINDS {
        selection[kind] = diff[kind]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| state(item) != "same")
            .map(|item| item["identifier"].clone())
            .collect();
    }
    selection
}

fn size(selection: &Value) -> usize {
    let lists = KINDS.iter().filter_map(|kind| selection[*kind].as_array());
    lists.map(Vec::len).sum()
}

fn chosen(selection: &Value) -> String {
    let lists = KINDS.iter().filter(|kind| {
        let list = selection[**kind].as_array();
        list.is_some_and(|list| !list.is_empty())
    });
    lists
        .map(|kind| format!("{kind}: {}", text(&selection[*kind])))
        .collect::<Vec<_>>()
        .join("\n")
}

fn describe(diff: &Value) -> String {
    let lines: Vec<Vec<String>> = KINDS
        .iter()
        .flat_map(|kind| {
            let items = diff[*kind].as_array().into_iter().flatten();
            items.map(|item| {
                vec![
                    kind.trim_end_matches('s').to_owned(),
                    text(&item["identifier"]),
                    state(item).to_owned(),
                ]
            })
        })
        .collect();
    if lines.is_empty() {
        return "Nothing in development yet.".into();
    }
    format!(
        "{}\n\nPublish everything new or changed with `flare publication publish --all`.\nDiff token: {}",
        table(&["KIND", "ID", "STATE"], lines),
        text(&diff["diff_token"])
    )
}

fn progress(publication: &Value) -> String {
    let mut shown = format!(
        "{} is {}",
        text(&publication["id"]),
        text(&publication["status"])
    );
    if publication["error"].is_string() {
        shown.push_str(&format!(": {}", text(&publication["error"])));
    }
    let items: Vec<Vec<String>> = publication["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|item| {
            ["kind", "identifier", "status", "attempts", "error"]
                .map(|name| text(&item[name]))
                .to_vec()
        })
        .collect();
    if !items.is_empty() {
        let headers = ["KIND", "ID", "STATUS", "ATTEMPTS", "ERROR"];
        shown.push_str(&format!("\n\n{}", table(&headers, items)));
    }
    shown
}

async fn select(flare: &Flare, arguments: &Publish) -> Result<Value> {
    if let Some(path) = &arguments.file {
        return files::read_json(path);
    }
    if arguments.all {
        let selection = waiting(&get(flare, "/v1/publish/diff").await?);
        if let Some(token) = &arguments.diff_token {
            ensure!(
                selection["diff_token"] == json!(token),
                "something changed since that diff; run `flare publication diff` again"
            );
        }
        return Ok(selection);
    }
    let mut selection = json!({
        "workflows": arguments.workflow,
        "automations": arguments.automation,
        "layouts": arguments.layout,
        "translations": arguments.translation,
    });
    if size(&selection) == 0 {
        bail!("pass `--all`, or name what to publish, such as `--workflow welcome`");
    }
    if let Some(token) = &arguments.diff_token {
        selection["diff_token"] = json!(token);
    }
    Ok(selection)
}

pub async fn run(flare: &Flare, output: Output, command: Publication) -> Result<()> {
    match command {
        Publication::Diff => output.show(&get(flare, "/v1/publish/diff").await?, describe),
        Publication::Publish(arguments) => {
            let selection = select(flare, &arguments).await?;
            if size(&selection) == 0 && arguments.all {
                output.show(&selection, |_| "Production is up to date.".into());
                return Ok(());
            }
            if arguments.dry_run {
                output.show(&selection, |selection| {
                    format!(
                        "This would publish {}. Nothing was changed.\n{}",
                        count(size(selection) as u64, "item"),
                        chosen(selection)
                    )
                });
                return Ok(());
            }
            let accepted = post(flare, "/v1/publish", &selection).await?;
            output.show(&accepted, |accepted| {
                let id = text(&accepted["id"]);
                format!("Publishing {id}. Follow it with `flare publication status {id}`")
            });
        }
        Publication::Status { id } => {
            let path = format!("/v1/publications/{}", segment(&id)?);
            output.show(&get(flare, path).await?, progress);
        }
        Publication::Retry { id } => {
            let path = format!("/v1/publications/{}/retry", segment(&id)?);
            output.show(&post(flare, path, &json!({})).await?, progress);
        }
    }
    Ok(())
}

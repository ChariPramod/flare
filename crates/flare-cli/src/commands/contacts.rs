use super::{Export, Paging, list, save};
use crate::output::{Output, listing, text, time};
use anyhow::Result;
use clap::{Args, Subcommand};
use flare_sdk::{Flare, segment};
use serde::Serialize;
use serde_json::Value;

#[derive(Subcommand)]
pub enum Contacts {
    #[command(about = "Show what a contact received and did, newest first")]
    Activity {
        #[arg(value_name = "ID OR EMAIL")]
        contact: String,
        #[command(flatten)]
        paging: Paging,
    },
    #[command(about = "Download contacts as CSV or JSON lines")]
    Export {
        #[command(flatten)]
        filter: Filter,
        #[command(flatten)]
        export: Export,
    },
}

#[derive(Args, Serialize)]
pub struct Filter {
    #[arg(long, value_name = "NAMES", help = "Such as `email,first_name`")]
    #[serde(skip_serializing_if = "Option::is_none")]
    columns: Option<String>,
    #[arg(long, value_name = "WORDS")]
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<String>,
    #[arg(long, help = "`subscribed`, `unsubscribed` or `blocked`")]
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[arg(long = "segment", value_name = "ID")]
    #[serde(skip_serializing_if = "Option::is_none")]
    segment_id: Option<String>,
    #[arg(long = "topic", value_name = "ID")]
    #[serde(skip_serializing_if = "Option::is_none")]
    topic_id: Option<String>,
}

fn about(entry: &Value) -> String {
    let email = &entry["email"];
    let parts = [
        &email["subject"],
        &email["link"],
        &email["reason"],
        &entry["segment"]["name"],
        &entry["topic"]["name"],
        &entry["automation"]["name"],
    ];
    let shown: Vec<String> = parts
        .into_iter()
        .map(text)
        .filter(|part| !part.is_empty())
        .collect();
    shown.join("  ")
}

pub async fn run(flare: &Flare, output: Output, command: Contacts) -> Result<()> {
    match command {
        Contacts::Activity { contact, paging } => {
            let path = format!("/contacts/{}/activity", segment(&contact)?);
            let activity = list(flare, &path, paging).await?;
            output.show(&activity, |activity| {
                listing(
                    activity,
                    "Nothing happened yet.",
                    &["TIME", "EVENT", "ABOUT", "ID"],
                    |entry| {
                        vec![
                            time(&entry["created_at"]),
                            text(&entry["type"]),
                            about(entry),
                            text(&entry["id"]),
                        ]
                    },
                )
            });
        }
        Contacts::Export { filter, export } => {
            let response = flare.contacts().export(export.format(), &filter).await?;
            save(output, response, export).await?;
        }
    }
    Ok(())
}

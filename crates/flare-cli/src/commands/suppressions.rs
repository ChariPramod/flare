use super::{Export, Paging, save};
use crate::{
    files,
    output::{Output, listing, text, time},
};
use anyhow::Result;
use clap::Subcommand;
use flare_sdk::{Flare, List, Method};
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Subcommand)]
pub enum Suppressions {
    #[command(about = "List addresses that Flare does not send to")]
    List {
        #[arg(long, help = "`bounce`, `complaint` or `manual`")]
        origin: Option<String>,
        #[command(flatten)]
        paging: Paging,
    },
    #[command(about = "Add the addresses of a CSV file")]
    Import {
        #[arg(help = "A CSV file with an `email` column; `-` reads it from the input")]
        file: PathBuf,
    },
    #[command(about = "Download the list as CSV or JSON lines")]
    Export {
        #[arg(long, help = "`bounce`, `complaint` or `manual`")]
        origin: Option<String>,
        #[command(flatten)]
        export: Export,
    },
}

pub async fn run(flare: &Flare, output: Output, command: Suppressions) -> Result<()> {
    match command {
        Suppressions::List { origin, paging } => {
            let found: Value = flare
                .request(Method::GET, "/suppressions")
                .query(&List::from(paging))?
                .query(&json!({"origin": origin}))?
                .send()
                .await?;
            output.show(&found, |found| {
                listing(
                    found,
                    "No suppressed addresses.",
                    &["ID", "EMAIL", "ORIGIN", "CREATED", "REASON"],
                    |row| {
                        vec![
                            text(&row["id"]),
                            text(&row["email"]),
                            text(&row["origin"]),
                            time(&row["created_at"]),
                            text(&row["reason"]),
                        ]
                    },
                )
            });
        }
        Suppressions::Import { file } => {
            let csv = files::read(&file, files::LARGEST_INPUT)?;
            let result: Value = flare
                .request(Method::POST, "/suppressions/import")
                .body("text/csv", csv)
                .timeout(None)
                .retries(0)
                .send()
                .await?;
            output.show(&result, |result| {
                let mut lines = vec![format!(
                    "Added {}, already on the list {}, refused {}",
                    text(&result["added"]),
                    text(&result["already_suppressed"]),
                    text(&result["refused"])
                )];
                let errors = result["errors"].as_array().into_iter().flatten();
                lines.extend(errors.map(|error| {
                    format!("line {}: {}", text(&error["line"]), text(&error["message"]))
                }));
                lines.join("\n")
            });
        }
        Suppressions::Export { origin, export } => {
            let response = flare
                .suppressions()
                .export(export.format(), origin.as_deref())
                .await?;
            save(output, response, export).await?;
        }
    }
    Ok(())
}

use super::post;
use crate::output::{Output, listing, rows, text, time};
use anyhow::Result;
use clap::Subcommand;
use flare_sdk::{Flare, Method, segment};
use serde_json::{Value, json};

#[derive(Subcommand)]
pub enum DeadLetters {
    #[command(about = "List the work that failed for good")]
    List {
        #[arg(long, default_value_t = 1, value_parser = clap::value_parser!(u32).range(1..))]
        page: u32,
        #[arg(long, default_value_t = 20, value_parser = clap::value_parser!(u32).range(1..=100))]
        limit: u32,
    },
    #[command(about = "Try one of them again")]
    Redrive {
        #[arg(help = "As shown in the list, such as `webhook`")]
        kind: String,
        id: String,
    },
}

pub async fn run(flare: &Flare, output: Output, command: DeadLetters) -> Result<()> {
    match command {
        DeadLetters::List { page, limit } => {
            let letters: Value = flare
                .request(Method::GET, "/v1/dead-letters")
                .query(&json!({"page": page, "limit": limit}))?
                .send()
                .await?;
            output.show(&letters, |letters| {
                let shown = listing(
                    letters,
                    "Nothing failed for good.",
                    &["KIND", "ID", "ATTEMPTS", "CAN RETRY", "CREATED", "ERROR"],
                    |letter| {
                        vec![
                            text(&letter["kind"]),
                            text(&letter["id"]),
                            text(&letter["attempts"]),
                            if letter["redrivable"] == true {
                                "yes"
                            } else {
                                "no"
                            }
                            .to_owned(),
                            time(&letter["created_at"]),
                            text(&letter["error"]),
                        ]
                    },
                );
                if rows(letters).len() == limit as usize {
                    return format!("{shown}\n\nSee more with `--page {}`.", page + 1);
                }
                shown
            });
        }
        DeadLetters::Redrive { kind, id } => {
            let path = format!(
                "/v1/dead-letters/{}/{}/redrive",
                segment(&kind)?,
                segment(&id)?
            );
            let answer = post(flare, path, &json!({})).await?;
            output.show(&answer, |answer| {
                format!("{kind} {id} is {} again", text(&answer["status"]))
            });
        }
    }
    Ok(())
}

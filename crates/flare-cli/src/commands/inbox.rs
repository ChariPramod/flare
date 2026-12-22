use super::{Paging, list, post};
use crate::output::{Output, clean, line, listing, text, time};
use anyhow::Result;
use clap::{Args, Subcommand};
use flare_sdk::{Flare, WaitFor, segment};
use serde_json::{Value, json};
use std::{
    process::{Command, Stdio},
    time::Duration,
};

#[derive(Subcommand)]
pub enum TestInbox {
    #[command(about = "List captured emails")]
    List(Paging),
    #[command(about = "Open a captured email in the browser")]
    Open { id: String },
    #[command(about = "Wait for a matching email and show its codes and links")]
    Wait(Wait),
}

#[derive(Args)]
pub struct Wait {
    #[arg(long, value_name = "ADDRESS")]
    to: Option<String>,
    #[arg(long, value_name = "TEXT", help = "Part of the subject")]
    subject: Option<String>,
    #[arg(long, value_name = "TIME", help = "Ignore emails older than this")]
    since: Option<String>,
    #[arg(long, value_name = "SECONDS", default_value_t = 30)]
    timeout: u64,
}

fn describe(email: &Value) -> String {
    let mut lines = vec![
        format!("{}  {}", text(&email["id"]), time(&email["created_at"])),
        format!("{} -> {}", text(&email["from"]), text(&email["to"])),
        text(&email["subject"]),
    ];
    for code in email["codes"].as_array().into_iter().flatten() {
        lines.push(format!("code  {}", text(code)));
    }
    for link in email["links"].as_array().into_iter().flatten() {
        lines.push(format!(
            "link  {}  {}",
            text(&link["url"]),
            text(&link["text"])
        ));
    }
    lines.join("\n")
}

fn open(url: &str) -> bool {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(url)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

pub async fn run(flare: &Flare, output: Output, command: TestInbox) -> Result<()> {
    match command {
        TestInbox::List(paging) => {
            let emails = list(flare, "/test-inbox", paging).await?;
            output.show(&emails, |emails| {
                listing(
                    emails,
                    "No captured emails.",
                    &["ID", "TO", "SUBJECT", "CREATED"],
                    |email| {
                        vec![
                            text(&email["id"]),
                            text(&email["to"]),
                            text(&email["subject"]),
                            time(&email["created_at"]),
                        ]
                    },
                )
            });
        }
        TestInbox::Open { id } => {
            let options = json!({"expires_in": "1 hour"});
            let shared = post(flare, format!("/emails/{}/share", segment(&id)?), &options).await?;
            output.show(&shared, |shared| clean(&text(&shared["url"])));
            let url = shared["url"].as_str().unwrap_or_default();
            let web = url.starts_with("http://") || url.starts_with("https://");
            if !output.json && web && !open(url) {
                line("Open the address above in your browser.");
            }
        }
        TestInbox::Wait(wanted) => {
            let mut filter = WaitFor::any().timeout(Duration::from_secs(wanted.timeout));
            if let Some(to) = wanted.to {
                filter = filter.to(to);
            }
            if let Some(subject) = wanted.subject {
                filter = filter.subject(subject);
            }
            if let Some(since) = wanted.since {
                filter = filter.since(since);
            }
            let email = flare.test_inbox().wait(filter).await?;
            output.show(&json!(email), describe);
        }
    }
    Ok(())
}

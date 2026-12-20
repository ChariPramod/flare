use super::{Paging, get, list, post};
use crate::output::{Output, fields, listing, rows, table, text, time};
use anyhow::{Context, Result, ensure};
use clap::{Args, Subcommand};
use flare_sdk::{Attachment, Email, Flare, List};
use serde_json::json;
use std::{fs, path::PathBuf};

#[derive(Args)]
pub struct Send {
    #[arg(long, help = "Sender, such as `Acme <hello@example.com>`")]
    from: String,
    #[arg(long, required = true, num_args = 1.., help = "Recipients")]
    to: Vec<String>,
    #[arg(long, num_args = 1..)]
    cc: Vec<String>,
    #[arg(long, num_args = 1..)]
    bcc: Vec<String>,
    #[arg(long)]
    reply_to: Vec<String>,
    #[arg(long)]
    subject: String,
    #[arg(long, conflicts_with = "html_file")]
    html: Option<String>,
    #[arg(long, value_name = "FILE")]
    html_file: Option<PathBuf>,
    #[arg(long, required_unless_present_any = ["html", "html_file"])]
    text: Option<String>,
    #[arg(long, value_name = "FILE", num_args = 1..)]
    attach: Vec<PathBuf>,
    #[arg(long, value_name = "NAME=VALUE", value_parser = pair)]
    tag: Vec<(String, String)>,
    #[arg(long, value_name = "WHEN", help = "Send later, such as `in 1 hour`")]
    schedule: Option<String>,
    #[arg(long, value_name = "KEY")]
    idempotency_key: Option<String>,
}

#[derive(Subcommand)]
pub enum Emails {
    #[command(about = "List emails, newest first")]
    List(Paging),
    #[command(about = "Show one email")]
    Get { id: String },
    #[command(about = "Show everything that happened to an email")]
    Timeline { id: String },
}

#[derive(Args)]
pub struct Check {
    file: PathBuf,
    #[arg(long)]
    subject: Option<String>,
    #[arg(long, help = "Sender; one of your verified domains when left out")]
    from: Option<String>,
    #[arg(long, default_value = "someone@example.org", help = "Recipient")]
    to: String,
}

fn pair(value: &str) -> Result<(String, String)> {
    let (name, value) = value.split_once('=').context("use NAME=VALUE")?;
    Ok((name.to_owned(), value.to_owned()))
}

fn read_text(path: &PathBuf) -> Result<String> {
    fs::read_to_string(path).with_context(|| format!("could not read {}", path.display()))
}

fn compose(arguments: Send) -> Result<Email> {
    let mut to = arguments.to.into_iter();
    let first = to.next().context("a recipient is required")?;
    let mut email = Email::new(arguments.from, first).subject(arguments.subject);
    email = to.fold(email, Email::to);
    email = arguments.cc.into_iter().fold(email, Email::cc);
    email = arguments.bcc.into_iter().fold(email, Email::bcc);
    email = arguments.reply_to.into_iter().fold(email, Email::reply_to);
    let html = match arguments.html_file {
        Some(path) => Some(read_text(&path)?),
        None => arguments.html,
    };
    if let Some(html) = html {
        email = email.html(html);
    }
    if let Some(text) = arguments.text {
        email = email.text(text);
    }
    for path in arguments.attach {
        let content =
            fs::read(&path).with_context(|| format!("could not read {}", path.display()))?;
        let name = path
            .file_name()
            .with_context(|| format!("{} is not a file", path.display()))?;
        email = email.attachment(Attachment::new(name.to_string_lossy(), content));
    }
    for (name, value) in arguments.tag {
        email = email.tag(name, value);
    }
    if let Some(when) = arguments.schedule {
        email = email.scheduled_at(when);
    }
    if let Some(key) = arguments.idempotency_key {
        email = email.idempotency_key(key);
    }
    Ok(email)
}

pub async fn send(flare: &Flare, output: Output, arguments: Send) -> Result<()> {
    let sent = flare.emails().send(compose(arguments)?).await?;
    output.show(&json!(sent), |sent| {
        let mut lines = vec![format!("Accepted {}", text(&sent["id"]))];
        lines.extend(sent["warnings"].as_array().into_iter().flatten().map(text));
        lines.push(format!(
            "See it with `flare emails timeline {}`",
            text(&sent["id"])
        ));
        lines.join("\n")
    });
    Ok(())
}

pub async fn run(flare: &Flare, output: Output, command: Emails) -> Result<()> {
    match command {
        Emails::List(paging) => {
            let emails = list(flare, "/emails", paging).await?;
            output.show(&emails, |emails| {
                listing(
                    emails,
                    "No emails yet.",
                    &["ID", "TO", "SUBJECT", "STATUS", "CREATED"],
                    |email| {
                        vec![
                            text(&email["id"]),
                            text(&email["to"]),
                            text(&email["subject"]),
                            text(&email["last_event"]),
                            time(&email["created_at"]),
                        ]
                    },
                )
            });
        }
        Emails::Get { id } => {
            let email = get(flare, format!("/emails/{id}")).await?;
            output.show(&email, |email| {
                let field = |name: &str| text(&email[name]);
                let body = email["text"].as_str().or(email["html"].as_str());
                let mut shown = fields(&[
                    ("id", field("id")),
                    ("from", field("from")),
                    ("to", field("to")),
                    ("cc", field("cc")),
                    ("bcc", field("bcc")),
                    ("reply to", field("reply_to")),
                    ("subject", field("subject")),
                    ("status", field("last_event")),
                    ("scheduled", time(&email["scheduled_at"])),
                    ("created", time(&email["created_at"])),
                ]);
                if let Some(body) = body {
                    let body: Vec<String> = body.lines().map(crate::output::clean).collect();
                    shown.push_str(&format!("\n\n{}", body.join("\n")));
                }
                shown
            });
        }
        Emails::Timeline { id } => {
            let timeline = get(flare, format!("/emails/{id}/timeline")).await?;
            output.show(&timeline, |timeline| {
                let entries = rows(timeline)
                    .iter()
                    .map(|entry| {
                        vec![
                            time(&entry["at"]),
                            text(&entry["type"]),
                            text(&entry["recipient"]),
                            text(&entry["summary"]),
                        ]
                    })
                    .collect();
                table(&["TIME", "EVENT", "RECIPIENT", "WHAT HAPPENED"], entries)
            });
        }
    }
    Ok(())
}

async fn any_sender(flare: &Flare) -> Result<String> {
    let domains = flare.domains().list(List::new()).await?;
    let verified = domains
        .data
        .iter()
        .find(|domain| domain.status == "verified")
        .context("no domain is verified yet; pass --from with the address you will send from")?;
    Ok(format!("check@{}", verified.name))
}

pub async fn check(flare: &Flare, output: Output, arguments: Check) -> Result<()> {
    let html = read_text(&arguments.file)?;
    let from = match arguments.from {
        Some(from) => from,
        None => any_sender(flare).await?,
    };
    let subject = arguments
        .subject
        .unwrap_or_else(|| format!("Check of {}", arguments.file.display()));
    let email = json!({"from": from, "to": arguments.to, "subject": subject, "html": html});
    let report = post(flare, "/emails/check", &email).await?;
    let findings = report["findings"].as_array().map_or(&[][..], Vec::as_slice);
    output.show(&report, |report| {
        let score = format!("Score {} of 100", text(&report["score"]));
        if findings.is_empty() {
            return format!("{score}. Nothing to fix.");
        }
        let lines: Vec<String> = findings
            .iter()
            .map(|finding| {
                format!(
                    "{:6}  {}\n        {}\n        Fix: {}",
                    text(&finding["severity"]),
                    text(&finding["title"]),
                    text(&finding["detail"]),
                    text(&finding["fix"])
                )
            })
            .collect();
        format!("{score}\n\n{}", lines.join("\n\n"))
    });
    ensure!(
        findings.iter().all(|finding| finding["severity"] != "high"),
        "fix the problems marked high before you send this email"
    );
    Ok(())
}

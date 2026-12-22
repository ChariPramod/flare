use super::{Export, Paging, get, list, pair, post, save};
use crate::{
    files,
    output::{Output, count, fields, listing, rows, table, text, time},
};
use anyhow::{Context, Result, bail, ensure};
use clap::{Args, Subcommand};
use flare_sdk::{Attachment, Email, EmailFilter, Flare, List, segment};
use serde::Serialize;
use serde_json::{Value, json};
use std::path::PathBuf;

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
    #[command(about = "Cancel scheduled emails, by id or by filter")]
    Cancel(Bulk),
    #[command(about = "Send emails again, by id or by filter")]
    Resend(Bulk),
    #[command(about = "Download emails as CSV or JSON lines")]
    Export {
        #[command(flatten)]
        filter: Filter,
        #[command(flatten)]
        export: Export,
    },
}

#[derive(Args, Serialize)]
pub struct Filter {
    #[arg(long, help = "Such as `scheduled`, `delivered` or `bounced`")]
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[arg(long, value_name = "ADDRESS")]
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<String>,
    #[arg(long, value_name = "ADDRESS")]
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[arg(long, value_name = "TEXT", help = "Part of the subject")]
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[arg(long, value_name = "NAME:VALUE")]
    #[serde(skip_serializing_if = "Option::is_none")]
    tag: Option<String>,
    #[arg(long, value_name = "ID")]
    #[serde(skip_serializing_if = "Option::is_none")]
    domain_id: Option<String>,
    #[arg(long, value_name = "TIME")]
    #[serde(skip_serializing_if = "Option::is_none")]
    created_after: Option<String>,
    #[arg(long, value_name = "TIME")]
    #[serde(skip_serializing_if = "Option::is_none")]
    created_before: Option<String>,
    #[arg(long = "search", value_name = "WORDS")]
    #[serde(skip_serializing_if = "Option::is_none")]
    q: Option<String>,
}

impl From<Filter> for EmailFilter {
    fn from(filter: Filter) -> Self {
        Self {
            status: filter.status,
            to: filter.to,
            from: filter.from,
            subject: filter.subject,
            tag: filter.tag,
            domain_id: filter.domain_id,
            created_after: filter.created_after,
            created_before: filter.created_before,
            q: filter.q,
        }
    }
}

#[derive(Args)]
pub struct Bulk {
    #[arg(value_name = "ID")]
    ids: Vec<String>,
    #[command(flatten)]
    filter: Filter,
    #[arg(long, help = "Only count what would change")]
    dry_run: bool,
    #[arg(long, help = "At most this many emails")]
    limit: Option<u32>,
    #[arg(long, value_name = "ID", help = "Continue after this email")]
    after: Option<String>,
}

impl Bulk {
    fn body(&self) -> Result<Value> {
        let filter = json!(self.filter);
        let mut body = match (self.ids.is_empty(), filter == json!({})) {
            (false, true) => json!({"ids": self.ids}),
            (true, false) => json!({"filter": filter}),
            (true, true) => bail!("pass the ids of the emails, or a filter such as `--status`"),
            (false, false) => bail!("pass ids or a filter, not both"),
        };
        if let Some(limit) = self.limit {
            body["limit"] = json!(limit);
        }
        if let Some(after) = &self.after {
            body["after"] = json!(after);
        }
        if self.dry_run {
            body["dry_run"] = json!(true);
        }
        Ok(body)
    }
}

async fn bulk(flare: &Flare, output: Output, action: &str, arguments: Bulk) -> Result<()> {
    let answer = post(flare, format!("/emails/{action}"), &arguments.body()?).await?;
    let done = if action == "cancel" {
        "canceled"
    } else {
        "sent again"
    };
    output.show(&answer, |answer| {
        if let Some(matched) = answer["matched"].as_u64() {
            return format!(
                "{} would be {done}. Nothing was changed.",
                count(matched, "email")
            );
        }
        let (refused, accepted): (Vec<&Value>, Vec<&Value>) = rows(answer)
            .iter()
            .partition(|row| row["error"].is_object());
        let mut lines = vec![format!("{} {done}.", count(accepted.len() as u64, "email"))];
        lines.extend(refused.iter().map(|row| {
            let problem = text(&row["error"]["message"]);
            format!("{}: {problem}", text(&row["id"]))
        }));
        if answer["has_more"] == true
            && let Some(last) = rows(answer).last()
        {
            lines.push(format!(
                "More emails match. Continue with `--after {}`.",
                text(&last["id"])
            ));
        }
        lines.join("\n")
    });
    let failed = rows(&answer).iter().filter(|row| row["error"].is_object());
    ensure!(failed.count() == 0, "some emails could not be {done}");
    Ok(())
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

fn compose(arguments: Send) -> Result<Email> {
    let mut to = arguments.to.into_iter();
    let first = to.next().context("a recipient is required")?;
    let mut email = Email::new(arguments.from, first).subject(arguments.subject);
    email = to.fold(email, Email::to);
    email = arguments.cc.into_iter().fold(email, Email::cc);
    email = arguments.bcc.into_iter().fold(email, Email::bcc);
    email = arguments.reply_to.into_iter().fold(email, Email::reply_to);
    let html = match arguments.html_file {
        Some(path) => Some(files::read_text(&path)?),
        None => arguments.html,
    };
    if let Some(html) = html {
        email = email.html(html);
    }
    if let Some(text) = arguments.text {
        email = email.text(text);
    }
    for path in arguments.attach {
        let content = files::read(&path, files::LARGEST_INPUT)?;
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
            let email = get(flare, format!("/emails/{}", segment(&id)?)).await?;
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
            let timeline = get(flare, format!("/emails/{}/timeline", segment(&id)?)).await?;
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
        Emails::Cancel(arguments) => bulk(flare, output, "cancel", arguments).await?,
        Emails::Resend(arguments) => bulk(flare, output, "resend", arguments).await?,
        Emails::Export { filter, export } => {
            let response = flare
                .emails()
                .export(export.format(), &filter.into())
                .await?;
            save(output, response, export).await?;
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
    let html = files::read_text(&arguments.file)?;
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

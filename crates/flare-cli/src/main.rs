mod commands;
mod config;
mod output;
mod sse;

use anyhow::Result;
use clap::{Parser, Subcommand};
use commands::{domains, emails, inbox, listen, login, logs, metrics, webhooks};
use output::Output;
use serde_json::json;
use std::process::ExitCode;

#[derive(Parser)]
#[command(
    name = "flare",
    version,
    about = "Send, test and debug email from your terminal",
    after_help = "Set FLARE_API_KEY to use a key without signing in."
)]
struct Cli {
    #[arg(long, global = true, help = "Print JSON")]
    json: bool,
    #[arg(
        long,
        global = true,
        env = "FLARE_API_URL",
        value_name = "URL",
        help = "Address of the Flare API"
    )]
    api_url: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Save an API key for later commands")]
    Login,
    #[command(about = "Send an email")]
    Send(Box<emails::Send>),
    #[command(subcommand, about = "Look at sent emails")]
    Emails(emails::Emails),
    #[command(subcommand, about = "Manage sending domains")]
    Domains(domains::Domains),
    #[command(about = "Follow live events, and forward them to a local URL")]
    Listen(listen::Listen),
    #[command(subcommand, about = "Follow API requests")]
    Logs(logs::Logs),
    #[command(about = "Summarize sent, delivered, bounced and opened emails")]
    Metrics(metrics::Metrics),
    #[command(subcommand, about = "Read the emails captured in this environment")]
    TestInbox(inbox::TestInbox),
    #[command(subcommand, about = "Test webhooks")]
    Webhooks(webhooks::Webhooks),
    #[command(about = "Check an HTML email before sending it")]
    Check(emails::Check),
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let output = Output { json: cli.json };
    match run(cli, output).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            report(&error, output);
            ExitCode::FAILURE
        }
    }
}

fn report(error: &anyhow::Error, output: Output) {
    let response = error
        .downcast_ref::<flare_sdk::Error>()
        .and_then(flare_sdk::Error::response);
    if output.json {
        let described = match response {
            Some(response) => json!({
                "statusCode": response.status,
                "name": response.name,
                "message": response.message,
                "hint": response.hint,
                "request_id": response.request_id,
            }),
            None => json!({"message": format!("{error:#}")}),
        };
        eprintln!("{described}");
        return;
    }
    let Some(response) = response else {
        eprintln!("error: {error:#}");
        return;
    };
    eprintln!("error: {}", output::clean(&response.message));
    if let Some(hint) = &response.hint {
        eprintln!("hint: {}", output::clean(hint));
    }
    if let Some(id) = &response.request_id {
        eprintln!("request: {id}");
    }
}

async fn run(cli: Cli, output: Output) -> Result<()> {
    let url = cli.api_url;
    if let Command::Login = cli.command {
        return login::run(url, output).await;
    }
    let flare = config::connect(url)?;
    match cli.command {
        Command::Login => Ok(()),
        Command::Send(arguments) => emails::send(&flare, output, *arguments).await,
        Command::Emails(command) => emails::run(&flare, output, command).await,
        Command::Domains(command) => domains::run(&flare, output, command).await,
        Command::Listen(arguments) => listen::run(&flare, output, arguments).await,
        Command::Logs(command) => logs::run(&flare, output, command).await,
        Command::Metrics(arguments) => metrics::run(&flare, output, arguments).await,
        Command::TestInbox(command) => inbox::run(&flare, output, command).await,
        Command::Webhooks(command) => webhooks::run(&flare, output, command).await,
        Command::Check(arguments) => emails::check(&flare, output, arguments).await,
    }
}

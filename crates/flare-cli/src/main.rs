mod catalogue;
mod commands;
mod config;
mod files;
mod mcp;
mod output;
mod redact;
mod sse;

use anyhow::Result;
use clap::{CommandFactory, Parser, Subcommand};
use clap_complete::Shell;
use commands::{
    contacts, dead_letters, doctor, domains, emails, inbox, listen, login, logs, metrics,
    operations, policy, publication, request, suppressions, templates, webhooks, workflows,
};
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
    #[command(
        subcommand,
        about = "Look at sent emails, cancel them, send them again or download them"
    )]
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
    #[command(subcommand, about = "Look at contacts and download them")]
    Contacts(contacts::Contacts),
    #[command(subcommand, about = "Manage the addresses Flare does not send to")]
    Suppressions(suppressions::Suppressions),
    #[command(subcommand, about = "Edit templates as files")]
    Templates(templates::Templates),
    #[command(subcommand, about = "Start workflows and follow their runs")]
    Workflows(workflows::Workflows),
    #[command(subcommand, about = "Copy your work from development to production")]
    Publication(publication::Publication),
    #[command(subcommand, about = "Look at work that failed for good")]
    DeadLetters(dead_letters::DeadLetters),
    #[command(about = "Show how much you may send")]
    SendingPolicy,
    #[command(about = "Check your key, domains, mode and webhooks, and say what to fix")]
    Doctor,
    #[command(about = "Search what the API can do")]
    Operations(operations::Operations),
    #[command(about = "Call any path of the API")]
    Request(request::Request),
    #[command(about = "Let an AI assistant use Flare through the Model Context Protocol")]
    Mcp {
        #[arg(long, help = "Also offer tools that send and change things")]
        allow_changes: bool,
    },
    #[command(about = "Print a completion script for your shell")]
    Completions { shell: Shell },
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
                "message": redact::text(&response.message),
                "hint": response.hint.as_deref().map(redact::text),
                "request_id": response.request_id,
            }),
            None => json!({"message": redact::text(&format!("{error:#}"))}),
        };
        eprintln!("{described}");
        return;
    }
    let Some(response) = response else {
        eprintln!("error: {}", redact::text(&format!("{error:#}")));
        return;
    };
    eprintln!("error: {}", output::clean(&redact::text(&response.message)));
    if let Some(hint) = &response.hint {
        eprintln!("hint: {}", output::clean(&redact::text(hint)));
    }
    if let Some(id) = &response.request_id {
        eprintln!("request: {id}");
    }
}

async fn run(cli: Cli, output: Output) -> Result<()> {
    let url = cli.api_url;
    match cli.command {
        Command::Login => return login::run(url, output).await,
        Command::Doctor => return doctor::run(url, output).await,
        Command::Operations(arguments) => {
            operations::run(output, arguments);
            return Ok(());
        }
        Command::Completions { shell } => {
            let mut command = Cli::command();
            let mut script = Vec::new();
            clap_complete::generate(shell, &mut command, "flare", &mut script);
            output::line(&String::from_utf8_lossy(&script));
            return Ok(());
        }
        _ => {}
    }
    let flare = config::connect(url)?;
    match cli.command {
        Command::Login | Command::Doctor | Command::Operations(_) | Command::Completions { .. } => {
            Ok(())
        }
        Command::Send(arguments) => emails::send(&flare, output, *arguments).await,
        Command::Emails(command) => emails::run(&flare, output, command).await,
        Command::Domains(command) => domains::run(&flare, output, command).await,
        Command::Listen(arguments) => listen::run(&flare, output, arguments).await,
        Command::Logs(command) => logs::run(&flare, output, command).await,
        Command::Metrics(arguments) => metrics::run(&flare, output, arguments).await,
        Command::TestInbox(command) => inbox::run(&flare, output, command).await,
        Command::Webhooks(command) => webhooks::run(&flare, output, command).await,
        Command::Check(arguments) => emails::check(&flare, output, arguments).await,
        Command::Contacts(command) => contacts::run(&flare, output, command).await,
        Command::Suppressions(command) => suppressions::run(&flare, output, command).await,
        Command::Templates(command) => templates::run(&flare, output, command).await,
        Command::Workflows(command) => workflows::run(&flare, output, command).await,
        Command::Publication(command) => publication::run(&flare, output, command).await,
        Command::DeadLetters(command) => dead_letters::run(&flare, output, command).await,
        Command::SendingPolicy => policy::run(&flare, output).await,
        Command::Request(arguments) => request::run(&flare, output, arguments).await,
        Command::Mcp { allow_changes } => mcp::run(flare, allow_changes).await,
    }
}

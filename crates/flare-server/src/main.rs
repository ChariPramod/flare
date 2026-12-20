use anyhow::Result;
use clap::{Parser, Subcommand};
use flare_core::{App, config::Config, db};
use flare_server::{Options, Server, dev, startup};
use std::{net::Ipv4Addr, process::ExitCode};

#[derive(Parser)]
#[command(
    name = "flare-server",
    version,
    about = "The Flare email platform server"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Run the API, the background jobs and the SMTP listeners")]
    Serve {
        #[arg(long, help = "Run the API alone")]
        no_worker: bool,
    },
    #[command(about = "Run the background jobs and the SMTP listeners")]
    Worker,
    #[command(about = "Apply the database migrations")]
    Migrate,
    #[command(about = "Run everything locally with generated secrets and captured mail")]
    Dev,
}

#[tokio::main]
async fn main() -> ExitCode {
    match run(Cli::parse().command).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("error: {error:#}");
            ExitCode::FAILURE
        }
    }
}

async fn run(command: Command) -> Result<()> {
    startup::install_crypto();
    match command {
        Command::Serve { no_worker } => serve(true, !no_worker).await,
        Command::Worker => serve(false, true).await,
        Command::Migrate => migrate().await,
        Command::Dev => dev::run().await,
    }
}

async fn serve(api: bool, worker: bool) -> Result<()> {
    let config = Config::from_env()?;
    startup::init_logs(config.production);
    let stop = startup::stop_on_signals()?;
    let app = App::connect(config).await?;
    let pending = db::pending_migrations(&app.db).await?;
    if !pending.is_empty() {
        tracing::warn!(?pending, "run `flare-server migrate` to apply migrations");
    }
    let options = Options {
        host: Ipv4Addr::UNSPECIFIED,
        api,
        worker,
    };
    Server::bind(app, options).await?.run(stop).await
}

async fn migrate() -> Result<()> {
    let pool = db::connect(&startup::database_url()?, 1).await?;
    let applied = db::migrate(&pool).await?;
    if applied.is_empty() {
        println!("The database is up to date.");
    }
    for name in applied {
        println!("Applied {name}");
    }
    Ok(())
}

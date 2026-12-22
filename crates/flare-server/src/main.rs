use anyhow::Result;
use clap::{Args, Parser, Subcommand};
use flare_core::{App, config::Config, db};
use flare_delivery::{
    approval::{self, Approval},
    request::TrafficClass,
};
use flare_server::{Options, Server, dev, health, seed, setup, startup};
use std::{
    net::{IpAddr, Ipv4Addr},
    process::ExitCode,
};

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
    #[command(about = "Let an organization send real mail through the configured transports")]
    Approve(Approve),
    #[command(about = "Fail unless the server on this machine is ready")]
    Healthcheck {
        #[arg(long, env = "PORT", default_value_t = 4000)]
        port: u16,
    },
    #[command(about = "Run everything locally with generated secrets and captured mail")]
    Dev,
    #[command(about = "Write the settings of a new installation, with new secrets")]
    Setup(setup::Setup),
    #[command(about = "Create the first organization, its owner, a key and demo data")]
    Seed,
}

#[derive(Args)]
struct Approve {
    #[arg(long, value_name = "SLUG", help = "The organization to approve")]
    org: String,
    #[arg(
        long,
        default_value = "transactional",
        value_parser = traffic_class,
        help = "`transactional` or `marketing`"
    )]
    traffic: TrafficClass,
    #[arg(
        long = "transport",
        value_name = "ID",
        help = "A transport of MAIL_TRANSPORTS, in order of preference [default: all of them]"
    )]
    transports: Vec<String>,
    #[arg(
        long = "ip",
        value_name = "ADDRESS",
        help = "A public address the transports send from [default: the source addresses of `direct` transports]"
    )]
    ips: Vec<IpAddr>,
    #[arg(
        long,
        help = "How you checked reverse DNS, port 25 and the reputation of the addresses"
    )]
    evidence: String,
    #[arg(long, value_name = "RECIPIENTS")]
    daily_limit: Option<i32>,
    #[arg(long, value_name = "RECIPIENTS")]
    per_minute_limit: Option<i32>,
}

fn traffic_class(value: &str) -> Result<TrafficClass, String> {
    TrafficClass::parse(value).ok_or_else(|| "use `transactional` or `marketing`".into())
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
        Command::Approve(arguments) => approve(arguments).await,
        Command::Healthcheck { port } => health::probe(port).await,
        Command::Dev => dev::run().await,
        Command::Setup(arguments) => setup::run(&arguments),
        Command::Seed => seed::run().await,
    }
}

async fn serve(api: bool, worker: bool) -> Result<()> {
    let config = Config::from_env()?;
    startup::init_logs(config.production);
    let retired = startup::retired_settings(&config);
    if !retired.is_empty() {
        tracing::warn!(settings = %retired.join(", "), "these settings no longer exist and are ignored");
    }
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

async fn approve(arguments: Approve) -> Result<()> {
    let app = App::connect(Config::from_env()?).await?;
    let organization = arguments.org.clone();
    let approval = Approval {
        organization: arguments.org,
        traffic_class: arguments.traffic,
        transports: arguments.transports,
        ips: arguments.ips,
        evidence: arguments.evidence,
        daily_limit: arguments.daily_limit,
        per_minute_limit: arguments.per_minute_limit,
    };
    let approved = approval::approve(&app, &approval).await?;
    println!(
        "{organization} can send {} mail through {} from {}.",
        arguments.traffic.as_str(),
        approved.transports.join(", "),
        approved.ips.join(", ")
    );
    println!(
        "Limits: {} recipients a day, {} a minute.",
        approved.daily_limit, approved.per_minute_limit
    );
    println!("Verify a domain, then set the environment's delivery mode to `live`.");
    Ok(())
}

use crate::output::{Output, rows, text, time};
use anyhow::Result;
use clap::Subcommand;
use flare_sdk::{Flare, List, Method};
use serde_json::Value;
use std::time::Duration;

const PAUSE: Duration = Duration::from_secs(1);

#[derive(Subcommand)]
pub enum Logs {
    #[command(about = "Print API requests as they happen")]
    Tail {
        #[arg(long, default_value_t = 10, value_parser = clap::value_parser!(u32).range(1..=100), help = "How many past requests to start with")]
        lines: u32,
    },
}

pub async fn run(flare: &Flare, output: Output, command: Logs) -> Result<()> {
    let Logs::Tail { lines } = command;
    let mut page = List::new().limit(lines);
    let mut newest: Option<String> = None;
    loop {
        let logs: Value = flare
            .request(Method::GET, "/logs")
            .query(&page)?
            .send()
            .await?;
        for log in rows(&logs).iter().rev() {
            output.event(log, describe);
        }
        if let Some(log) = rows(&logs).first() {
            newest = Some(text(&log["id"]));
        }
        page = match &newest {
            Some(id) => List::new().limit(100).before(id),
            None => List::new().limit(100),
        };
        tokio::time::sleep(PAUSE).await;
    }
}

fn describe(log: &Value) -> String {
    format!(
        "{}  {}  {:6}  {}  {}",
        time(&log["created_at"]),
        text(&log["response_status"]),
        text(&log["method"]),
        text(&log["endpoint"]),
        text(&log["id"])
    )
}

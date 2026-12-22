use super::{Paging, list, post};
use crate::output::{Output, listing, text};
use anyhow::{Result, ensure};
use clap::Subcommand;
use flare_sdk::{Flare, segment};
use serde_json::json;

#[derive(Subcommand)]
pub enum Webhooks {
    #[command(about = "List webhooks")]
    List(Paging),
    #[command(about = "Send a sample event to a webhook")]
    Trigger {
        id: String,
        #[arg(long, default_value = "email.delivered")]
        event: String,
    },
}

pub async fn run(flare: &Flare, output: Output, command: Webhooks) -> Result<()> {
    let (id, event) = match command {
        Webhooks::List(paging) => {
            let webhooks = list(flare, "/webhooks", paging).await?;
            output.show(&webhooks, |webhooks| {
                listing(
                    webhooks,
                    "No webhooks yet.",
                    &["ID", "ENDPOINT", "EVENTS", "STATUS"],
                    |webhook| {
                        ["id", "endpoint", "events", "status"]
                            .map(|name| text(&webhook[name]))
                            .to_vec()
                    },
                )
            });
            return Ok(());
        }
        Webhooks::Trigger { id, event } => (id, event),
    };
    let test = post(
        flare,
        format!("/webhooks/{}/test", segment(&id)?),
        &json!({"type": event}),
    )
    .await?;
    output.show(&test, |test| {
        let status = text(&test["http_status_code"]);
        let latency = text(&test["latency_ms"]);
        match test["delivered"].as_bool() {
            Some(true) => format!("{event} delivered: {status} in {latency} ms"),
            _ => format!("{event} not delivered: {status} {}", text(&test["error"])),
        }
    });
    ensure!(
        test["delivered"] != false,
        "the webhook did not accept the event"
    );
    Ok(())
}

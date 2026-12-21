use crate::{
    config::{self, Saved},
    output::{Output, line, text},
    sse::{Message, Parser},
};
use anyhow::{Context, Result, ensure};
use clap::Args;
use flare_sdk::{Error, Flare, Method, Verifier, header::CONTENT_TYPE};
use serde_json::{Value, json};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::time::{sleep, timeout};

const SILENCE: Duration = Duration::from_secs(60);
const FORWARD_TIMEOUT: Duration = Duration::from_secs(30);
const FIRST_PAUSE: Duration = Duration::from_secs(1);
const LONGEST_PAUSE: Duration = Duration::from_secs(15);

#[derive(Args)]
pub struct Listen {
    #[arg(
        long,
        value_name = "URL",
        help = "Local address that receives the events"
    )]
    forward_to: Option<String>,
    #[arg(
        long,
        value_delimiter = ',',
        help = "Only these event types, such as `email.*`"
    )]
    events: Vec<String>,
    #[arg(
        long,
        env = "FLARE_WEBHOOK_SECRET",
        hide_env_values = true,
        help = "Sign with this secret instead of the saved one"
    )]
    secret: Option<String>,
}

struct Forwarder {
    url: String,
    http: reqwest::Client,
    verifier: Verifier,
}

impl Forwarder {
    async fn send(&self, id: &str, body: &str) -> Result<u16> {
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let response = self
            .http
            .post(&self.url)
            .header(CONTENT_TYPE, "application/json")
            .header("svix-id", id)
            .header("svix-timestamp", timestamp)
            .header(
                "svix-signature",
                self.verifier.sign(id, timestamp, body.as_bytes()),
            )
            .body(body.to_owned())
            .send()
            .await?;
        Ok(response.status().as_u16())
    }
}

fn saved_secret() -> Result<String> {
    let path = config::path()?;
    let mut saved = Saved::load(&path)?;
    if let Some(secret) = saved.webhook_secret {
        return Ok(secret);
    }
    let secret = Verifier::new_secret();
    saved.webhook_secret = Some(secret.clone());
    saved.save(&path)?;
    Ok(secret)
}

pub async fn run(flare: &Flare, output: Output, arguments: Listen) -> Result<()> {
    let forwarder = match arguments.forward_to {
        Some(url) => {
            ensure!(
                url.starts_with("http://") || url.starts_with("https://"),
                "--forward-to needs an http:// or https:// address"
            );
            let secret = match arguments.secret {
                Some(secret) => secret,
                None => saved_secret()?,
            };
            if !output.json {
                line(&format!("Forwarding events to {url}"));
                line(&format!("Signing secret: {secret}\n"));
            }
            Some(Forwarder {
                url,
                http: reqwest::Client::builder()
                    .timeout(FORWARD_TIMEOUT)
                    .no_proxy()
                    .build()?,
                verifier: Verifier::new(&secret)?,
            })
        }
        None => None,
    };
    let mut last_id = None;
    let mut pause = FIRST_PAUSE;
    loop {
        let before = last_id.clone();
        let problem = follow(
            flare,
            output,
            forwarder.as_ref(),
            &arguments.events,
            &mut last_id,
        )
        .await;
        if let Err(error) = &problem
            && let Some(Error::Api(response)) = error.downcast_ref()
            && response.status < 500
        {
            return problem;
        }
        if last_id != before {
            pause = FIRST_PAUSE;
        }
        let reason = match problem {
            Ok(()) => "the connection closed".to_owned(),
            Err(error) => format!("{error:#}"),
        };
        eprintln!("Reconnecting in {}s: {reason}", pause.as_secs());
        sleep(pause).await;
        pause = (pause * 2).min(LONGEST_PAUSE);
    }
}

async fn follow(
    flare: &Flare,
    output: Output,
    forwarder: Option<&Forwarder>,
    events: &[String],
    last_id: &mut Option<String>,
) -> Result<()> {
    let mut request = flare.request(Method::GET, "/stream").timeout(None);
    if !events.is_empty() {
        request = request.query(&json!({"events": events.join(",")}))?;
    }
    if let Some(id) = last_id {
        request = request.header("last-event-id", id.clone());
    }
    let mut response = request.response().await?;
    let mut parser = Parser::default();
    loop {
        let chunk = timeout(SILENCE, response.chunk())
            .await
            .context("the stream went silent")??;
        let Some(chunk) = chunk else { return Ok(()) };
        parser.push(&chunk);
        while let Some(message) = parser.pop() {
            handle(output, forwarder, &message).await;
            *last_id = message.id.or(last_id.take());
        }
    }
}

async fn handle(output: Output, forwarder: Option<&Forwarder>, message: &Message) {
    let Ok(event) = serde_json::from_str::<Value>(&message.data) else {
        return;
    };
    let id = message.id.clone().unwrap_or_else(|| text(&event["id"]));
    let kind = text(&event["type"]);
    let about = [&event["data"]["to"], &event["data"]["subject"]]
        .map(text)
        .join("  ");
    let Some(forwarder) = forwarder else {
        output.event(&event, |_| format!("{kind:24}  {about}"));
        return;
    };
    let started = Instant::now();
    let answer = forwarder.send(&id, &message.data).await;
    let latency = started.elapsed().as_millis() as u64;
    let shown = match &answer {
        Ok(status) => json!({"id": id, "type": kind, "status": status, "latency_ms": latency}),
        Err(error) => {
            json!({"id": id, "type": kind, "error": format!("{error:#}"), "latency_ms": latency})
        }
    };
    output.event(&shown, |_| {
        let status = match &answer {
            Ok(status) => status.to_string(),
            Err(_) => "failed".into(),
        };
        format!("{kind:24}  {status:6}  {latency:>5} ms  {about}")
    });
}

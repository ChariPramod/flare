mod apns;
mod chat;
mod sms;

use crate::{failure::Failure, integrations::Integration, model::Channel, steps::http::answer};
use anyhow::Error;
use bytes::Bytes;
use flare_core::{
    App,
    http::{SafeRequest, SafeResponse},
};
use reqwest::{Method, header::HeaderMap};
use serde_json::{Value, json};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE: usize = 16 * 1024;
const MAX_ADDRESSES: usize = 10;

pub struct Message {
    pub to: Vec<String>,
    pub from: Option<String>,
    pub title: Option<String>,
    pub body: String,
    pub data: Value,
}

pub struct Provider {
    pub id: &'static str,
    pub name: &'static str,
    pub channel: Channel,
    pub credentials: &'static [&'static str],
    pub optional: &'static [&'static str],
}

pub const PROVIDERS: &[Provider] = &[
    Provider {
        id: "twilio",
        name: "Twilio",
        channel: Channel::Sms,
        credentials: &["accountSid", "token", "from"],
        optional: &[],
    },
    Provider {
        id: "plivo",
        name: "Plivo",
        channel: Channel::Sms,
        credentials: &["accountSid", "token", "from"],
        optional: &[],
    },
    Provider {
        id: "apns",
        name: "Apple Push",
        channel: Channel::Push,
        credentials: &["privateKey", "keyId", "teamId", "bundleId"],
        optional: &["sandbox"],
    },
    Provider {
        id: "slack",
        name: "Slack",
        channel: Channel::Chat,
        credentials: &[],
        optional: &["webhookUrl"],
    },
    Provider {
        id: "discord",
        name: "Discord",
        channel: Channel::Chat,
        credentials: &[],
        optional: &["webhookUrl"],
    },
];

pub fn find(channel: Channel, id: &str) -> Option<&'static Provider> {
    PROVIDERS
        .iter()
        .find(|provider| provider.channel == channel && provider.id == id)
}

pub struct Call {
    url: Url,
    headers: HeaderMap,
    body: String,
}

fn address(app: &App, setting: &str, default: &str) -> Result<Url, Failure> {
    let url = app.config.env.get(setting).map_or(default, String::as_str);
    Url::parse(url)
        .map_err(|_| Failure::fatal("invalid_setting", format!("{setting} is not a valid URL.")))
}

fn credential<'a>(integration: &'a Integration, name: &str) -> Result<&'a str, Failure> {
    integration
        .credentials
        .get(name)
        .map(String::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            Failure::fatal(
                "invalid_credentials",
                format!(
                    "The integration \"{}\" has no `{name}`.",
                    integration.identifier
                ),
            )
        })
}

pub fn check(integration: &Integration, message: &Message) -> Result<(), Failure> {
    let provider = find(integration.channel, &integration.provider).ok_or_else(|| {
        Failure::fatal(
            "provider_unavailable",
            format!("Flare can't send through `{}`.", integration.provider),
        )
    })?;
    if message.to.len() > MAX_ADDRESSES {
        return Err(Failure::fatal(
            "too_many_addresses",
            format!(
                "A step can reach at most {MAX_ADDRESSES} devices or channels of one subscriber."
            ),
        ));
    }
    for name in provider.credentials {
        credential(integration, name)?;
    }
    Ok(())
}

pub fn prepare(
    app: &App,
    integration: &Integration,
    message: &Message,
    to: &str,
    execution_id: Uuid,
) -> Result<Call, Failure> {
    match integration.provider.as_str() {
        "twilio" => sms::twilio(app, integration, message, to),
        "plivo" => sms::plivo(app, integration, message, to),
        "apns" => apns::notification(app, integration, message, to, execution_id),
        "slack" => chat::slack(message, to),
        _ => chat::discord(message, to),
    }
}

fn message_id(provider: &str, response: &SafeResponse) -> Option<String> {
    let body: Value = serde_json::from_slice(&response.body).unwrap_or_default();
    let id = match provider {
        "twilio" => body["sid"].as_str(),
        "plivo" => body["message_uuid"][0].as_str(),
        "discord" => body["id"].as_str(),
        "apns" => response
            .headers
            .get("apns-id")
            .and_then(|value| value.to_str().ok()),
        _ => None,
    };
    id.map(str::to_owned)
}

fn never_sent(error: &Error) -> bool {
    error
        .downcast_ref::<reqwest::Error>()
        .is_none_or(reqwest::Error::is_connect)
}

async fn post(app: &App, provider: &str, call: Call) -> Result<SafeResponse, Failure> {
    let request = SafeRequest {
        method: Method::POST,
        url: call.url,
        headers: call.headers,
        body: Bytes::from(call.body),
        timeout: TIMEOUT,
        max_response_bytes: MAX_RESPONSE,
        truncate: true,
    };
    app.http.send(request).await.map_err(|error| {
        if never_sent(&error) {
            return Failure::retry(
                "provider_unreachable",
                format!("Flare could not reach {provider}."),
            );
        }
        unknown_outcome(provider)
    })
}

fn judge(provider: &str, response: &SafeResponse) -> Result<Value, Failure> {
    match response.status {
        200..300 => {
            Ok(json!({"status": response.status, "message_id": message_id(provider, response)}))
        }
        status @ (429 | 500..600) => Err(Failure::retry(
            "provider_failed",
            format!("{provider} answered with status {status}."),
        )
        .answered(json!({"provider": provider, "response": answer(response)}))),
        status => Err(Failure::fatal(
            "provider_refused",
            format!("{provider} refused the message with status {status}."),
        )
        .answered(json!({"provider": provider, "response": answer(response)}))),
    }
}

async fn deliver(app: &App, integration: &Integration, call: Call) -> Result<Value, Failure> {
    let provider = integration.provider.as_str();
    judge(provider, &post(app, provider, call).await?)
}

pub struct Attempt {
    pub outcome: Result<Value, Failure>,
    pub response: Option<Value>,
}

pub async fn attempt(app: &App, integration: &Integration, call: Call) -> Attempt {
    let provider = integration.provider.as_str();
    match post(app, provider, call).await {
        Ok(response) => Attempt {
            outcome: judge(provider, &response),
            response: Some(answer(&response)),
        },
        Err(failure) => Attempt {
            outcome: Err(failure),
            response: None,
        },
    }
}

pub fn unknown_outcome(provider: &str) -> Failure {
    Failure::fatal(
        "outcome_unknown",
        format!(
            "Flare lost the answer of {provider}, so the message may have been sent. It is not sent again by itself. Retry the run to send it again."
        ),
    )
}

pub async fn send(
    app: &App,
    execution_id: Uuid,
    integration: &Integration,
    message: &Message,
) -> Result<Value, Failure> {
    let calls = message
        .to
        .iter()
        .map(|to| prepare(app, integration, message, to, execution_id))
        .collect::<Result<Vec<_>, _>>()?;
    let mut answers = Vec::new();
    let mut failure = None;
    for call in calls {
        match deliver(app, integration, call).await {
            Ok(answer) => answers.push(answer),
            Err(error) => failure = Some(error),
        }
    }
    match (answers.is_empty(), failure) {
        (true, Some(failure)) => Err(failure),
        (_, failure) => Ok(json!({
            "provider": integration.provider,
            "integration": integration.identifier,
            "messages": answers,
            "refused": message.to.len() - answers.len(),
            "partial": failure.is_some(),
        })),
    }
}

use super::{Call, Message, address, credential};
use crate::{failure::Failure, integrations::Integration};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::App;
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use serde_json::json;
use url::{Url, form_urlencoded};

fn basic(user: &str, password: &str, content_type: &'static str) -> Result<HeaderMap, Failure> {
    let value = format!("Basic {}", STANDARD.encode(format!("{user}:{password}")));
    let mut value = HeaderValue::from_str(&value).map_err(anyhow::Error::from)?;
    value.set_sensitive(true);
    Ok(HeaderMap::from_iter([
        (AUTHORIZATION, value),
        (CONTENT_TYPE, HeaderValue::from_static(content_type)),
    ]))
}

fn below(mut url: Url, parts: &[&str]) -> Result<Url, Failure> {
    url.path_segments_mut()
        .map_err(|()| Failure::fatal("invalid_setting", "The provider address is not usable."))?
        .pop_if_empty()
        .extend(parts);
    Ok(url)
}

fn sender<'a>(integration: &'a Integration, message: &'a Message) -> Result<&'a str, Failure> {
    match &message.from {
        Some(from) => Ok(from),
        None => credential(integration, "from"),
    }
}

pub fn twilio(
    app: &App,
    integration: &Integration,
    message: &Message,
    to: &str,
) -> Result<Call, Failure> {
    let account = credential(integration, "accountSid")?;
    let base = address(app, "TWILIO_API_URL", "https://api.twilio.com")?;
    let from = sender(integration, message)?;
    let sender_field = if from.starts_with("MG") {
        "MessagingServiceSid"
    } else {
        "From"
    };
    Ok(Call {
        url: below(base, &["2010-04-01", "Accounts", account, "Messages.json"])?,
        headers: basic(
            account,
            credential(integration, "token")?,
            "application/x-www-form-urlencoded",
        )?,
        body: form_urlencoded::Serializer::new(String::new())
            .extend_pairs([("To", to), (sender_field, from), ("Body", &message.body)])
            .finish(),
    })
}

pub fn plivo(
    app: &App,
    integration: &Integration,
    message: &Message,
    to: &str,
) -> Result<Call, Failure> {
    let account = credential(integration, "accountSid")?;
    let base = address(app, "PLIVO_API_URL", "https://api.plivo.com")?;
    let mut url = below(base, &["v1", "Account", account, "Message"])?;
    url.set_path(&format!("{}/", url.path()));
    Ok(Call {
        url,
        headers: basic(
            account,
            credential(integration, "token")?,
            "application/json",
        )?,
        body: json!({"src": sender(integration, message)?, "dst": to, "text": message.body})
            .to_string(),
    })
}

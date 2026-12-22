use super::{
    Origin, Receipt, correlate, record, refused,
    ses::{self, Feedback},
    signature::{Hash, is_signed},
    unavailable,
};
use crate::transports::config::{Settings, Transports};
use axum::http::StatusCode;
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use flare_core::{ApiError, App, Result, extract::parse_json, http::SafeRequest, v1::bad_request};
use regex::Regex;
use reqwest::{Method, header::HeaderMap};
use serde::{Deserialize, Deserializer, de::Error};
use serde_json::{Value, json};
use std::{sync::LazyLock, time::Duration};
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(5);
const MAX_CERTIFICATE: usize = 16_000;

static CERTIFICATE_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^/SimpleNotificationService-[A-Za-z0-9]+\.pem$").expect("valid pattern")
});

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
enum Kind {
    Notification,
    SubscriptionConfirmation,
    UnsubscribeConfirmation,
}

#[derive(Clone, Copy, Debug, Deserialize)]
enum Version {
    #[serde(rename = "1")]
    First,
    #[serde(rename = "2")]
    Second,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Message {
    #[serde(rename = "Type")]
    kind: Kind,
    message: String,
    message_id: String,
    topic_arn: String,
    timestamp: String,
    signature_version: Version,
    signature: String,
    #[serde(rename = "SigningCertURL", deserialize_with = "url")]
    certificate_url: Url,
    subject: Option<String>,
    token: Option<String>,
    #[serde(rename = "SubscribeURL")]
    subscribe_url: Option<String>,
}

fn url<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Url, D::Error> {
    Url::parse(&String::deserialize(deserializer)?).map_err(D::Error::custom)
}

impl Message {
    fn signed_text(&self) -> Result<String> {
        let kind = match self.kind {
            Kind::Notification => "Notification",
            Kind::SubscriptionConfirmation => "SubscriptionConfirmation",
            Kind::UnsubscribeConfirmation => "UnsubscribeConfirmation",
        };
        let mut lines = vec![
            ("Message", self.message.as_str()),
            ("MessageId", &self.message_id),
        ];
        if self.kind == Kind::Notification {
            lines.extend(self.subject.as_deref().map(|value| ("Subject", value)));
            lines.push(("Timestamp", &self.timestamp));
        } else {
            lines.push(("SubscribeURL", signed_field(self.subscribe_url.as_deref())?));
            lines.push(("Timestamp", &self.timestamp));
            lines.push(("Token", signed_field(self.token.as_deref())?));
        }
        lines.push(("TopicArn", &self.topic_arn));
        lines.push(("Type", kind));
        Ok(lines
            .into_iter()
            .map(|(name, value)| format!("{name}\n{value}\n"))
            .collect())
    }

    fn check_certificate_url(&self) -> Result<()> {
        let mut parts = self.topic_arn.split(':').skip(1);
        let suffix = match parts.next() {
            Some("aws-cn") => "amazonaws.com.cn",
            _ => "amazonaws.com",
        };
        let region = parts.nth(1).unwrap_or_default();
        let url = &self.certificate_url;
        let trusted = url.scheme() == "https"
            && url.host_str() == Some(&format!("sns.{region}.{suffix}"))
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && CERTIFICATE_PATH.is_match(url.path());
        if trusted {
            Ok(())
        } else {
            Err(refused("Untrusted SNS certificate URL"))
        }
    }

    fn confirmation_url(&self) -> Result<Url> {
        let parameter = |url: &Url, name: &str| {
            url.query_pairs()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.into_owned())
        };
        self.subscribe_url
            .as_deref()
            .and_then(|url| Url::parse(url).ok())
            .filter(|url| {
                url.origin() == self.certificate_url.origin()
                    && url.path() == "/"
                    && url.username().is_empty()
                    && url.password().is_none()
                    && parameter(url, "Action").as_deref() == Some("ConfirmSubscription")
                    && parameter(url, "Token") == self.token
                    && parameter(url, "TopicArn").as_deref() == Some(&self.topic_arn)
            })
            .ok_or_else(|| refused("Invalid SNS confirmation URL"))
    }
}

fn signed_field(value: Option<&str>) -> Result<&str> {
    value.ok_or_else(|| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            "Missing SNS signing field",
        )
    })
}

pub async fn fetch(app: &App, url: Url) -> anyhow::Result<Bytes> {
    let response = app
        .http
        .send(SafeRequest {
            method: Method::GET,
            url,
            headers: HeaderMap::new(),
            body: Bytes::new(),
            timeout: TIMEOUT,
            max_response_bytes: MAX_CERTIFICATE,
            truncate: true,
        })
        .await?;
    anyhow::ensure!(
        (200..300).contains(&response.status),
        "SNS answered with status {}",
        response.status
    );
    Ok(response.body)
}

pub async fn receive<Fetch, Fetched>(
    app: &App,
    instance_id: Option<&str>,
    body: &[u8],
    fetch: Fetch,
) -> Result<Value>
where
    Fetch: Fn(Url) -> Fetched,
    Fetched: Future<Output = anyhow::Result<Bytes>>,
{
    let message: Message = parse_json(body).map_err(bad_request)?;
    let topics = topics(app, instance_id)?;
    if !topics.contains(&message.topic_arn) {
        return Err(refused("Untrusted SNS topic"));
    }
    message.check_certificate_url()?;
    let text = message.signed_text()?;
    let certificate = fetch(message.certificate_url.clone())
        .await
        .map_err(|error| unavailable("SNS certificate unavailable", Some(error)))?;
    let hash = match message.signature_version {
        Version::First => Hash::Sha1,
        Version::Second => Hash::Sha256,
    };
    let signed = std::str::from_utf8(&certificate)
        .ok()
        .zip(STANDARD.decode(&message.signature).ok())
        .is_some_and(|(pem, signature)| is_signed(pem, hash, text.as_bytes(), &signature));
    if !signed {
        return Err(refused("Invalid SNS signature"));
    }
    match message.kind {
        Kind::SubscriptionConfirmation => {
            fetch(message.confirmation_url()?)
                .await
                .map_err(|error| unavailable("SNS confirmation failed", Some(error)))?;
            Ok(json!({"confirmed": true}))
        }
        Kind::UnsubscribeConfirmation => Ok(json!({"ignored": true})),
        Kind::Notification => notify(app, instance_id, &message).await,
    }
}

fn topics(app: &App, instance_id: Option<&str>) -> Result<Vec<String>> {
    let Some(id) = instance_id else {
        let topics = app.config.env.get("SES_SNS_TOPIC_ARNS");
        return Ok(topics
            .map(|topics| {
                topics
                    .split(',')
                    .map(|topic| topic.trim().to_owned())
                    .filter(|topic| !topic.is_empty())
                    .collect()
            })
            .unwrap_or_default());
    };
    let transports = Transports::from_config(&app.config)?;
    match transports.find(id).map(|instance| &instance.settings) {
        Some(Settings::Ses(ses)) => Ok(vec![ses.sns_topic_arn.clone()]),
        _ => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "not_found",
            "SES instance is not configured",
        )),
    }
}

async fn notify(app: &App, instance_id: Option<&str>, message: &Message) -> Result<Value> {
    let notification: Value = serde_json::from_str(&message.message)
        .map_err(|_| ApiError::validation("Invalid SNS JSON"))?;
    let feedback = ses::read(notification)?;
    if feedback.is_empty() {
        return Ok(json!({"ignored": true}));
    }
    let origin = Origin {
        provider: "ses",
        source: "sns",
        instance_id,
    };
    for Feedback {
        provider_id,
        recipient,
        kind,
        reported_at,
        data,
    } in feedback
    {
        let email = correlate(app, origin, &recipient, Some(&provider_id), None)
            .await?
            .ok_or_else(|| unavailable("SES message correlation not available yet", None))?;
        let source_id = format!("{}/{recipient}", message.message_id);
        let receipt = Receipt {
            recipient,
            kind,
            source_id,
            reported_at,
            data,
        };
        record(app, origin, email, receipt).await?;
    }
    Ok(json!({"received": true}))
}

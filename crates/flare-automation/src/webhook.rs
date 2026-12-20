use crate::{
    engine::Engine,
    failure::Failure,
    run::{self, Claim, Context, Outcome, Run},
    step::{Step, WebhookConfig},
};
use anyhow::{Context as _, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use bytes::Bytes;
use flare_core::{App, Tenant, crypto::hmac_sha256, http::SafeRequest};
use reqwest::{
    Method,
    header::{CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, USER_AGENT},
};
use serde_json::{Value, json};
use std::time::Duration;
use url::Url;
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_RESPONSE: usize = 64 * 1024;

pub struct Call {
    url: Url,
    id: String,
    body: String,
    secret: String,
}

pub fn signing_secret(app: &App, automation_id: Uuid) -> String {
    let key = hmac_sha256(
        app.config.encryption_key.as_bytes(),
        &[b"flare-automation-webhook-v1.", automation_id.as_bytes()],
    );
    format!("whsec_{}", STANDARD.encode(key))
}

pub fn plan(app: &App, run: &Run, step: &Step, config: &WebhookConfig, context: &Context) -> Call {
    Call {
        url: config.url.clone(),
        id: message_id(run.id, &step.key),
        body: payload(run, step, context).to_string(),
        secret: signing_secret(app, run.automation_id),
    }
}

fn message_id(run_id: Uuid, key: &str) -> String {
    let step = flare_core::crypto::sha256_hex(key);
    format!("auto_{}_{}", run_id.simple(), &step[..12])
}

fn payload(run: &Run, step: &Step, context: &Context) -> Value {
    json!({
        "type": "automation.step",
        "created_at": run.now,
        "data": {
            "automation_id": run.automation_id,
            "run_id": run.id,
            "step": step.key,
            "contact": context.scope.contact,
            "event": context.scope.event,
            "wait_events": context.scope.wait_events,
            "steps": context.scope.steps,
        },
    })
}

fn headers(call: &Call, timestamp: i64) -> anyhow::Result<HeaderMap> {
    let key = STANDARD
        .decode(call.secret.trim_start_matches("whsec_"))
        .context("the signing secret is malformed")?;
    ensure!(key.len() >= 24, "the signing secret is too short");
    let head = format!("{}.{timestamp}.", call.id);
    let signature = hmac_sha256(&key, &[head.as_bytes(), call.body.as_bytes()]);
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(USER_AGENT, HeaderValue::from_static("Flare-Automations/1"));
    for (name, value) in [
        ("svix-id", call.id.clone()),
        ("svix-timestamp", timestamp.to_string()),
        (
            "svix-signature",
            format!("v1,{}", STANDARD.encode(signature)),
        ),
    ] {
        headers.insert(HeaderName::from_static(name), value.parse()?);
    }
    Ok(headers)
}

async fn call(app: &App, call: Call) -> Result<Value, Failure> {
    let headers = headers(&call, chrono::Utc::now().timestamp())?;
    let response = app
        .http
        .send(SafeRequest {
            method: Method::POST,
            url: call.url,
            headers,
            body: Bytes::from(call.body),
            timeout: TIMEOUT,
            max_response_bytes: MAX_RESPONSE,
            truncate: false,
        })
        .await
        .map_err(|error| {
            Failure::retry(
                "webhook_failed",
                format!("The webhook call failed: {error:#}."),
            )
        })?;
    if !(200..300).contains(&response.status) {
        return Err(Failure::retry(
            "webhook_failed",
            format!("The webhook answered with status {}.", response.status),
        ));
    }
    let body: Value = serde_json::from_slice(&response.body).unwrap_or(Value::Null);
    Ok(json!({"status": response.status, "response": without_nul(body)}))
}

fn without_nul(value: Value) -> Value {
    match value {
        Value::String(text) => Value::String(text.replace('\0', "")),
        Value::Array(items) => items.into_iter().map(without_nul).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(name, value)| (name.replace('\0', ""), without_nul(value)))
            .collect(),
        other => other,
    }
}

impl Engine {
    pub async fn call_webhook(
        &self,
        claim: &Claim,
        step: &Step,
        planned: Call,
    ) -> Result<bool, Failure> {
        let output = call(&self.app, planned).await?;
        self.settle(claim, step, Outcome::done(Some(output))).await
    }

    async fn settle(&self, claim: &Claim, step: &Step, outcome: Outcome) -> Result<bool, Failure> {
        let tenant: Tenant = claim.tenant;
        let mut tx = self.app.tenant(tenant).await?;
        let Some(run) = run::lock_step(&mut tx, claim, step).await? else {
            return Ok(true);
        };
        let more = run::settle(&mut tx, &run, step, outcome).await?;
        tx.commit().await?;
        Ok(more)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EXAMPLE: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

    #[test]
    fn calls_are_signed_like_webhooks() {
        let call = Call {
            url: "https://example.com/".parse().unwrap(),
            id: "msg_p5jXN8AQM9LWM0D4loKWxJek".into(),
            body: r#"{"test": 2432232314}"#.into(),
            secret: EXAMPLE.into(),
        };
        let headers = headers(&call, 1_614_265_330).unwrap();
        assert_eq!(
            headers["svix-signature"],
            "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE="
        );
    }
}

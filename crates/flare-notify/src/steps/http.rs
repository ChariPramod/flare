use super::wrong_step;
use crate::{
    execution::Execution,
    failure::Failure,
    model::{Controls, Step},
};
use anyhow::Context;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use bytes::Bytes;
use flare_core::{
    App,
    crypto::{hmac_sha256, sha256_hex},
    http::{SafeRequest, SafeResponse},
};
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
const MAX_ATTEMPTS: i32 = 3;
const MAX_HEADERS: usize = 50;
const RESERVED_HEADERS: [&str; 7] = [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "svix-id",
    "svix-timestamp",
    "svix-signature",
];

#[derive(Debug)]
pub struct Call {
    pub method: Method,
    pub url: Url,
    pub headers: HeaderMap,
    pub body: String,
}

pub fn signing_secret(app: &App, environment_id: Uuid) -> String {
    let key = hmac_sha256(
        app.config.encryption_key.as_bytes(),
        &[b"flare-workflow-request-v1.", environment_id.as_bytes()],
    );
    format!("whsec_{}", STANDARD.encode(key))
}

fn pairs(value: &Value) -> Vec<(String, &Value)> {
    match value {
        Value::Object(fields) => fields
            .iter()
            .map(|(name, value)| (name.clone(), value))
            .collect(),
        Value::Array(items) => items
            .iter()
            .filter_map(|item| {
                let key = item["key"].as_str().filter(|key| !key.is_empty())?;
                Some((key.to_owned(), &item["value"]))
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn plain(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn headers(given: Option<&Value>) -> Result<HeaderMap, Failure> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static("Flare-Workflows/1"));
    let given = given.map(pairs).unwrap_or_default();
    if given.len() > MAX_HEADERS {
        return Err(wrong_step(format!(
            "An HTTP request can have at most {MAX_HEADERS} headers."
        )));
    }
    for (name, value) in given {
        let header = HeaderName::from_bytes(name.as_bytes())
            .ok()
            .filter(|header| !RESERVED_HEADERS.contains(&header.as_str()));
        let value = HeaderValue::from_str(&plain(value)).ok();
        let (Some(header), Some(value)) = (header, value) else {
            return Err(wrong_step(format!("The header `{name}` can't be sent.")));
        };
        headers.insert(header, value);
    }
    Ok(headers)
}

fn body(given: Option<&Value>) -> (String, bool) {
    match given {
        None | Some(Value::Null) => (String::new(), false),
        Some(Value::String(text)) => (
            text.clone(),
            serde_json::from_str::<Value>(text)
                .is_ok_and(|body| body.is_object() || body.is_array()),
        ),
        Some(list @ Value::Array(items))
            if !items.is_empty() && items.iter().all(|item| item["key"].is_string()) =>
        {
            let fields = pairs(list)
                .into_iter()
                .map(|(name, value)| (name, value.clone()))
                .collect();
            (Value::Object(fields).to_string(), true)
        }
        Some(other) => (other.to_string(), true),
    }
}

pub fn plan(controls: &Controls) -> Result<Call, Failure> {
    let method = match controls.get("method").and_then(Value::as_str) {
        None => Method::POST,
        Some(method) => match method.to_ascii_uppercase().as_str() {
            "GET" => Method::GET,
            "POST" => Method::POST,
            "PUT" => Method::PUT,
            "PATCH" => Method::PATCH,
            "DELETE" => Method::DELETE,
            _ => {
                return Err(wrong_step(
                    "The `method` must be GET, POST, PUT, PATCH or DELETE.",
                ));
            }
        },
    };
    let url = controls
        .get("url")
        .and_then(Value::as_str)
        .and_then(|url| Url::parse(url.trim()).ok())
        .filter(|url| matches!(url.scheme(), "http" | "https"))
        .ok_or_else(|| wrong_step("An HTTP request step needs an http or https `url`."))?;
    let mut headers = headers(controls.get("headers"))?;
    let (body, is_json) = match method {
        Method::GET => (String::new(), false),
        _ => body(controls.get("body")),
    };
    if is_json && !headers.contains_key(CONTENT_TYPE) {
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    }
    Ok(Call {
        method,
        url,
        headers,
        body,
    })
}

pub fn call_id(execution_id: Uuid, step_id: &str) -> String {
    format!(
        "wf_{}_{}",
        execution_id.simple(),
        &sha256_hex(step_id)[..12]
    )
}

fn sign(call: &mut Call, id: &str, secret: &str, timestamp: i64) -> anyhow::Result<()> {
    let key = STANDARD
        .decode(secret.trim_start_matches("whsec_"))
        .context("the signing secret is malformed")?;
    let head = format!("{id}.{timestamp}.");
    let signature = hmac_sha256(&key, &[head.as_bytes(), call.body.as_bytes()]);
    for (name, value) in [
        ("svix-id", id.to_owned()),
        ("svix-timestamp", timestamp.to_string()),
        (
            "svix-signature",
            format!("v1,{}", STANDARD.encode(signature)),
        ),
        ("idempotency-key", id.to_owned()),
    ] {
        call.headers
            .insert(HeaderName::from_static(name), value.parse()?);
    }
    Ok(())
}

pub fn without_nul(value: Value) -> Value {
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

pub fn answer(response: &SafeResponse) -> Value {
    let body = serde_json::from_slice(&response.body)
        .unwrap_or_else(|_| json!(String::from_utf8_lossy(&response.body)));
    json!({"status": response.status, "body": without_nul(body), "duration_ms": response.latency.as_millis() as u64})
}

pub async fn perform(
    app: &App,
    execution: &Execution,
    step: &Step,
    mut call: Call,
) -> Result<Value, Failure> {
    let failed = |message: String| {
        if execution.attempts >= MAX_ATTEMPTS {
            Failure::fatal("request_failed", message)
        } else {
            Failure::retry("request_failed", message)
        }
    };
    let secret = signing_secret(app, execution.tenant.environment_id);
    let id = call_id(execution.id, &step.step_id);
    sign(&mut call, &id, &secret, execution.now.timestamp())?;
    let request = SafeRequest {
        method: call.method,
        url: call.url,
        headers: call.headers,
        body: Bytes::from(call.body),
        timeout: TIMEOUT,
        max_response_bytes: MAX_RESPONSE,
        truncate: true,
    };
    let response = app
        .http
        .send(request)
        .await
        .map_err(|error| failed(format!("The request failed: {error:#}.")))?;
    let answer = answer(&response);
    match response.status {
        200..300 => Ok(answer),
        status @ (408 | 429 | 500..600) => {
            Err(failed(format!("The server answered with status {status}.")).answered(answer))
        }
        status => Err(Failure::fatal(
            "request_refused",
            format!("The server answered with status {status}."),
        )
        .answered(answer)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(controls: Value) -> Result<Call, Failure> {
        plan(controls.as_object().unwrap())
    }

    #[test]
    fn a_call_is_read_from_its_controls() {
        let call = read(json!({"url": "https://api.example.com/x", "headers": [{"key": "X-Team", "value": "ops"}],
            "body": [{"key": "a", "value": 1}]}))
        .unwrap();
        assert_eq!(call.method, Method::POST);
        assert_eq!(call.headers["x-team"], "ops");
        assert_eq!(call.headers["content-type"], "application/json");
        assert_eq!(call.body, r#"{"a":1}"#);
        let plain = read(json!({"url": "https://api.example.com", "body": "hello"})).unwrap();
        assert!(!plain.headers.contains_key("content-type"));
        for controls in [
            json!({}),
            json!({"url": "ftp://example.com"}),
            json!({"url": "https://example.com", "method": "TRACE"}),
            json!({"url": "https://example.com", "headers": {"Host": "x"}}),
            json!({"url": "https://example.com", "headers": {"X-A": "a\nb"}}),
        ] {
            assert!(read(controls.clone()).is_err(), "{controls}");
        }
    }
}

use super::{Call, Message};
use crate::failure::Failure;
use reqwest::header::{CONTENT_TYPE, HeaderMap, HeaderValue};
use serde_json::{Value, json};
use url::Url;

fn webhook(to: &str, body: Value) -> Result<Call, Failure> {
    let url = Url::parse(to).map_err(|_| {
        Failure::fatal(
            "invalid_chat_address",
            "The chat webhook address is not a valid URL.",
        )
    })?;
    Ok(Call {
        url,
        headers: HeaderMap::from_iter([(
            CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )]),
        body: body.to_string(),
    })
}

pub fn slack(message: &Message, to: &str) -> Result<Call, Failure> {
    webhook(to, json!({"text": message.body}))
}

pub fn discord(message: &Message, to: &str) -> Result<Call, Failure> {
    let mut call = webhook(
        to,
        json!({"content": message.body, "allowed_mentions": {"parse": []}}),
    )?;
    call.url.query_pairs_mut().append_pair("wait", "true");
    Ok(call)
}

use super::{Envelope, Report, http};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_mail::smtp::Verdict;
use serde_json::json;
use std::collections::BTreeMap;

pub async fn send(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    envelope: &Envelope<'_>,
) -> Report {
    let request = client
        .post(format!("{}/api/v1/send/raw", url.trim_end_matches('/')))
        .header("X-Server-API-Key", key)
        .json(&json!({"mail_from": envelope.from, "rcpt_to": envelope.to, "data": STANDARD.encode(envelope.raw)}));
    let answer = match http::exchange(request).await {
        Ok(answer) => answer,
        Err((verdict, reply)) => return Report::uniform(envelope.to, verdict, &reply),
    };
    let verdict = http::verdict(answer.status, false);
    if verdict != Verdict::Accepted {
        let reply = format!(
            "Postal answered with HTTP status {}.",
            answer.status.as_u16()
        );
        return http::refused(envelope, &answer, verdict, &reply);
    }
    if answer.body["status"]
        .as_str()
        .is_some_and(|status| status != "success")
    {
        return http::refused(
            envelope,
            &answer,
            Verdict::Permanent,
            "Postal rejected the message.",
        );
    }
    let ids: BTreeMap<String, String> = answer.body["data"]["messages"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(address, info)| {
            Some((
                address.to_ascii_lowercase(),
                info["token"].as_str()?.to_owned(),
            ))
        })
        .collect();
    if envelope.to.iter().any(|address| !ids.contains_key(address)) {
        let reply = "Postal did not confirm every recipient.";
        return http::refused(envelope, &answer, Verdict::Ambiguous, reply);
    }
    Report {
        ids,
        ..http::refused(envelope, &answer, Verdict::Accepted, "Accepted by Postal.")
    }
}

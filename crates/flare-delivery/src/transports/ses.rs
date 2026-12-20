use super::{Envelope, Instance, Report, config::Ses, http};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use flare_core::crypto::{hmac_sha256, sha256_hex};
use flare_mail::smtp::Verdict;
use reqwest::{Method, RequestBuilder};
use serde_json::json;

const SEND_PATH: &str = "/v2/email/outbound-emails";

pub fn endpoint(region: &str) -> String {
    let suffix = if region.starts_with("cn-") {
        "amazonaws.com.cn"
    } else {
        "amazonaws.com"
    };
    format!("https://email.{region}.{suffix}")
}

struct Signer<'a> {
    access_key: &'a str,
    secret_key: &'a str,
    region: &'a str,
    service: &'a str,
}

impl Signer<'_> {
    fn authorization(
        &self,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: &[u8],
        now: DateTime<Utc>,
    ) -> String {
        let canonical_headers: String = headers
            .iter()
            .map(|(name, value)| format!("{name}:{value}\n"))
            .collect();
        let signed: Vec<&str> = headers.iter().map(|(name, _)| *name).collect();
        let signed = signed.join(";");
        let request = format!(
            "{method}\n{path}\n\n{canonical_headers}\n{signed}\n{}",
            sha256_hex(body)
        );
        let day = now.format("%Y%m%d").to_string();
        let scope = format!("{day}/{}/{}/aws4_request", self.region, self.service);
        let text = format!(
            "AWS4-HMAC-SHA256\n{}\n{scope}\n{}",
            now.format("%Y%m%dT%H%M%SZ"),
            sha256_hex(request)
        );
        let mut key = format!("AWS4{}", self.secret_key).into_bytes();
        for part in [day.as_str(), self.region, self.service, "aws4_request"] {
            key = hmac_sha256(&key, &[part.as_bytes()]);
        }
        let signature = hex::encode(hmac_sha256(&key, &[text.as_bytes()]));
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed}, Signature={signature}",
            self.access_key
        )
    }
}

fn request(
    client: &reqwest::Client,
    endpoint: &str,
    instance: &Instance,
    ses: &Ses,
    method: Method,
    path: &str,
    body: Vec<u8>,
) -> RequestBuilder {
    let now = Utc::now();
    let date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let host = endpoint.split("://").last().unwrap_or(endpoint);
    let token = ses
        .session_token_env
        .as_deref()
        .map(|name| instance.secret(name));
    let mut headers = vec![
        ("content-type", "application/json"),
        ("host", host),
        ("x-amz-date", &date),
    ];
    headers.extend(token.map(|token| ("x-amz-security-token", token)));
    let signer = Signer {
        access_key: instance.secret(&ses.access_key_id_env),
        secret_key: instance.secret(&ses.secret_access_key_env),
        region: &ses.region,
        service: "ses",
    };
    let authorization = signer.authorization(method.as_str(), path, &headers, &body, now);
    let mut request = client
        .request(method, format!("{endpoint}{path}"))
        .header("authorization", authorization);
    for (name, value) in headers.iter().filter(|(name, _)| *name != "host") {
        request = request.header(*name, *value);
    }
    request.body(body)
}

pub async fn requires_tls(
    client: &reqwest::Client,
    endpoint: &str,
    instance: &Instance,
    ses: &Ses,
) -> Result<bool> {
    let path = format!("/v2/email/configuration-sets/{}", ses.configuration_set);
    let request = request(
        client,
        endpoint,
        instance,
        ses,
        Method::GET,
        &path,
        Vec::new(),
    );
    let answer = http::exchange(request)
        .await
        .map_err(|(_, reply)| anyhow::anyhow!(reply))?;
    ensure!(
        answer.status.is_success(),
        "SES answered with {}",
        answer.status
    );
    Ok(answer.body["DeliveryOptions"]["TlsPolicy"] == "REQUIRE")
}

pub async fn send(
    client: &reqwest::Client,
    endpoint: &str,
    instance: &Instance,
    ses: &Ses,
    envelope: &Envelope<'_>,
) -> Report {
    let body = json!({
        "FromEmailAddress": envelope.from,
        "Destination": {"ToAddresses": envelope.to},
        "Content": {"Raw": {"Data": STANDARD.encode(envelope.raw)}},
        "ConfigurationSetName": ses.configuration_set,
    })
    .to_string()
    .into_bytes();
    let request = request(
        client,
        endpoint,
        instance,
        ses,
        Method::POST,
        SEND_PATH,
        body,
    );
    let answer = match http::exchange(request).await {
        Ok(answer) => answer,
        Err((verdict, reply)) => return Report::uniform(envelope.to, verdict, &reply),
    };
    let problem = answer.body["message"]
        .as_str()
        .or(answer.body["Message"].as_str())
        .unwrap_or_default();
    let throttled = answer.status.as_u16() == 429 || problem.contains("rate exceeded");
    let verdict = http::verdict(answer.status, throttled);
    if verdict != Verdict::Accepted {
        let reply = format!(
            "SES answered with HTTP status {}. {problem}",
            answer.status.as_u16()
        );
        return http::refused(envelope, &answer, verdict, reply.trim());
    }
    let Some(id) = answer.body["MessageId"].as_str() else {
        let reply = "SES returned no message identifier.";
        return http::refused(envelope, &answer, Verdict::Ambiguous, reply);
    };
    Report {
        ids: envelope
            .to
            .iter()
            .map(|address| (address.clone(), id.to_owned()))
            .collect(),
        ..http::refused(envelope, &answer, Verdict::Accepted, "Accepted by SES.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, http::HeaderMap, routing::post};
    use serde_json::Value;
    use tokio::net::TcpListener;
    use tokio_util::sync::CancellationToken;

    #[test]
    fn signatures_match_the_published_vector() {
        let signer = Signer {
            access_key: "AKIDEXAMPLE",
            secret_key: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
            region: "us-east-1",
            service: "service",
        };
        let now = DateTime::parse_from_rfc3339("2015-08-30T12:36:00Z")
            .unwrap()
            .to_utc();
        let headers = [
            ("host", "example.amazonaws.com"),
            ("x-amz-date", "20150830T123600Z"),
        ];
        assert_eq!(
            signer.authorization("GET", "/", &headers, b"", now),
            "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
        );
    }

    #[tokio::test]
    async fn an_accepted_email_returns_its_identifier() {
        let accept = |headers: HeaderMap, Json(body): Json<Value>| async move {
            let signed = headers["authorization"].to_str().unwrap();
            assert!(signed.contains("content-type;host;x-amz-date"));
            assert_eq!(body["ConfigurationSetName"], "flare");
            assert_eq!(body["Content"]["Raw"]["Data"], STANDARD.encode("raw"));
            Json(json!({"MessageId": "0100"}))
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().route(SEND_PATH, post(accept));
        tokio::spawn(async move { axum::serve(listener, router).await });
        let (instance, ses) = crate::transports::config::sample_ses();
        let to = ["a@example.org".to_owned()];
        let envelope = Envelope {
            from: "team@example.com",
            to: &to,
            raw: b"raw",
            require_tls: false,
            stop: &CancellationToken::new(),
        };
        let client = reqwest::Client::new();
        let report = send(&client, &endpoint, &instance, &ses, &envelope).await;
        assert_eq!(report.recipients[0].verdict, Verdict::Accepted);
        assert_eq!(report.ids["a@example.org"], "0100");
    }
}

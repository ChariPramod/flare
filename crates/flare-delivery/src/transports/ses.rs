use super::{Envelope, Instance, Report, config::Ses, http};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use chrono::{DateTime, Utc};
use flare_core::crypto::{hmac_sha256, sha256_hex};
use flare_mail::{address::domain_name, smtp::Verdict};
use reqwest::{Method, RequestBuilder};
use serde_json::{Value, json};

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

pub async fn identity(
    client: &reqwest::Client,
    endpoint: &str,
    instance: &Instance,
    ses: &Ses,
    name: &str,
) -> Result<Option<Value>> {
    let path = format!("/v2/email/identities/{}", domain_name(name)?);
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
    Ok(observed(&answer.body, Utc::now()))
}

fn observed(body: &Value, now: DateTime<Utc>) -> Option<Value> {
    let mail_from = &body["MailFromAttributes"];
    let one_of = |field: &str, known: &[&str]| {
        mail_from[field]
            .as_str()
            .filter(|value| known.contains(value))
    };
    let statuses = ["PENDING", "SUCCESS", "FAILED", "TEMPORARY_FAILURE"];
    Some(json!({
        "identity_verified": body["VerifiedForSendingStatus"] == true,
        "mail_from_domain": domain_name(mail_from["MailFromDomain"].as_str()?).ok()?,
        "status": one_of("MailFromDomainStatus", &statuses)?,
        "behavior_on_mx_failure":
            one_of("BehaviorOnMxFailure", &["USE_DEFAULT_VALUE", "REJECT_MESSAGE"])?,
        "checked_at": now,
    }))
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
    use axum::{
        Json, Router,
        extract::Path,
        http::HeaderMap,
        routing::{get, post},
    };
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

    #[tokio::test]
    async fn an_identity_is_read_with_the_credentials_of_the_transport() {
        let answer = |Path(name): Path<String>, headers: HeaderMap| async move {
            let signed = headers["authorization"].to_str().unwrap();
            assert!(signed.contains("Credential=AKID/"));
            match name.as_str() {
                "example.com" => Ok(Json(json!({
                    "VerifiedForSendingStatus": true,
                    "MailFromAttributes": {"MailFromDomain": "Bounce.example.com",
                        "MailFromDomainStatus": "SUCCESS", "BehaviorOnMxFailure": "REJECT_MESSAGE"},
                }))),
                "plain.example" => Ok(Json(json!({"VerifiedForSendingStatus": true}))),
                _ => Err(axum::http::StatusCode::NOT_FOUND),
            }
        };
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().route("/v2/email/identities/{name}", get(answer));
        tokio::spawn(async move { axum::serve(listener, router).await });
        let (instance, ses) = crate::transports::config::sample_ses();
        let client = reqwest::Client::new();
        let ask = async |name: &str| identity(&client, &endpoint, &instance, &ses, name).await;
        let found = ask("example.com").await.unwrap().unwrap();
        assert_eq!(found["identity_verified"], true);
        assert_eq!(found["mail_from_domain"], "bounce.example.com");
        assert_eq!(found["behavior_on_mx_failure"], "REJECT_MESSAGE");
        assert_eq!(ask("plain.example").await.unwrap(), None);
        assert!(ask("gone.example").await.is_err());
        assert!(ask("../configuration-sets").await.is_err());
    }
}

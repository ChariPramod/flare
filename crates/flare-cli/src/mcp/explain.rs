use super::{Tools, answer::fetch};
use anyhow::Result;
use flare_sdk::{Method, segment};
use serde_json::{Value, json};

const MOST_LOOKUPS: usize = 10;

fn said(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

impl Tools {
    pub(super) async fn get(&self, path: String, query: Value) -> Result<Value> {
        fetch(self.flare.request(Method::GET, path).query(&query)?).await
    }

    pub(super) async fn explain(&self, id: &str) -> Result<Value> {
        let id = segment(id)?;
        let email = self.get(format!("/emails/{id}"), json!({})).await?;
        let timeline = self
            .get(format!("/emails/{id}/timeline"), json!({}))
            .await?;
        let mut reasons = Vec::new();
        let status = said(&email["status"]);
        let captured = email["sandbox"] == true;
        if captured {
            reasons.push(
                "The environment was in test mode, so Flare kept the email in the test inbox and did not deliver it."
                    .to_owned(),
            );
        }
        if let Some(reason) = email["hold_reason"].as_str() {
            reasons.push(format!("Flare is holding it: {reason}"));
        }
        if let Some(error) = email["error"].as_str() {
            reasons.push(format!("Error: {error}"));
        }
        if status == "scheduled" {
            reasons.push(format!(
                "It is scheduled for {}.",
                said(&email["scheduled_at"])
            ));
        }
        if status == "canceled" {
            reasons.push("It was canceled before it was sent.".into());
        }
        let recipients = email["recipients"].as_array().cloned().unwrap_or_default();
        let missing: Vec<&Value> = recipients
            .iter()
            .filter(|recipient| recipient["delivered_at"].is_null())
            .collect();
        for recipient in missing.iter().take(MOST_LOOKUPS) {
            let address = said(&recipient["address"]);
            if let Some(error) = recipient["error"].as_str() {
                reasons.push(format!("{address}: {error}"));
            }
            let path = format!("/suppressions/{}", segment(address)?);
            if let Ok(suppression) = self.get(path, json!({})).await {
                reasons.push(format!(
                    "{address} is on the suppression list since {} because of: {}",
                    said(&suppression["created_at"]),
                    said(&suppression["origin"])
                ));
            }
        }
        if !missing.is_empty()
            && !captured
            && let Some(domain) = email["domain_id"].as_str()
        {
            let path = format!("/domains/{}/dns", segment(domain)?);
            let dns = self.get(path, json!({})).await.unwrap_or_default();
            for record in dns["records"].as_array().into_iter().flatten() {
                if let Some(problem) = record["problem"].as_str() {
                    reasons.push(format!("DNS of {}: {problem}", said(&dns["domain"])));
                }
            }
        }
        if missing.is_empty() && !captured && !recipients.is_empty() {
            reasons.push(
                "The mail server of every recipient accepted it. If someone cannot find it, ask them to look in spam."
                    .to_owned(),
            );
        }
        if reasons.is_empty() {
            reasons.push("Nothing went wrong so far; it is still on its way.".to_owned());
        }
        Ok(json!({
            "id": email["id"],
            "status": status,
            "from": email["from"],
            "to": email["to"],
            "subject": email["subject"],
            "created_at": email["created_at"],
            "reasons": reasons,
            "recipients": recipients,
            "timeline": timeline["data"],
        }))
    }

    pub(super) async fn domain_id(&self, name_or_id: &str) -> Result<String> {
        crate::commands::domains::find(&self.flare, name_or_id.to_owned()).await
    }
}

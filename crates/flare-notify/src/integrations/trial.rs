use super::{Credentials, Integration, change::Saved};
use crate::{
    audit,
    failure::Failure,
    model::{Channel, within},
    providers::{self, Message},
};
use chrono::{Timelike, Utc};
use flare_core::{ApiError, App, Principal, Result, db::Tx};
use flare_delivery::{
    Submission,
    policy::{load_policy, lock_policy, recipients_used},
};
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

const TITLE: &str = "Flare test message";
const TEXT: &str = "This is a test message from Flare. Your integration works.";
const LOST: &str = "Flare lost the answer of the provider, so the message may have been sent.";
const HIDDEN: &str = "[REDACTED]";
const SHORTEST_SECRET: usize = 6;
const PUBLIC: [&str; 2] = ["from", "sandbox"];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trial {
    to: String,
}

fn is_phone_number(provider: &str, to: &str) -> bool {
    let number = match provider {
        "twilio" => to.strip_prefix("whatsapp:").unwrap_or(to),
        _ => to,
    };
    let digits = match number.strip_prefix('+') {
        Some(digits) => digits,
        None if provider == "plivo" => number,
        None => return false,
    };
    (7..=15).contains(&digits.len())
        && !digits.starts_with('0')
        && digits.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_device_token(to: &str) -> bool {
    to.len().is_multiple_of(2) && to.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_webhook(to: &str) -> bool {
    Url::parse(to).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https") && url.has_host() && url.path() != "/"
    })
}

fn check_address(channel: Channel, provider: &str, to: &str) -> Result<()> {
    let (fits, message, hint) = match channel {
        Channel::Email => (
            Mailbox::parse(to).is_ok(),
            "The `to` must be one email address for an email integration.",
            "Use an address such as `ada@example.org`.",
        ),
        Channel::Sms => (
            is_phone_number(provider, to),
            "The `to` must be a phone number in the international format (E.164) for an SMS integration.",
            "Use `+`, the country code and the number, without spaces, such as `+2250102030405`.",
        ),
        Channel::Push => (
            is_device_token(to),
            "The `to` must be a device token for a push integration.",
            "Use the token your app got from Apple, written as hexadecimal digits.",
        ),
        Channel::Chat => (
            is_webhook(to),
            "The `to` must be a webhook URL for a chat integration.",
            "Use the full address of the incoming webhook, such as `https://hooks.slack.com/services/...`.",
        ),
        Channel::InApp => (
            false,
            "The in-app inbox has no provider to test.",
            "Trigger a workflow with an in-app step instead.",
        ),
    };
    match fits {
        true => Ok(()),
        false => Err(ApiError::validation(message).hint(hint)),
    }
}

fn refusal(failure: Failure) -> ApiError {
    match failure {
        Failure::Fatal { message, .. } => ApiError::validation(message),
        Failure::Retry { message, .. } | Failure::Pause { message, .. } => {
            ApiError::internal(anyhow::anyhow!(message))
        }
    }
}

fn hide(value: Value, secrets: &[&str]) -> Value {
    match value {
        Value::String(text) => secrets
            .iter()
            .fold(text, |text, secret| text.replace(secret, HIDDEN))
            .into(),
        Value::Array(items) => items.into_iter().map(|item| hide(item, secrets)).collect(),
        Value::Object(fields) => fields
            .into_iter()
            .map(|(name, item)| (name, hide(item, secrets)))
            .collect(),
        other => other,
    }
}

fn secrets<'a>(credentials: &'a Credentials, channel: Channel, to: &'a str) -> Vec<&'a str> {
    let address = (channel == Channel::Chat).then_some(to);
    let mut found: Vec<&str> = credentials
        .iter()
        .filter(|(name, _)| !PUBLIC.contains(&name.as_str()))
        .map(|(_, value)| value.as_str())
        .chain(address)
        .filter(|value| value.len() >= SHORTEST_SECRET)
        .collect();
    found.sort_by_key(|value| std::cmp::Reverse(value.len()));
    found
}

async fn charge(tx: &mut Tx, principal: &Principal) -> Result<()> {
    let tenant = principal.tenant;
    lock_policy(tx, tenant).await?;
    let policy = load_policy(tx, tenant)
        .await?
        .filter(|policy| policy.state != "suspended")
        .ok_or_else(|| {
            ApiError::forbidden(
                "sending_not_approved",
                "Sending is paused for this organization. Contact your platform operator to resume it.",
            )
        })?;
    let this_minute: i32 = sqlx::query_scalar(
        "insert into sending_usage(org_id, minute, recipients)
         values ($1, date_trunc('minute', statement_timestamp()), 1)
         on conflict (org_id, minute) do update set recipients = sending_usage.recipients + 1
         returning recipients::int",
    )
    .bind(tenant.org_id)
    .fetch_one(&mut **tx)
    .await?;
    if this_minute > policy.per_minute_limit {
        return Err(ApiError::too_many(
            "rate_limit_exceeded",
            format!(
                "You have reached your limit of {} messages per minute.",
                policy.per_minute_limit
            ),
            u64::from(60 - Utc::now().second().min(59)),
        ));
    }
    if recipients_used(tx, tenant).await? > i64::from(policy.daily_limit) {
        return Err(ApiError::too_many(
            "daily_quota_exceeded",
            format!(
                "You have reached your daily allowance of {} recipients.",
                policy.daily_limit
            ),
            60,
        ));
    }
    Ok(())
}

impl Trial {
    async fn email(
        &self,
        app: &App,
        principal: &Principal,
        id: Uuid,
        integration: &Integration,
    ) -> Result<Value> {
        let from = integration
            .credentials
            .get("from")
            .filter(|from| !from.trim().is_empty())
            .ok_or_else(|| {
                ApiError::validation("This integration has no `from` address.").hint(
                    "Set it with `PATCH /integrations/{id}` and `{\"credentials\": {\"from\": \"hello@example.com\"}}`.",
                )
            })?;
        let request = json!({"from": from, "to": [self.to], "subject": TITLE, "text": TEXT});
        let prepared =
            flare_delivery::prepare(app, principal, vec![request], Submission::default()).await?;
        let mut tx = app.tenant(principal.tenant).await?;
        let accepted = flare_delivery::commit(app, &mut tx, principal, prepared).await?;
        let email = accepted.data.first().map(|accepted| accepted.id);
        let status: String = sqlx::query_scalar("select status from messages where id = $1")
            .bind(email)
            .fetch_one(&mut *tx)
            .await?;
        audit::record(&mut tx, principal, "integration.tested", &id.to_string()).await?;
        tx.commit().await?;
        app.mail_ready.notify_waiters();
        app.events_ready.notify_waiters();
        Ok(json!({"status": status, "email_id": email}))
    }

    async fn provider(
        &self,
        app: &App,
        principal: &Principal,
        id: Uuid,
        integration: &Integration,
    ) -> Result<Value> {
        let message = Message {
            to: vec![self.to.clone()],
            from: None,
            title: Some(TITLE.to_owned()),
            body: TEXT.to_owned(),
            data: json!({}),
        };
        providers::check(integration, &message).map_err(refusal)?;
        let call = providers::prepare(app, integration, &message, &self.to, Uuid::new_v4())
            .map_err(refusal)?;
        let mut tx = app.tenant(principal.tenant).await?;
        charge(&mut tx, principal).await?;
        audit::record(&mut tx, principal, "integration.tested", &id.to_string()).await?;
        tx.commit().await?;
        let attempt = providers::attempt(app, integration, call).await;
        let response = attempt.response.map(|response| {
            let secrets = secrets(&integration.credentials, integration.channel, &self.to);
            hide(response, &secrets)
        });
        Ok(match attempt.outcome {
            Ok(sent) => {
                json!({"status": "accepted", "message_id": sent["message_id"], "response": response})
            }
            Err(Failure::Fatal { code, message, .. } | Failure::Retry { code, message, .. }) => {
                let message = match code {
                    "outcome_unknown" => LOST.to_owned(),
                    _ => message,
                };
                json!({"status": "failed", "error": {"code": code, "message": message}, "response": response})
            }
            Err(failure) => return Err(refusal(failure)),
        })
    }

    pub async fn run(mut self, app: &App, principal: &Principal, id: Uuid) -> Result<Value> {
        self.to = self.to.trim().to_owned();
        within("to", &self.to, 1, 2048).map_err(ApiError::validation)?;
        let mut tx = app.tenant(principal.tenant).await?;
        let saved = Saved::find(&mut tx, id).await?;
        tx.commit().await?;
        let integration = Integration {
            id: saved.row.id,
            channel: saved.channel()?,
            credentials: saved.credentials(app, principal)?,
            identifier: saved.row.identifier,
            provider: saved.row.provider,
        };
        check_address(integration.channel, &integration.provider, &self.to)?;
        let result = match integration.channel {
            Channel::Email => self.email(app, principal, id, &integration).await?,
            _ => self.provider(app, principal, id, &integration).await?,
        };
        Ok(json!({
            "object": "integration_test",
            "integration_id": id,
            "provider": integration.provider,
            "channel": integration.channel,
            "status": result["status"],
            "message_id": result["message_id"],
            "email_id": result["email_id"],
            "response": result["response"],
            "error": result["error"],
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_that_can_be_right_reach_a_provider() {
        let token = "a1".repeat(32);
        for (channel, provider, to) in [
            (Channel::Sms, "twilio", "+2250102030405"),
            (Channel::Sms, "twilio", "+6834000"),
            (Channel::Sms, "twilio", "whatsapp:+2250102030405"),
            (Channel::Sms, "plivo", "2250102030405"),
            (Channel::Push, "apns", token.as_str()),
            (
                Channel::Chat,
                "slack",
                "https://hooks.slack.com/services/T1/B1/x",
            ),
            (Channel::Email, "smtp", "ada@example.org"),
        ] {
            assert!(check_address(channel, provider, to).is_ok(), "{to}");
        }
        for (channel, provider, to) in [
            (Channel::Sms, "twilio", "hello"),
            (Channel::Sms, "twilio", "2250102030405"),
            (Channel::Sms, "twilio", "+0102030405"),
            (Channel::Sms, "twilio", "+225 01 02 03 04 05"),
            (Channel::Sms, "plivo", "whatsapp:+2250102030405"),
            (Channel::Sms, "plivo", "+1234567890123456"),
            (Channel::Sms, "plivo", "+123456"),
            (Channel::Push, "apns", "hello"),
            (Channel::Push, "apns", "abc"),
            (Channel::Chat, "slack", "#general"),
            (Channel::Chat, "slack", "https://hooks.slack.com"),
            (Channel::Chat, "discord", "mailto:ada@example.org"),
            (Channel::Email, "smtp", "hello"),
            (Channel::InApp, "flare", "ada"),
        ] {
            let error = check_address(channel, provider, to).unwrap_err();
            assert!(error.hint.is_some(), "{to}");
        }
    }

    #[test]
    fn secrets_are_hidden_in_what_a_provider_answers() {
        let credentials = Credentials::from([
            ("token".to_owned(), "super-secret".to_owned()),
            ("from".to_owned(), "+22501020304".to_owned()),
            ("keyId".to_owned(), "ab".to_owned()),
        ]);
        let secrets = secrets(&credentials, Channel::Sms, "+22505060708");
        let answer = json!({"body": {"from": "+22501020304", "notes": ["about super-secret"]}, "status": 401});
        assert_eq!(
            hide(answer, &secrets),
            json!({"body": {"from": "+22501020304", "notes": ["about [REDACTED]"]}, "status": 401})
        );
    }
}

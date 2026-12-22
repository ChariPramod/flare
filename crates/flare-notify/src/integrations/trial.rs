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
        if Mailbox::parse(&self.to).is_err() {
            return Err(ApiError::validation(
                "The `to` must be one email address for an email integration.",
            ));
        }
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
            channel: saved.channel()?,
            credentials: saved.credentials(app, principal)?,
            identifier: saved.row.identifier,
            provider: saved.row.provider,
        };
        let result = match integration.channel {
            Channel::InApp => {
                return Err(
                    ApiError::validation("The in-app inbox has no provider to test.")
                        .hint("Trigger a workflow with an in-app step instead."),
                );
            }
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

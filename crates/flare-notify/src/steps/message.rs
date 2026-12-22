use super::{wants, wrong_step};
use crate::{
    execution::{Execution, Outcome},
    failure::Failure,
    integrations::{self, Integration},
    model::{Channel, Controls},
    providers::{self, Message},
    scope::Scope,
};
use flare_core::{App, Tenant, db::Tx};
use serde_json::{Value, json};

pub struct Delivery {
    pub integration: Integration,
    pub message: Message,
}

pub enum Plan {
    Settle(Outcome),
    Send(Box<Delivery>),
}

fn listed(value: &Value) -> Vec<String> {
    match value {
        Value::String(text) if !text.is_empty() => vec![text.clone()],
        Value::Array(items) => items.iter().flat_map(listed).collect(),
        _ => Vec::new(),
    }
}

fn recipients(
    channel: Channel,
    controls: &Controls,
    integration: &Integration,
    scope: &Scope,
) -> Vec<String> {
    let own = |field: &str| {
        scope
            .read(&format!("subscriber.data.{}.{field}", integration.provider))
            .map(listed)
            .filter(|found| !found.is_empty())
    };
    let given = |field: &str| {
        controls
            .get(field)
            .map(listed)
            .filter(|found| !found.is_empty())
    };
    match channel {
        Channel::Sms => given("to").or_else(|| scope.read("subscriber.phone").map(listed)),
        Channel::Push => given("deviceTokens").or_else(|| own("deviceTokens")),
        Channel::Chat => given("webhookUrl")
            .or_else(|| own("webhookUrl"))
            .or_else(|| Some(listed(&json!(integration.credentials.get("webhookUrl")?)))),
        Channel::Email | Channel::InApp => None,
    }
    .unwrap_or_default()
}

fn no_address(channel: Channel) -> &'static str {
    match channel {
        Channel::Sms => "no_phone_number",
        Channel::Push => "no_device_token",
        _ => "no_chat_address",
    }
}

pub async fn plan(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    channel: Channel,
    controls: &Controls,
    scope: &Scope,
) -> Result<Plan, Failure> {
    let body = wants(controls, "body")
        .or_else(|| wants(controls, "content"))
        .ok_or_else(|| wrong_step("This step needs a `body`."))?;
    let integration = integrations::pick(app, tx, tenant, channel, scope)
        .await?
        .ok_or_else(|| {
            Failure::fatal(
                "integration_missing",
                format!(
                    "This environment has no active {} integration for this message.",
                    channel.as_str()
                ),
            )
        })?;
    let to = recipients(channel, controls, &integration, scope);
    if to.is_empty() {
        return Ok(Plan::Settle(Outcome::skip(no_address(channel))));
    }
    let message = Message {
        to,
        from: wants(controls, "from"),
        title: wants(controls, "subject").or_else(|| wants(controls, "title")),
        body,
        data: controls.get("data").cloned().unwrap_or(json!({})),
    };
    providers::check(&integration, &message)?;
    Ok(Plan::Send(Box::new(Delivery {
        integration,
        message,
    })))
}

pub async fn send(
    app: &App,
    execution: &Execution,
    delivery: &Delivery,
) -> Result<Outcome, Failure> {
    let output =
        providers::send(app, execution.id, &delivery.integration, &delivery.message).await?;
    Ok(Outcome::done(output))
}

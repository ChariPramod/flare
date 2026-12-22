use crate::{
    content::{BASE_LOCALE, RESERVED, dictionary},
    engine::{is_skipped, render},
    execution::Outcome,
    failure::Failure,
    model::{Channel, ContextKeys, Controls, Step, StepKind, Workflow, check_context},
    people::Person,
    preferences::{Saved, resolve},
    scope::Scope,
    steps::{delay, digest, email, http, in_app, message, throttle, window_end},
    subscribers,
    trigger::check_payload,
    workflows,
};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Body, Principal, Result, Tenant, auth::Action, db::Tx};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub fn router() -> Router<App> {
    Router::new()
        .route("/workflows/{id}/simulate", post(simulate))
        .route("/workflows/signing-secret", get(signing_secret))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    subscriber_id: Option<String>,
    subscriber: Option<Person>,
    #[serde(default)]
    payload: Map<String, Value>,
    #[serde(default)]
    overrides: Map<String, Value>,
    #[serde(default)]
    context: ContextKeys,
    #[serde(default)]
    steps: BTreeMap<String, Value>,
    at: Option<DateTime<Utc>>,
}

struct World<'a> {
    app: &'a App,
    tenant: Tenant,
    workflow: &'a Workflow,
    preferences: Saved,
    overrides: Map<String, Value>,
    assumed: BTreeMap<String, Value>,
    scope: Scope,
    now: DateTime<Utc>,
}

struct Preview {
    status: &'static str,
    reason: Option<Value>,
    content: Option<Value>,
}

impl Preview {
    fn new(status: &'static str, content: Value) -> Self {
        Self {
            status,
            reason: None,
            content: Some(content),
        }
    }

    fn skipped(reason: Value) -> Self {
        Self {
            status: "skipped",
            reason: Some(reason),
            content: None,
        }
    }
}

fn explain(reason: &str) -> Value {
    let message = match reason {
        "no_email_address" => "The subscriber has no email address, and the step has no `to`.",
        "no_phone_number" => "The subscriber has no phone number, and the step has no `to`.",
        "no_device_token" => "The subscriber has no device token for this provider.",
        "no_chat_address" => {
            "Neither the step, the subscriber nor the integration has a webhook address."
        }
        "condition" => "The `skip` condition of the step is true.",
        _ => "The step does nothing for this subscriber.",
    };
    json!({"code": reason, "message": message})
}

fn settled(outcome: &Outcome) -> Preview {
    match outcome {
        Outcome::Skip { output } => {
            Preview::skipped(explain(output["reason"].as_str().unwrap_or_default()))
        }
        _ => Preview::new("would_run", Value::Null),
    }
}

impl World<'_> {
    async fn visit(&mut self, tx: &mut Tx, step: &Step) -> Result<Preview, Failure> {
        if is_skipped(step, &self.scope)? {
            return Ok(Preview::skipped(explain("condition")));
        }
        if let Some(channel) = step.kind.channel() {
            let choice = resolve(self.workflow, &self.preferences, channel);
            if !choice.enabled {
                let message = format!("The {} channel is off ({}).", channel.as_str(), choice.why);
                return Ok(Preview::skipped(
                    json!({"code": "preference", "message": message}),
                ));
            }
        }
        let controls = render(step, &self.overrides, &self.scope)?;
        match step.kind {
            StepKind::Email => self.email(tx, &controls).await,
            StepKind::Sms | StepKind::Push | StepKind::Chat => {
                let channel = step.kind.channel().unwrap_or(Channel::Chat);
                self.message(tx, channel, &controls).await
            }
            StepKind::InApp => Ok(Preview::new("would_send", json!(in_app::read(&controls)?))),
            StepKind::HttpRequest => self.request(step, &controls),
            StepKind::Delay => {
                let until = delay::resumes_at(&controls, &self.scope, self.now)?;
                self.now = self.now.max(until);
                Ok(Preview::new("would_wait", json!({"resumes_at": until})))
            }
            StepKind::Digest => self.digest(step, &controls),
            StepKind::Throttle => {
                let threshold = throttle::threshold(&controls)?;
                let ends_at = window_end(&controls, self.now)?;
                Ok(Preview::new(
                    "would_run",
                    json!({"threshold": threshold, "window_ends_at": ends_at}),
                ))
            }
        }
    }

    async fn email(&self, tx: &mut Tx, controls: &Controls) -> Result<Preview, Failure> {
        let id = &self.workflow.workflow_id;
        let plan = email::plan(self.app, tx, self.tenant, id, controls, &self.scope).await?;
        Ok(match plan {
            email::Plan::Settle(outcome) => settled(&outcome),
            email::Plan::Send(request, _) => {
                flare_delivery::check_sender(self.app, tx, self.tenant, &request)
                    .await
                    .map_err(Failure::of_sending)?;
                Preview::new("would_send", request)
            }
        })
    }

    async fn message(
        &self,
        tx: &mut Tx,
        channel: Channel,
        controls: &Controls,
    ) -> Result<Preview, Failure> {
        let plan = message::plan(self.app, tx, self.tenant, channel, controls, &self.scope).await?;
        Ok(match plan {
            message::Plan::Settle(outcome) => settled(&outcome),
            message::Plan::Send(delivery) => {
                let recipients = delivery.message.to.len();
                let to = match channel {
                    Channel::Sms => json!(delivery.message.to),
                    _ => Value::Null,
                };
                Preview::new(
                    "would_send",
                    json!({
                        "provider": delivery.integration.provider,
                        "integration": delivery.integration.identifier,
                        "recipients": recipients,
                        "to": to,
                        "title": delivery.message.title,
                        "body": delivery.message.body,
                        "data": delivery.message.data,
                    }),
                )
            }
        })
    }

    fn request(&mut self, step: &Step, controls: &Controls) -> Result<Preview, Failure> {
        let call = http::plan(controls)?;
        let headers: Map<String, Value> = call
            .headers
            .iter()
            .map(|(name, value)| {
                (
                    name.to_string(),
                    json!(String::from_utf8_lossy(value.as_bytes())),
                )
            })
            .collect();
        let answer = self
            .assumed
            .remove(&step.step_id)
            .unwrap_or(json!({"status": 200, "body": {}}));
        self.scope.add_step(&step.step_id, answer.clone());
        Ok(Preview::new(
            "would_send",
            json!({"method": call.method.as_str(), "url": call.url.as_str(), "headers": headers, "body": call.body, "assumed_answer": answer}),
        ))
    }

    fn digest(&mut self, step: &Step, controls: &Controls) -> Result<Preview, Failure> {
        digest::check(controls)?;
        let until = window_end(controls, self.now)?;
        let mut payload = self.scope.0["payload"].clone();
        if let Some(fields) = payload.as_object_mut() {
            fields.remove(RESERVED);
        }
        let event = json!({"id": "simulation", "time": self.now, "payload": payload});
        let output = digest::describe(vec![event], 1);
        self.scope.add_digest(&step.step_id, &output);
        self.now = until;
        Ok(Preview::new(
            "would_wait",
            json!({"resumes_at": until, "digest": output}),
        ))
    }
}

fn describe(step: &Step, outcome: Result<Preview, Failure>) -> Value {
    let mut body = json!({
        "id": step.step_id, "name": step.name, "type": step.kind, "reason": null, "content": null, "error": null,
    });
    match outcome {
        Ok(preview) => {
            body["status"] = json!(preview.status);
            body["reason"] = json!(preview.reason);
            body["content"] = json!(preview.content);
        }
        Err(failure) => {
            body["status"] = json!("would_fail");
            body["error"] = describe_failure(failure);
        }
    }
    body
}

fn describe_failure(failure: Failure) -> Value {
    match failure {
        Failure::Fatal {
            code,
            message,
            output,
        }
        | Failure::Retry {
            code,
            message,
            output,
        } => {
            let details = output.unwrap_or_default();
            json!({
                "code": code, "message": message,
                "field": details["render_error"]["field"], "variable": details["render_error"]["variable"],
            })
        }
        Failure::Pause { message, .. } => json!({"code": "paused", "message": message}),
    }
}

fn unprocessable(mut error: ApiError) -> ApiError {
    if error.status == StatusCode::BAD_REQUEST {
        error.status = StatusCode::UNPROCESSABLE_ENTITY;
    }
    error
}

async fn simulate(
    State(app): State<App>,
    principal: Principal,
    Path(id): Path<String>,
    Body(input): Body<Input>,
) -> Result<Json<Value>> {
    let tenant = principal.tenant;
    check_context(&input.context).map_err(ApiError::validation)?;
    let mut tx = app.tenant(tenant).await?;
    let current = workflows::current(&mut tx, &id).await?;
    let (profile, preferences) = match (input.subscriber_id, input.subscriber) {
        (Some(id), None) => {
            let found = subscribers::find(&mut tx, &id).await?;
            (found.profile, found.preferences.0)
        }
        (None, Some(person)) => (
            serde_json::to_value(person.profile()?.complete())?,
            Saved::new(),
        ),
        _ => {
            return Err(ApiError::validation(
                "Send either `subscriber_id` or `subscriber`.",
            )
            .hint("`subscriber` is a sample profile such as {\"subscriber_id\": \"ada\", \"email\": \"ada@example.com\"}. It is not saved."));
        }
    };
    let workflow = &current.definition;
    let mut payload = input.payload;
    payload.remove(RESERVED);
    check_payload(workflow, &payload).map_err(unprocessable)?;
    let locale = profile["locale"].as_str().unwrap_or(BASE_LOCALE);
    if let Some(entries) = dictionary(&mut tx, &id, &current.dependencies, locale).await? {
        payload.insert(RESERVED.into(), Value::Object(entries));
    }
    let locale = locale.to_owned();
    let subscriber_id = profile["subscriberId"].clone();
    let mut world = World {
        app: &app,
        tenant,
        workflow,
        preferences,
        overrides: input.overrides,
        assumed: input.steps,
        scope: Scope::new(workflow, profile, &payload, &input.context),
        now: input.at.unwrap_or_else(Utc::now),
    };
    let mut steps = Vec::with_capacity(workflow.steps.len());
    for step in &workflow.steps {
        let outcome = world.visit(&mut tx, step).await;
        let answered = matches!(step.kind, StepKind::HttpRequest | StepKind::Digest);
        if !answered || outcome.is_err() {
            let state = match step.kind {
                StepKind::HttpRequest => json!({"status": null, "body": null}),
                StepKind::InApp => json!({"read": false, "archived": false}),
                _ => json!({"status": if outcome.is_ok() { "completed" } else { "failed" }}),
            };
            let assumed = world.assumed.remove(&step.step_id).unwrap_or(state);
            world.scope.add_step(&step.step_id, assumed);
        }
        steps.push(describe(step, outcome));
    }
    Ok(Json(json!({
        "object": "workflow_simulation",
        "workflow_id": id,
        "active": workflow.active,
        "subscriber_id": subscriber_id,
        "locale": locale,
        "steps": steps,
    })))
}

async fn signing_secret(State(app): State<App>, principal: Principal) -> Result<Json<Value>> {
    principal.require(Action::ManageIntegrations)?;
    let secret = http::signing_secret(&app, principal.tenant.environment_id);
    Ok(Json(
        json!({"object": "workflow_signing_secret", "secret": secret}),
    ))
}

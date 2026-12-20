use crate::{
    actions::Changes,
    checks::{self, Template},
    contacts::{self, Contact},
    email,
    events::MAX_PAYLOAD,
    failure::Failure,
    graph::{Branch, Graph},
    run::no_email_facts,
    schema::{FieldType, Schema, check_text},
    scope::Scope,
    settings::Settings,
    step::{Action, EmailConfig, Step, Subscription, WaitConfig},
    store,
};
use axum::{Json, Router, extract::State, routing::post};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{ApiError, App, Body, Id, Principal, Result, db::Tx};
use flare_delivery::submit::render_parts;
use flare_mail::address::Mailbox;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

const SAMPLE_ADDRESS: &str = "contact@example.com";
const MAX_CONTENT: usize = 20 * 1024 * 1024;

pub fn router() -> Router<App> {
    Router::new().route("/automations/{id}/simulate", post(simulate))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    #[serde(default)]
    payload: Map<String, Value>,
    contact_id: Option<Uuid>,
    email: Option<String>,
    contact: Option<ContactInput>,
    #[serde(default)]
    events: BTreeMap<String, Value>,
    #[serde(default)]
    steps: BTreeMap<String, Map<String, Value>>,
    at: Option<DateTime<Utc>>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ContactInput {
    first_name: Option<String>,
    last_name: Option<String>,
    unsubscribed: Option<bool>,
    #[serde(default)]
    properties: Map<String, Value>,
}

struct World {
    graph: Graph,
    settings: Settings,
    contact: Contact,
    fallbacks: Map<String, Value>,
    types: HashMap<String, FieldType>,
    templates: HashMap<String, Template>,
    topics: HashMap<Uuid, bool>,
    suppressed: bool,
    preferences_url: String,
    event: Value,
    wait_events: BTreeMap<String, Value>,
    facts: BTreeMap<String, Value>,
    events: BTreeMap<String, Value>,
    assumed: BTreeMap<String, Map<String, Value>>,
    at: DateTime<Utc>,
    emails: Vec<Value>,
    rendered: usize,
}

struct Visit {
    branch: Branch,
    skipped: bool,
    output: Value,
}

impl Visit {
    fn done(output: Value) -> Self {
        Self {
            branch: Branch::Default,
            skipped: false,
            output,
        }
    }
}

impl Input {
    fn check(&self) -> Result<()> {
        check_text("payload", &self.payload, MAX_PAYLOAD)?;
        check_text("contact", &self.contact, MAX_PAYLOAD)?;
        check_text("events", &self.events, MAX_PAYLOAD)?;
        check_text("steps", &self.steps, MAX_PAYLOAD)
    }
}

async fn sample_contact(tx: &mut Tx, input: &Input) -> Result<Contact> {
    let mut contact = match (input.contact_id, &input.email) {
        (Some(_), Some(_)) => {
            return Err(ApiError::validation(
                "Provide either `contact_id` or `email`, and not both.",
            ));
        }
        (Some(id), None) => contacts::load(tx, id)
            .await?
            .ok_or_else(|| ApiError::not_found("Contact"))?,
        (None, email) => {
            let email = Mailbox::parse(email.as_deref().unwrap_or(SAMPLE_ADDRESS))
                .map_err(|error| ApiError::validation(format!("Invalid `email` field. {error}")))?
                .address;
            contacts::load_by_email(tx, &email)
                .await?
                .unwrap_or_else(|| Contact::sample(&email))
        }
    };
    if let Some(changes) = &input.contact {
        if let Some(name) = &changes.first_name {
            contact.first_name.clone_from(name);
        }
        if let Some(name) = &changes.last_name {
            contact.last_name.clone_from(name);
        }
        contact.unsubscribed = changes.unsubscribed.unwrap_or(contact.unsubscribed);
        merge(&mut contact.properties, &changes.properties);
    }
    Ok(contact)
}

fn merge(target: &mut Value, changes: &Map<String, Value>) {
    if let Some(fields) = target.as_object_mut() {
        fields.extend(changes.clone());
    }
}

async fn simulate(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(mut input): Body<Input>,
) -> Result<Json<Value>> {
    input.check()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let automation = store::find(&mut tx, id).await?;
    let graph = automation.graph()?;
    let event = graph.trigger().map_or("", |(_, name)| name);
    let schema: Option<Value> = sqlx::query_scalar(
        "select schema from event_definitions where name = $1 and schema is not null",
    )
    .bind(event)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(schema) = schema {
        Schema::deserialize(schema)?.coerce(event, &mut input.payload)?;
    }
    let contact = sample_contact(&mut tx, &input).await?;
    let mut templates = HashMap::new();
    let mut loaded = 0;
    for step in &graph.steps {
        if let Action::SendEmail(config) = &step.action
            && let Some(template) = checks::load_template(&mut tx, &config.template).await?
        {
            loaded += template.html.len() + template.text_body.as_ref().map_or(0, String::len);
            if loaded > MAX_CONTENT {
                return Err(ApiError::validation(format!(
                    "The templates of this automation total more than {} MiB, which is too large to simulate.",
                    MAX_CONTENT / 1024 / 1024
                )));
            }
            templates.insert(step.key.clone(), template);
        }
    }
    let topics: Vec<(Uuid, bool)> = sqlx::query_as(
        "select t.id, coalesce(p.enabled, t.default_opt_in) from audience_topics t
         left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = $1",
    )
    .bind(contact.id)
    .fetch_all(&mut *tx)
    .await?;
    let suppressed: bool =
        sqlx::query_scalar("select exists(select 1 from suppressions where address = $1)")
            .bind(&contact.email)
            .fetch_one(&mut *tx)
            .await?;
    let world = World {
        settings: automation.settings()?,
        fallbacks: contacts::fallbacks(&mut tx).await?,
        types: checks::property_types(&mut tx).await?,
        templates,
        topics: topics.into_iter().collect(),
        suppressed,
        preferences_url: email::Links::new(&app, principal.tenant, contact.id).page,
        contact,
        graph,
        event: Value::Object(input.payload),
        wait_events: BTreeMap::new(),
        facts: BTreeMap::new(),
        events: input.events,
        assumed: input.steps,
        at: input.at.unwrap_or_else(Utc::now),
        emails: Vec::new(),
        rendered: 0,
    };
    tx.commit().await?;
    Ok(Json(world.walk()))
}

impl World {
    fn scope(&self) -> Scope {
        Scope {
            contact: self.contact.describe(&self.fallbacks),
            event: self.event.clone(),
            wait_events: self.wait_events.clone(),
            steps: self.facts.clone(),
        }
    }

    fn walk(mut self) -> Value {
        let mut visited = Vec::new();
        let mut status = "completed";
        let mut reason = None;
        let mut next = self.graph.first_step().map(str::to_owned);
        while let Some(step) = next.take().and_then(|key| self.graph.step(&key).cloned()) {
            let started = self.at;
            let mut entry =
                json!({"key": step.key, "type": step.action.kind(), "started_at": started});
            if self.contact.deleted_at.is_some() && step.action.needs_contact() {
                entry["status"] = "skipped".into();
                (status, reason) = ("skipped", Some("contact_deleted"));
                visited.push(entry);
                break;
            }
            match self.visit(&step) {
                Ok(visit) => {
                    entry["status"] = if visit.skipped {
                        "skipped"
                    } else {
                        "completed"
                    }
                    .into();
                    entry["output"] = visit.output;
                    next = self.graph.next(&step.key, visit.branch).map(str::to_owned);
                    entry["next"] = json!(next);
                }
                Err(Failure::Fatal { code, message } | Failure::Retry { code, message }) => {
                    entry["status"] = "failed".into();
                    entry["error"] = json!({"code": code, "message": message});
                    (status, reason) = ("failed", Some(code));
                }
                Err(Failure::Pause { message, .. }) => {
                    entry["status"] = "waiting".into();
                    entry["error"] = json!({"code": "paused", "message": message});
                }
            }
            entry["completed_at"] = json!(self.at);
            visited.push(entry);
        }
        json!({
            "object": "automation_simulation",
            "status": status,
            "status_reason": reason,
            "steps": visited,
            "emails": self.emails,
        })
    }

    fn visit(&mut self, step: &Step) -> Result<Visit, Failure> {
        step.action.check_condition()?;
        let scope = self.scope();
        match &step.action {
            Action::Trigger(_) => Ok(Visit::done(Value::Null)),
            Action::Condition(condition) => {
                let met = condition.matches(&scope, &scope);
                Ok(Visit {
                    branch: if met {
                        Branch::ConditionMet
                    } else {
                        Branch::ConditionNotMet
                    },
                    ..Visit::done(json!({"condition_met": met}))
                })
            }
            Action::Delay(config) => {
                self.pass(crate::duration::parse(&config.duration).unwrap_or(0));
                Ok(Visit::done(Value::Null))
            }
            Action::WaitForEvent(config) => Ok(self.wait(config, &scope)),
            Action::SendEmail(config) => self.send(step, config, &scope),
            Action::AddToSegment(config) => {
                Ok(Visit::done(json!({"segment_id": config.segment_id})))
            }
            Action::ContactUpdate(config) => {
                let changes = Changes::resolve(config, &self.types, &scope)?;
                let output =
                    json!({"changed": changes.fields(&self.contact), "missing": changes.missing});
                merge(&mut self.contact.properties, &changes.properties);
                let contact = &mut self.contact;
                contact.first_name = changes
                    .first_name
                    .unwrap_or_else(|| contact.first_name.clone());
                contact.last_name = changes
                    .last_name
                    .unwrap_or_else(|| contact.last_name.clone());
                contact.unsubscribed = changes.unsubscribed.unwrap_or(contact.unsubscribed);
                Ok(Visit::done(output))
            }
            Action::ContactDelete(_) => {
                self.contact.deleted_at = Some(self.at);
                Ok(Visit::done(Value::Null))
            }
            Action::SkipRepeats(_) => Ok(Visit::done(Value::Null)),
            Action::TopicUpdate(config) => {
                let subscribed = config.subscription == Subscription::OptIn;
                let before = self.topics.insert(config.topic_id, subscribed);
                Ok(Visit::done(json!({
                    "topic_id": config.topic_id,
                    "subscription": config.subscription,
                    "changed": before != Some(subscribed),
                })))
            }
            Action::Webhook(_) => {
                let mut answer = json!({"status": 200, "response": null});
                if let Some(assumed) = self.assumed.get(&step.key) {
                    merge(&mut answer, assumed);
                }
                self.facts.insert(step.key.clone(), answer.clone());
                Ok(Visit::done(answer))
            }
        }
    }

    fn pass(&mut self, seconds: i64) {
        self.at += TimeDelta::seconds(seconds);
    }

    fn wait(&mut self, config: &WaitConfig, scope: &Scope) -> Visit {
        let arrived = self.events.get(&config.event_name).filter(|data| {
            let incoming = Scope {
                contact: scope.contact.clone(),
                event: (*data).clone(),
                ..Scope::default()
            };
            config
                .filter_rule
                .as_ref()
                .is_none_or(|rule| rule.matches(&incoming, scope))
        });
        let received = arrived.is_some();
        let branch = match arrived {
            Some(data) => {
                self.wait_events
                    .insert(config.event_name.clone(), data.clone());
                Branch::EventReceived
            }
            None => {
                self.pass(config.timeout_seconds());
                Branch::Timeout
            }
        };
        Visit {
            branch,
            ..Visit::done(json!({"event_name": config.event_name, "received": received}))
        }
    }

    fn send(&mut self, step: &Step, config: &EmailConfig, scope: &Scope) -> Result<Visit, Failure> {
        let subscribed = config
            .topic_id
            .is_none_or(|topic| self.topics.get(&topic) == Some(&true));
        let refusal = match (self.contact.unsubscribed, subscribed, self.suppressed) {
            (true, _, _) => Some("unsubscribed"),
            (_, false, _) => Some("topic_unsubscribed"),
            (_, _, true) => Some("suppressed"),
            _ => None,
        };
        let mut facts = no_email_facts();
        if let Some(reason) = refusal {
            self.facts.insert(step.key.clone(), facts);
            return Ok(Visit {
                skipped: true,
                ..Visit::done(json!({"skipped": true, "reason": reason}))
            });
        }
        let quiet = self.settings.quiet_hours.as_ref();
        self.at = quiet
            .and_then(|quiet| quiet.ends_at(self.at))
            .unwrap_or(self.at);
        let template = self.templates.get(&step.key).ok_or_else(|| {
            Failure::fatal(
                "template_not_found",
                "The template does not exist or is not published.",
            )
        })?;
        let variables = email::variables(
            template,
            config,
            &self.contact,
            &self.fallbacks,
            scope,
            &self.preferences_url,
        )?;
        let (subject, html, text) = render_parts(
            &template.subject,
            &template.html,
            template.text_body.as_deref(),
            &variables,
        )
        .map_err(Failure::of_sending)?;
        self.rendered += html.len() + text.as_ref().map_or(0, String::len);
        if self.rendered > MAX_CONTENT {
            return Err(Failure::fatal(
                "simulation_too_large",
                format!(
                    "The simulated emails total more than {} MiB.",
                    MAX_CONTENT / 1024 / 1024
                ),
            ));
        }
        let subject = email::subject(config, &variables)?.unwrap_or(subject);
        self.emails.push(json!({
            "step": step.key,
            "at": self.at,
            "from": email::sender(config, template),
            "to": self.contact.email,
            "reply_to": email::reply_to(config, template),
            "subject": subject,
            "html": html,
            "text": text,
            "template": {"id": template.id, "version": template.version},
        }));
        facts["sent"] = true.into();
        facts["delivered"] = true.into();
        if let Some(assumed) = self.assumed.get(&step.key) {
            merge(&mut facts, assumed);
        }
        self.facts.insert(step.key.clone(), facts);
        Ok(Visit::done(json!({"to": self.contact.email})))
    }
}

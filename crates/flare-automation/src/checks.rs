use crate::{
    flare_format::{Pin, Pins},
    graph::{Graph, Known, step_error},
    schema::{FieldType, Schema},
    step::{Action, EmailConfig, TemplateConfig},
};
use flare_core::{ApiError, App, Principal, Result, config::DeliveryMode, db::Tx};
use flare_delivery::EnvironmentSettings;
use flare_mail::address::Mailbox;
use serde::Deserialize;
use serde_json::{Map, Value};
use std::collections::HashMap;
use uuid::Uuid;

pub const UNSUBSCRIBE_VARIABLES: [&str; 2] = ["FLARE_UNSUBSCRIBE_URL", "RESEND_UNSUBSCRIBE_URL"];
const CONTACT_VARIABLES: [&str; 5] = ["email", "first_name", "last_name", "contact", "event"];

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Template {
    pub id: Uuid,
    pub version: i32,
    pub subject: String,
    pub html: String,
    pub text_body: Option<String>,
    pub variables: Value,
    pub sender: Option<String>,
    pub reply_to: Vec<String>,
}

impl Template {
    pub fn defaults(&self) -> Map<String, Value> {
        self.variables.as_object().cloned().unwrap_or_default()
    }

    pub fn links_to_preferences(&self) -> bool {
        let body = [Some(&self.html), self.text_body.as_ref()];
        body.into_iter()
            .flatten()
            .any(|body| UNSUBSCRIBE_VARIABLES.iter().any(|name| body.contains(name)))
    }
}

pub async fn load_template(tx: &mut Tx, config: &TemplateConfig) -> sqlx::Result<Option<Template>> {
    sqlx::query_as(
        "select t.id, v.version, v.subject, v.html, v.text_body, v.variables, v.sender, v.reply_to
         from email_templates t
         join template_versions v on v.template_id = t.id and v.org_id = t.org_id
            and v.environment_id = t.environment_id and v.version = coalesce($2, t.current_version)
         where (t.id::text = $1 or t.identifier = $1) and not t.archived",
    )
    .bind(&config.id)
    .bind(config.version)
    .fetch_optional(&mut **tx)
    .await
}

pub async fn property_types(tx: &mut Tx) -> Result<HashMap<String, FieldType>> {
    let rows: Vec<(String, String)> = sqlx::query_as("select name, type from contact_properties")
        .fetch_all(&mut **tx)
        .await?;
    rows.into_iter()
        .map(|(name, kind)| Ok((name, FieldType::deserialize(Value::from(kind))?)))
        .collect()
}

async fn load_known(tx: &mut Tx) -> Result<Known> {
    let schemas: Vec<(String, Value)> =
        sqlx::query_as("select name, schema from event_definitions where schema is not null")
            .fetch_all(&mut **tx)
            .await?;
    Ok(Known {
        properties: property_types(tx).await?,
        schemas: schemas
            .into_iter()
            .map(|(name, schema)| Ok((name, Schema::deserialize(schema)?)))
            .collect::<Result<_>>()?,
    })
}

pub async fn webhook_urls(app: &App, graph: &Graph) -> Result<()> {
    for step in &graph.steps {
        if let Action::Webhook(config) = &step.action {
            app.http
                .check(&config.url)
                .await
                .map_err(|error| step_error(&step.key, format!("{error:#}.")))?;
        }
    }
    Ok(())
}

pub async fn resources(tx: &mut Tx, graph: &Graph) -> Result<Pins> {
    graph.check_references(&load_known(tx).await?)?;
    let mut pins = Pins::new();
    for step in &graph.steps {
        match &step.action {
            Action::SendEmail(config) => {
                let template = load_template(tx, &config.template).await?.ok_or_else(|| {
                    step_error(
                        &step.key,
                        format!(
                            "the template \"{}\" does not exist or is not published.",
                            config.template.id
                        ),
                    )
                })?;
                let pin = Pin {
                    template_id: template.id,
                    version: template.version,
                    sender: template.sender,
                };
                pins.insert(step.key.clone(), pin);
                if let Some(id) = config.topic_id {
                    check_topic(tx, &step.key, id).await?;
                }
            }
            Action::TopicUpdate(config) => check_topic(tx, &step.key, config.topic_id).await?,
            Action::AddToSegment(config) => {
                check_segment(tx, &step.key, config.segment_id).await?;
            }
            _ => {}
        }
    }
    Ok(pins)
}

async fn check_topic(tx: &mut Tx, key: &str, id: Uuid) -> Result<()> {
    let known: bool =
        sqlx::query_scalar("select exists(select 1 from audience_topics where id = $1)")
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    known
        .then_some(())
        .ok_or_else(|| step_error(key, format!("the topic \"{id}\" does not exist.")))
}

async fn check_segment(tx: &mut Tx, key: &str, id: Uuid) -> Result<()> {
    let (known, by_rule): (bool, bool) = sqlx::query_as(
        "select exists(select 1 from contact_lists where id = $1),
            exists(select 1 from audience_segments where id = $1)",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    if known {
        return Ok(());
    }
    let error = step_error(key, format!("the segment \"{id}\" does not exist."));
    Err(if by_rule {
        error.hint("This id belongs to a rule-based segment, which contacts join by matching its rules. Use a segment with fixed members.")
    } else {
        error
    })
}

pub async fn ready(app: &App, tx: &mut Tx, principal: &Principal, graph: &Graph) -> Result<()> {
    let settings = EnvironmentSettings::load(app, tx, principal.tenant).await?;
    let captured = settings.delivery_mode == DeliveryMode::Capture;
    let properties = property_types(tx).await?;
    for step in &graph.steps {
        if let Action::SendEmail(config) = &step.action {
            check_email(tx, principal, config, &properties, captured)
                .await
                .map_err(|mut error| {
                    if !error.is_internal() {
                        error.message = format!("Step \"{}\": {}", step.key, error.message);
                    }
                    error
                })?;
        }
    }
    Ok(())
}

async fn check_email(
    tx: &mut Tx,
    principal: &Principal,
    config: &EmailConfig,
    properties: &HashMap<String, FieldType>,
    captured: bool,
) -> Result<()> {
    let template = load_template(tx, &config.template)
        .await?
        .ok_or_else(|| ApiError::validation("the template is no longer published."))?;
    let from = config
        .from
        .as_deref()
        .or(template.sender.as_deref())
        .ok_or_else(|| {
            ApiError::validation("set a `from` address here or a default one on the template.")
        })?;
    let sender = Mailbox::parse(from).map_err(|error| ApiError::validation(error.to_string()))?;
    let domain: Option<(Uuid, bool)> =
        sqlx::query_as("select id, status = 'verified' and sending from domains where name = $1")
            .bind(sender.domain())
            .fetch_optional(&mut **tx)
            .await?;
    match domain {
        Some((id, verified)) if verified || captured => principal.require_send(id)?,
        None if captured => principal.require_send(Uuid::nil())?,
        _ => {
            return Err(ApiError::validation(format!(
                "the `{}` domain is not verified.",
                sender.domain()
            )));
        }
    }
    let missing = template.defaults().into_iter().find(|(name, default)| {
        default.is_null()
            && !config.template.bindings().any(|(bound, _)| bound == name)
            && !CONTACT_VARIABLES.contains(&name.as_str())
            && !UNSUBSCRIBE_VARIABLES.contains(&name.as_str())
            && !properties.contains_key(name)
    });
    match missing {
        Some((name, _)) => Err(ApiError::validation(format!(
            "the template variable \"{name}\" has no fallback. Set it in `template.variables`."
        ))),
        None => Ok(()),
    }
}

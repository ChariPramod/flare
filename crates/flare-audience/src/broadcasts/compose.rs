use super::model::Broadcast;
use crate::{
    properties::Definitions,
    token::{Identity, page_url},
};
use anyhow::Context;
use chrono::Utc;
use flare_core::{App, Principal, Result, Role, Tenant, auth::Actor, db::Tx};
use flare_delivery::{Campaign, Prepared, Submission, prepare, submit::render_parts};
use regex::Regex;
use serde_json::{Map, Value, json};
use std::{
    borrow::Cow,
    sync::{Arc, LazyLock},
};
use tokio::task::spawn_blocking;
use uuid::Uuid;

static BODY: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<body(?:\s[^>]*)?>").expect("valid pattern"));

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Person {
    pub contact_id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub properties: Value,
    pub variant: Option<i16>,
}

pub struct Composer {
    broadcast: Broadcast,
    defaults: Map<String, Value>,
    fallbacks: Map<String, Value>,
}

pub struct Email {
    pub subject: String,
    pub html: Option<String>,
    pub text: Option<String>,
}

pub fn engine_principal(tenant: Tenant) -> Principal {
    Principal {
        tenant,
        actor: Actor::Session {
            user_id: Uuid::nil(),
            session_id: Uuid::nil(),
        },
        role: Role::Owner,
        sending_only: false,
        domain_id: None,
        can_manage_keys: false,
        allow_publish: false,
        production: false,
    }
}

pub fn unsubscribe_headers(url: &str) -> Value {
    json!({
        "List-Unsubscribe": format!("<{url}>"),
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    })
}

fn with_preview(html: &str, preview: &str) -> String {
    let preview = preview
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let hidden = format!(
        "<div style=\"display:none;max-height:0;overflow:hidden;mso-hide:all\">{preview}</div>"
    );
    let at = BODY.find(html).map_or(0, |tag| tag.end());
    format!("{}{hidden}{}", &html[..at], &html[at..])
}

pub fn recipient_values<'a>(
    defaults: &Map<String, Value>,
    fallbacks: impl IntoIterator<Item = (&'a String, &'a Value)>,
    person: &'a Person,
    unsubscribe_url: &str,
) -> Map<String, Value> {
    let mut own: Map<String, Value> = fallbacks
        .into_iter()
        .chain(person.properties.as_object().into_iter().flatten())
        .filter(|(_, value)| !value.is_null())
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    for (name, value) in [
        ("email", &person.email),
        ("first_name", &person.first_name),
        ("last_name", &person.last_name),
    ] {
        own.insert(name.into(), value.as_str().into());
    }
    let mut values = defaults.clone();
    for (name, value) in &own {
        let blank = value.as_str() == Some("");
        if !blank || values.get(name).is_none_or(Value::is_null) {
            values.insert(name.clone(), value.clone());
        }
    }
    for (name, value) in [
        ("EMAIL", &person.email),
        ("FIRST_NAME", &person.first_name),
        ("LAST_NAME", &person.last_name),
    ] {
        values.insert(name.into(), value.as_str().into());
    }
    for name in [
        "FLARE_UNSUBSCRIBE_URL",
        "RESEND_UNSUBSCRIBE_URL",
        "UNSUBSCRIBE_URL",
    ] {
        values.insert(name.into(), unsubscribe_url.into());
    }
    own.insert("id".into(), person.contact_id.to_string().into());
    values.insert("contact".into(), Value::Object(own));
    values
}

impl Composer {
    pub async fn load(tx: &mut Tx, broadcast: Broadcast) -> Result<Self> {
        let fallbacks = Definitions::load(tx)
            .await?
            .fallbacks()
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        let defaults = broadcast.defaults.as_object().cloned().unwrap_or_default();
        Ok(Self {
            broadcast,
            defaults,
            fallbacks,
        })
    }

    pub fn values(&self, person: &Person, unsubscribe_url: &str) -> Map<String, Value> {
        recipient_values(&self.defaults, &self.fallbacks, person, unsubscribe_url)
    }

    pub async fn render(self: &Arc<Self>, person: Person, unsubscribe_url: &str) -> Result<Email> {
        let (composer, url) = (Arc::clone(self), unsubscribe_url.to_owned());
        spawn_blocking(move || composer.render_now(&person, &url))
            .await
            .context("rendering stopped")?
    }

    fn render_now(&self, person: &Person, unsubscribe_url: &str) -> Result<Email> {
        let variant = person
            .variant
            .and_then(|index| self.broadcast.variants.get(index as usize));
        let subject = variant.map_or(&self.broadcast.subject, |variant| &variant.subject);
        let own = variant.filter(|variant| variant.html.is_some() || variant.text.is_some());
        let (html, text) = match own {
            Some(variant) => (variant.html.as_deref(), variant.text.as_deref()),
            None => (self.broadcast.html(), self.broadcast.text_body.as_deref()),
        };
        let html = html.map(|html| match &self.broadcast.preview_text {
            Some(preview) => Cow::Owned(with_preview(html, preview)),
            None => Cow::Borrowed(html),
        });
        let values = self.values(person, unsubscribe_url);
        let (subject, rendered, text) =
            render_parts(subject, html.as_deref().unwrap_or_default(), text, &values)?;
        let (rendered, text) = match &self.broadcast.utm {
            Some(utm) => (
                utm.html(&rendered, unsubscribe_url)?,
                text.map(|text| utm.text(&text, unsubscribe_url)),
            ),
            None => (rendered, text),
        };
        Ok(Email {
            subject,
            html: html.map(|_| rendered),
            text,
        })
    }

    pub fn request(&self, to: &str, email: Email, unsubscribe_url: &str) -> Value {
        json!({
            "from": self.broadcast.sender,
            "to": [to],
            "reply_to": self.broadcast.reply_to,
            "subject": email.subject,
            "html": email.html,
            "text": email.text,
            "headers": unsubscribe_headers(unsubscribe_url),
        })
    }

    pub async fn compose(
        self: &Arc<Self>,
        app: &App,
        tenant: Tenant,
        person: Person,
    ) -> Result<Value> {
        let identity = Identity::new(
            tenant,
            person.contact_id,
            Some(self.broadcast.id),
            Utc::now(),
        );
        let url = page_url(app, &identity.sign(&app.config.jwt_secret)?);
        let address = person.email.clone();
        let email = self.render(person, &url).await?;
        let mut request = self.request(&address, email, &url);
        request["topic_id"] = json!(self.broadcast.topic_id);
        request["tags"] = json!([{"name": "broadcast", "value": self.broadcast.id}]);
        Ok(request)
    }

    pub async fn prepare(
        &self,
        app: &App,
        principal: &Principal,
        contact_id: Uuid,
        request: Value,
    ) -> Result<Prepared> {
        let (app, principal) = (app.clone(), principal.clone());
        let submission = Submission {
            campaign: Some(Campaign {
                broadcast_id: Some(self.broadcast.id),
                automation_run_id: None,
                contact_id,
                topic_id: self.broadcast.topic_id,
            }),
            ..Submission::default()
        };
        let prepared = async move { prepare(&app, &principal, vec![request], submission).await };
        tokio::spawn(prepared).await.context("preparing stopped")?
    }
}

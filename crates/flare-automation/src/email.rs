use crate::{
    checks::{Template, UNSUBSCRIBE_VARIABLES},
    contacts::Contact,
    failure::Failure,
    scope::{Scope, reference},
    step::EmailConfig,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Days, Utc};
use flare_core::{App, Tenant, crypto::hmac_sha256};
use flare_mail::template::{Format, render};
use serde_json::{Map, Value, json};
use uuid::Uuid;

const LINK_DAYS: u64 = 365;
const MAX_VARIABLES: usize = 256 * 1024;

#[derive(Debug)]
pub struct Links {
    pub page: String,
    pub one_click: String,
}

impl Links {
    pub fn new(app: &App, tenant: Tenant, contact_id: Uuid) -> Self {
        let expires = Utc::now() + Days::new(LINK_DAYS);
        let identity = json!({
            "orgId": tenant.org_id,
            "environmentId": tenant.environment_id,
            "contactId": contact_id,
            "exp": expires.timestamp(),
        });
        let body = URL_SAFE_NO_PAD.encode(identity.to_string());
        let signature = hmac_sha256(
            app.config.jwt_secret.as_bytes(),
            &[b"flare-preferences-v1.", body.as_bytes()],
        );
        let token = format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature));
        let web = app.config.web_origin.trim_end_matches('/');
        let api = app.config.public_api_url.trim_end_matches('/');
        Self {
            page: format!("{web}/preferences/{token}"),
            one_click: format!("{api}/v1/preferences/{token}/unsubscribe"),
        }
    }
}

pub fn variables(
    template: &Template,
    config: &EmailConfig,
    contact: &Contact,
    fallbacks: &Map<String, Value>,
    scope: &Scope,
    preferences_url: &str,
) -> Result<Map<String, Value>, Failure> {
    let defaults = template.defaults();
    let mut values = defaults.clone();
    values.extend(contact.properties(fallbacks));
    values.insert("email".into(), json!(contact.email));
    for (name, value) in [
        ("first_name", &contact.first_name),
        ("last_name", &contact.last_name),
    ] {
        if !value.is_empty() || defaults.get(name).is_none_or(Value::is_null) {
            values.insert(name.into(), json!(value));
        }
    }
    values.insert("contact".into(), scope.contact.clone());
    values.insert("event".into(), scope.event.clone());
    for name in UNSUBSCRIBE_VARIABLES {
        values.insert(name.into(), json!(preferences_url));
    }
    let mut copied = 0;
    for (name, value) in config.template.bindings() {
        if let Some(found) = scope.resolve(value) {
            copied += found.to_string().len();
            if copied > MAX_VARIABLES {
                return Err(Failure::fatal(
                    "template_render_failed",
                    format!(
                        "The template variables can total at most {} KiB.",
                        MAX_VARIABLES / 1024
                    ),
                ));
            }
            values.insert(name.clone(), found.clone());
        } else if values.get(name).is_none_or(Value::is_null) {
            let path = reference(value).unwrap_or_default();
            return Err(Failure::fatal(
                "missing_variable",
                format!(
                    "The template variable \"{name}\" reads \"{path}\", which has no value, and the template has no fallback for it."
                ),
            ));
        }
    }
    let empty = defaults
        .keys()
        .find(|name| values.get(*name).is_none_or(Value::is_null));
    match empty {
        Some(name) => Err(Failure::fatal(
            "missing_variable",
            format!("The template variable \"{name}\" has no value and no fallback."),
        )),
        None => Ok(values),
    }
}

pub fn sender<'a>(config: &'a EmailConfig, template: &'a Template) -> Option<&'a str> {
    config.from.as_deref().or(template.sender.as_deref())
}

pub fn reply_to(config: &EmailConfig, template: &Template) -> Value {
    match &config.reply_to {
        Some(address) => json!([address]),
        None if template.reply_to.is_empty() => Value::Null,
        None => json!(template.reply_to),
    }
}

pub fn subject(
    config: &EmailConfig,
    variables: &Map<String, Value>,
) -> Result<Option<String>, Failure> {
    config
        .subject
        .as_deref()
        .map(|subject| {
            render(subject, variables, Format::Text)
                .map(|subject| subject.replace(['\r', '\n'], " "))
                .map_err(|error| Failure::fatal("template_render_failed", error.to_string()))
        })
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prepare(
        defaults: Value,
        bindings: Value,
        event: Value,
    ) -> Result<Map<String, Value>, Failure> {
        let template = Template {
            id: Uuid::nil(),
            version: 1,
            subject: String::new(),
            html: String::new(),
            text_body: None,
            variables: defaults,
            sender: None,
            reply_to: Vec::new(),
        };
        let config =
            serde_json::from_value(json!({"template": {"id": "x", "variables": bindings}}))
                .unwrap();
        let contact = Contact::sample("ada@example.org");
        let scope = Scope {
            event,
            ..Scope::default()
        };
        variables(
            &template,
            &config,
            &contact,
            &Map::new(),
            &scope,
            "https://x/p",
        )
    }

    #[test]
    fn step_values_win_over_contact_data_and_template_fallbacks() {
        let values = prepare(
            json!({"first_name": "there", "plan": "free", "tier": "basic"}),
            json!({"plan": {"var": "event.plan"}, "tier": {"var": "event.tier"}, "note": "fixed"}),
            json!({"plan": "pro"}),
        )
        .unwrap();
        assert_eq!(values["first_name"], "there");
        assert_eq!(values["plan"], "pro");
        assert_eq!(values["tier"], "basic");
        assert_eq!(values["note"], "fixed");
        assert_eq!(values["RESEND_UNSUBSCRIBE_URL"], "https://x/p");
    }

    #[test]
    fn references_to_large_values_stop_before_they_fill_the_memory() {
        let bindings: Map<String, Value> = (0..5)
            .map(|index| (format!("copy{index}"), json!({"var": "event.text"})))
            .collect();
        let prepared = |size: usize| {
            prepare(
                json!({}),
                bindings.clone().into(),
                json!({"text": "x".repeat(size)}),
            )
        };
        assert!(prepared(50 * 1024).is_ok());
        let Err(Failure::Fatal { code, .. }) = prepared(60 * 1024) else {
            panic!("expected a failure");
        };
        assert_eq!(code, "template_render_failed");
    }

    #[test]
    fn a_variable_without_a_value_stops_the_email() {
        for (defaults, bindings) in [
            (json!({}), json!({"plan": {"var": "event.plan"}})),
            (json!({"plan": null}), json!({})),
        ] {
            let Err(Failure::Fatal { code, message }) = prepare(defaults, bindings, json!({}))
            else {
                panic!("expected a failure");
            };
            assert_eq!(code, "missing_variable");
            assert!(message.contains("\"plan\""));
        }
    }
}

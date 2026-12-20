use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{config::Config, crypto::hmac_sha256};
use flare_mail::address::domain_name;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    net::IpAddr,
    sync::Arc,
};

const FINGERPRINT_DOMAIN: &[u8] = b"flare/mail-route-instance/v1\0";
const RESERVED_IDS: &[&str] = &["postal", "ses", "smtp"];
const MAX_INSTANCES: usize = 100;
const INVALID: &str =
    "MAIL_TRANSPORTS contains an invalid transport definition or plaintext credential field";

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Postal {
    pub url: String,
    pub api_key_env: String,
    pub webhook_public_key_env: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ses {
    pub region: String,
    pub configuration_set: String,
    pub access_key_id_env: String,
    pub secret_access_key_env: String,
    pub session_token_env: Option<String>,
    pub sns_topic_arn: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Smtp {
    pub host: String,
    pub port: u16,
    pub secure: bool,
    pub delivery_tls_required: bool,
    pub username_env: Option<String>,
    pub password_env: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Direct {
    pub helo_name: String,
    pub source_ips: Vec<IpAddr>,
}

#[derive(Clone, Debug)]
pub enum Settings {
    Postal(Postal),
    Ses(Ses),
    Smtp(Smtp),
    Direct(Direct),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Identity {
    pub id: String,
    pub kind: String,
    pub server_id: String,
    pub pool_id: String,
    pub credential_version: String,
    pub config_fingerprint: String,
}

#[derive(Clone)]
pub struct Instance {
    pub identity: Identity,
    pub settings: Settings,
    secrets: HashMap<String, String>,
}

fn is_identifier(value: &str) -> bool {
    value.len() <= 128
        && value.starts_with(|c: char| c.is_ascii_alphanumeric())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.:-".contains(&byte))
}

fn is_environment_reference(value: &str) -> bool {
    value.len() <= 128
        && value.starts_with(|c: char| c.is_ascii_uppercase())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_')
}

fn is_postal_url(value: &str) -> bool {
    url::Url::parse(value).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
    })
}

impl Settings {
    fn parse(kind: &str, fields: Map<String, Value>) -> Option<Self> {
        let fields = Value::Object(fields);
        let settings = match kind {
            "postal" => Self::Postal(serde_json::from_value(fields).ok()?),
            "ses" => Self::Ses(serde_json::from_value(fields).ok()?),
            "smtp" => Self::Smtp(serde_json::from_value(fields).ok()?),
            "direct" => Self::Direct(serde_json::from_value(fields).ok()?),
            _ => return None,
        };
        settings.is_valid().then_some(settings)
    }

    fn is_valid(&self) -> bool {
        match self {
            Self::Postal(postal) => is_postal_url(&postal.url),
            Self::Ses(ses) => {
                is_identifier(&ses.region)
                    && is_identifier(&ses.configuration_set)
                    && (1..=2048).contains(&ses.sns_topic_arn.len())
            }
            Self::Smtp(smtp) => {
                let host = |byte: u8| byte.is_ascii_alphanumeric() || b".:-".contains(&byte);
                (1..=253).contains(&smtp.host.len())
                    && smtp.host.bytes().all(host)
                    && smtp.port > 0
                    && smtp.username_env.is_some() == smtp.password_env.is_some()
            }
            Self::Direct(direct) => {
                domain_name(&direct.helo_name).is_ok() && !direct.source_ips.is_empty()
            }
        }
    }
}

impl Instance {
    pub fn secret(&self, reference: &str) -> &str {
        self.secrets.get(reference).map_or("", String::as_str)
    }

    fn parse(value: &Value, key: &[u8], env: &HashMap<String, String>) -> Result<Self> {
        let canonical: BTreeMap<&String, &Value> =
            value.as_object().context(INVALID)?.iter().collect();
        let mut fields = value.as_object().cloned().unwrap_or_default();
        let mut take = |name: &str| {
            fields
                .remove(name)
                .and_then(|value| value.as_str().map(str::to_owned))
                .filter(|value| is_identifier(value))
                .context(INVALID)
        };
        let id = take("id")?;
        let server_id = take("server_id")?;
        let pool_id = take("pool_id")?;
        let credential_version = take("credential_version")?;
        let kind = take("kind")?;
        let settings = Settings::parse(&kind, fields).context(INVALID)?;
        let mut secrets = HashMap::new();
        let mut credentials = Vec::new();
        for (field, reference) in &canonical {
            if !field.ends_with("_env") {
                continue;
            }
            let reference = reference
                .as_str()
                .filter(|reference| is_environment_reference(reference))
                .context(INVALID)?;
            let secret = env
                .get(reference)
                .filter(|secret| !secret.is_empty())
                .with_context(|| {
                    format!("Missing mail transport environment reference: {reference}")
                })?;
            credentials.push(json!([field, secret]));
            secrets.insert(reference.to_owned(), secret.clone());
        }
        let payload = format!(
            r#"{{"config":{},"credentials":{}}}"#,
            serde_json::to_string(&canonical)?,
            serde_json::to_string(&credentials)?
        );
        Ok(Self {
            identity: Identity {
                id,
                kind,
                server_id,
                pool_id,
                credential_version,
                config_fingerprint: hex::encode(hmac_sha256(
                    key,
                    &[FINGERPRINT_DOMAIN, payload.as_bytes()],
                )),
            },
            settings,
            secrets,
        })
    }
}

#[derive(Clone, Default)]
pub struct Transports(Vec<Arc<Instance>>);

impl Transports {
    pub fn from_config(config: &Config) -> Result<Self> {
        let Some(raw) = &config.mail_transports else {
            return Ok(Self::default());
        };
        let definitions: Vec<Value> = serde_json::from_str(raw)
            .ok()
            .context("MAIL_TRANSPORTS must contain a JSON array")?;
        ensure!(
            (1..=MAX_INSTANCES).contains(&definitions.len()),
            "MAIL_TRANSPORTS must contain between 1 and {MAX_INSTANCES} transports"
        );
        let key = STANDARD
            .decode(&config.encryption_key)
            .ok()
            .filter(|key| key.len() == 32)
            .context("Named mail transports require FLARE_ENCRYPTION_KEY")?;
        let instances = definitions
            .iter()
            .map(|definition| Instance::parse(definition, &key, &config.env).map(Arc::new))
            .collect::<Result<Vec<_>>>()?;
        let mut ids = HashSet::new();
        let mut topics = HashSet::new();
        for instance in &instances {
            let id = instance.identity.id.as_str();
            ensure!(
                ids.insert(id),
                "MAIL_TRANSPORTS instance IDs must be unique"
            );
            if RESERVED_IDS.contains(&id) {
                bail!("MAIL_TRANSPORTS instance IDs must not reuse reserved legacy provider names");
            }
            if let Settings::Ses(ses) = &instance.settings {
                ensure!(
                    topics.insert(ses.sns_topic_arn.as_str()),
                    "Named SES instances must use distinct SNS topic ARNs"
                );
            }
        }
        Ok(Self(instances))
    }

    pub fn ids(&self) -> Vec<String> {
        self.0
            .iter()
            .map(|instance| instance.identity.id.clone())
            .collect()
    }

    pub fn find(&self, id: &str) -> Option<&Arc<Instance>> {
        self.0.iter().find(|instance| instance.identity.id == id)
    }
}

#[cfg(test)]
pub(crate) fn sample_ses() -> (Arc<Instance>, Ses) {
    let transports = tests::config(&json!([tests::all_kinds()[1].0])).unwrap();
    let instance = transports.find("ses-main").unwrap().clone();
    let Settings::Ses(ses) = instance.settings.clone() else {
        panic!("the sample is an SES transport");
    };
    (instance, ses)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn config(transports: &Value) -> Result<Transports> {
        let env = [
            ("DATABASE_URL", "postgres://localhost/flare"),
            ("JWT_SECRET", "01234567890123456789012345678901"),
            ("FLARE_STORAGE_DIR", "/tmp/flare"),
            (
                "FLARE_ENCRYPTION_KEY",
                "CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk=",
            ),
            ("MAIL_TRANSPORTS", &transports.to_string()),
            ("POSTAL_KEY", "postal \"secret\" é"),
            ("POSTAL_PUBLIC", "public\nkey"),
            ("SES_ID", "AKID"),
            ("SES_SECRET", "ses/secret+"),
            ("SES_TOKEN", "token"),
            ("SMTP_USER_NAME", "user"),
            ("SMTP_PASS", "pass"),
        ]
        .map(|(name, value)| (name.to_owned(), value.to_owned()));
        Transports::from_config(&Config::from_map(env.into_iter().collect())?)
    }

    fn definition(id: &str, kind: &str, fields: Value) -> Value {
        let mut definition = json!({"id": id, "kind": kind, "server_id": "server-1",
            "pool_id": "pool-1", "credential_version": "v1"});
        let target = definition.as_object_mut().unwrap();
        target.extend(fields.as_object().unwrap().clone());
        definition
    }

    pub fn all_kinds() -> [(Value, &'static str); 4] {
        [
            (
                definition(
                    "postal-main",
                    "postal",
                    json!({"url": "https://postal.example.test/",
                    "api_key_env": "POSTAL_KEY", "webhook_public_key_env": "POSTAL_PUBLIC"}),
                ),
                "e2465f3a4209da9898ce32a600f1d27293bc0537449589c7fff3b3a39979dbfb",
            ),
            (
                definition(
                    "ses-main",
                    "ses",
                    json!({"region": "eu-west-1", "configuration_set": "flare",
                    "access_key_id_env": "SES_ID", "secret_access_key_env": "SES_SECRET",
                    "session_token_env": "SES_TOKEN", "sns_topic_arn": "arn:aws:sns:eu-west-1:1:flare"}),
                ),
                "f4a019405b0405a93dc1ff4f572d03c6249e0bb192aa7b3e169a5e6d1155fae8",
            ),
            (
                definition(
                    "smtp-main",
                    "smtp",
                    json!({"host": "relay.example.test", "port": 587, "secure": false,
                    "delivery_tls_required": true, "username_env": "SMTP_USER_NAME", "password_env": "SMTP_PASS"}),
                ),
                "c4c4ce1433511561efd9aa66448ff0c061244ddea43eaea80ff726d174812b9b",
            ),
            (
                definition(
                    "direct-main",
                    "direct",
                    json!({"helo_name": "mx1.flare.test",
                    "source_ips": ["8.8.8.8", "2606:4700::1111"]}),
                ),
                "b1347788e28ca49446d01cb109998fee824cf2184d5ae70c6e474d288e651d83",
            ),
        ]
    }

    #[test]
    fn fingerprints_equal_the_typescript_ones() {
        let definitions: Vec<Value> = all_kinds().into_iter().map(|(value, _)| value).collect();
        let transports = config(&json!(definitions)).unwrap();
        for (definition, expected) in all_kinds() {
            let id = definition["id"].as_str().unwrap();
            let identity = &transports.find(id).unwrap().identity;
            assert_eq!(identity.config_fingerprint, expected, "{id}");
        }
    }

    #[test]
    fn unsafe_definitions_are_refused_without_echoing_them() {
        let valid = || all_kinds().map(|(value, _)| value);
        let change = |index: usize, name: &str, value: Value| {
            let mut definition = valid()[index].clone();
            definition[name] = value;
            json!([definition])
        };
        for transports in [
            json!([]),
            json!({}),
            json!([valid()[0], valid()[0]]),
            change(0, "api_key", json!("plaintext-secret")),
            change(
                0,
                "url",
                json!("https://user:plaintext-secret@postal.example.test"),
            ),
            change(0, "id", json!("postal")),
            change(0, "api_key_env", json!("plaintext-secret")),
            change(0, "api_key_env", json!("NOT_SET")),
            change(2, "password_env", Value::Null),
            change(2, "host", json!("user@relay")),
            change(3, "source_ips", json!([])),
            change(3, "source_ips", json!(["plaintext-secret"])),
            change(3, "helo_name", json!("localhost")),
            change(3, "kind", json!("pigeon")),
        ] {
            let error = format!("{:#}", config(&transports).err().unwrap());
            assert!(!error.contains("plaintext-secret"), "{error}");
        }
    }
}

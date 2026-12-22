use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use clap::Args;
use flare_core::crypto::{new_api_key, random_bytes};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

const UNSET: &str = "CHANGE_ME";
const CERTIFICATES: &str = "ops/certs";

#[derive(Args)]
pub struct Setup {
    #[arg(long, default_value = ".env", help = "The file to write")]
    pub file: PathBuf,
    #[arg(long, help = "Keep every email in the test inbox")]
    pub dev: bool,
}

#[derive(Debug, Default)]
pub struct Done {
    pub created: bool,
    pub added: Vec<&'static str>,
    pub certificate: Option<PathBuf>,
}

#[derive(Clone, Copy, PartialEq)]
enum Value {
    Fixed(&'static str),
    Mode,
    Delivery,
    User,
    Group,
    Random,
    EncryptionKey,
    ApiKey,
    Database,
}

struct Setting {
    name: &'static str,
    value: Value,
    note: &'static str,
}

const fn setting(name: &'static str, value: Value, note: &'static str) -> Setting {
    Setting { name, value, note }
}

const SETTINGS: &[Setting] = &[
    setting(
        "NODE_ENV",
        Value::Mode,
        "Keep this file private and never commit it.",
    ),
    setting(
        "FLARE_UID",
        Value::User,
        "The user that owns the mounted certificates.",
    ),
    setting("FLARE_GID", Value::Group, ""),
    setting("PORT", Value::Fixed("4000"), ""),
    setting(
        "PUBLIC_API_URL",
        Value::Fixed("http://localhost:4000"),
        "Public addresses of the API, of tracked links and of the dashboard.",
    ),
    setting("TRACKING_URL", Value::Fixed("http://localhost:4000"), ""),
    setting("WEB_ORIGIN", Value::Fixed("http://localhost:3000"), ""),
    setting(
        "POSTGRES_PASSWORD",
        Value::Random,
        "PostgreSQL. The address contains the same password.",
    ),
    setting("DATABASE_URL", Value::Database, ""),
    setting("JWT_SECRET", Value::Random, "Signs sessions."),
    setting(
        "FLARE_ENCRYPTION_KEY",
        Value::EncryptionKey,
        "Encrypts stored secrets. Back it up: without it they cannot be read.",
    ),
    setting(
        "METRICS_TOKEN",
        Value::Random,
        "Bearer token for /internal/metrics.",
    ),
    setting(
        "S3_ENDPOINT",
        Value::Fixed("http://minio:9000"),
        "Files. Set FLARE_STORAGE_DIR instead to keep them in a directory.",
    ),
    setting("S3_REGION", Value::Fixed("us-east-1"), ""),
    setting("S3_BUCKET", Value::Fixed("flare"), ""),
    setting("S3_ACCESS_KEY", Value::Fixed("flare"), ""),
    setting("S3_SECRET_KEY", Value::Random, ""),
    setting(
        "MAIL_DEFAULT_DELIVERY_MODE",
        Value::Delivery,
        "live delivers; capture keeps every email in the test inbox.",
    ),
    setting(
        "MAIL_TRANSPORTS",
        Value::Fixed(""),
        "How real mail leaves, as a JSON list. See docs/product/sender-reputation.md.",
    ),
    setting(
        "MAIL_HELO_NAME",
        Value::Fixed(""),
        "Public name of this mail server.",
    ),
    setting(
        "SMTP_TLS_CERT",
        Value::Fixed("/app/ops/certs/relay.crt"),
        "Certificate of the SMTP server. The one from setup is for this machine only.",
    ),
    setting("SMTP_TLS_KEY", Value::Fixed("/app/ops/certs/relay.key"), ""),
    setting(
        "FLARE_ACCOUNT_EMAIL_FROM",
        Value::Fixed(""),
        "Sender of invitations and password resets.",
    ),
    setting(
        "FLARE_OPERATOR_USER_IDS",
        Value::Fixed(""),
        "People who may open the operator pages, by user id.",
    ),
    setting(
        "SEED_ORG_NAME",
        Value::Fixed(""),
        "Used once by `flare-server seed`. The name is Pareto Labs when empty.",
    ),
    setting(
        "SEED_OWNER_EMAIL",
        Value::Fixed("owner@paretolabs.local"),
        "",
    ),
    setting("SEED_OWNER_PASSWORD", Value::Random, ""),
    setting("SEED_API_KEY", Value::ApiKey, ""),
    setting("SEED_DOMAIN", Value::Fixed("notifications.example.com"), ""),
    setting(
        "SEED_SUBSCRIBER_EMAIL",
        Value::Fixed("demo@example.com"),
        "",
    ),
];

impl Value {
    fn is_secret(self) -> bool {
        matches!(
            self,
            Self::Random | Self::EncryptionKey | Self::ApiKey | Self::Database
        )
    }

    fn make(self, dev: bool, owner: (u32, u32), password: &str) -> String {
        match self {
            Self::Fixed(text) => text.into(),
            Self::Mode if dev => "development".into(),
            Self::Mode => "production".into(),
            Self::Delivery if dev => "capture".into(),
            Self::Delivery => "live".into(),
            Self::User => owner.0.to_string(),
            Self::Group => owner.1.to_string(),
            Self::Random => random(),
            Self::EncryptionKey => STANDARD.encode(random_bytes::<32>()),
            Self::ApiKey => new_api_key().token,
            Self::Database => format!("postgres://flare:{}@postgres:5432/flare", escape(password)),
        }
    }
}

fn random() -> String {
    random_bytes::<32>()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn escape(password: &str) -> String {
    password
        .bytes()
        .map(|byte| match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' => char::from(byte).to_string(),
            other => format!("%{other:02X}"),
        })
        .collect()
}

fn assignment(line: &str) -> Option<(&str, &str)> {
    let line = line.trim_start();
    let (name, value) = line
        .strip_prefix("export ")
        .unwrap_or(line)
        .split_once('=')?;
    let name = name.trim();
    (!name.is_empty() && !name.starts_with('#')).then(|| {
        let value = value.trim();
        (name, value.trim_matches(['"', '\'']))
    })
}

fn is_unset(value: &str) -> bool {
    value.is_empty() || value.contains(UNSET)
}

fn complete(before: &str, dev: bool, owner: (u32, u32)) -> (String, Vec<&'static str>) {
    let known: HashMap<&str, &str> = before.lines().filter_map(assignment).collect();
    let has_database = known
        .get("DATABASE_URL")
        .is_some_and(|value| !is_unset(value));
    let password = match known.get("POSTGRES_PASSWORD") {
        Some(password) if !is_unset(password) => (*password).to_owned(),
        _ => random(),
    };
    let mut lines: Vec<String> = before.lines().map(str::to_owned).collect();
    let mut added = Vec::new();
    for setting in SETTINGS {
        if setting.name == "POSTGRES_PASSWORD" && has_database {
            continue;
        }
        let value = match setting.name {
            "POSTGRES_PASSWORD" => password.clone(),
            _ => setting.value.make(dev, owner, &password),
        };
        let line = format!("{}={value}", setting.name);
        match known.get(setting.name) {
            Some(value) if setting.value.is_secret() && is_unset(value) => {
                for old in &mut lines {
                    if assignment(old).is_some_and(|(name, _)| name == setting.name) {
                        *old = match old.contains(UNSET) && setting.value == Value::Database {
                            true => old.replace(UNSET, &escape(&password)),
                            false => line.clone(),
                        };
                    }
                }
            }
            Some(_) => continue,
            None => {
                if !setting.note.is_empty() {
                    lines.push(format!("# {}", setting.note));
                }
                lines.push(line);
            }
        }
        added.push(setting.name);
    }
    (format!("{}\n", lines.join("\n")), added)
}

fn write(path: &Path, content: &str, mode: u32) -> Result<()> {
    let name = path.file_name().context("name a file")?.to_string_lossy();
    let staging = path.with_file_name(format!(".{name}.{}.new", std::process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(mode)
        .open(&staging)
        .with_context(|| format!("could not write {}", staging.display()))?;
    let written = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all())
        .and_then(|()| fs::rename(&staging, path));
    if written.is_err() {
        let _ = fs::remove_file(&staging);
    }
    written.with_context(|| format!("could not write {}", path.display()))
}

fn certificate(directory: &Path) -> Result<Option<PathBuf>> {
    let directory = directory.join(CERTIFICATES);
    let (public, private) = (directory.join("relay.crt"), directory.join("relay.key"));
    if public.exists() || private.exists() {
        return Ok(None);
    }
    fs::create_dir_all(&directory)
        .with_context(|| format!("could not create {}", directory.display()))?;
    let names = ["localhost".to_owned(), "flare-server".to_owned()];
    let made = rcgen::generate_simple_self_signed(names)?;
    write(&private, &made.signing_key.serialize_pem(), 0o600)?;
    write(&public, &made.cert.pem(), 0o644)?;
    Ok(Some(public))
}

pub fn prepare(arguments: &Setup) -> Result<Done> {
    let file = &arguments.file;
    let shown = file.display();
    let directory = match file.parent() {
        Some(parent) if parent != Path::new("") => parent,
        _ => Path::new("."),
    };
    let before = match fs::symlink_metadata(file) {
        Ok(found) => {
            ensure!(found.is_file(), "{shown} is not a regular file");
            Some(fs::read_to_string(file).with_context(|| format!("could not read {shown}"))?)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => None,
        Err(error) => return Err(error).with_context(|| format!("could not read {shown}")),
    };
    let owner = fs::metadata(directory)
        .with_context(|| format!("could not read {}", directory.display()))?;
    let (content, added) = complete(
        before.as_deref().unwrap_or_default(),
        arguments.dev,
        (owner.uid(), owner.gid()),
    );
    if added.is_empty() {
        fs::set_permissions(file, fs::Permissions::from_mode(0o600))?;
    } else {
        write(file, &content, 0o600)?;
    }
    let ours = content
        .lines()
        .filter_map(assignment)
        .any(|(name, value)| name == "SMTP_TLS_CERT" && value.ends_with("ops/certs/relay.crt"));
    Ok(Done {
        created: before.is_none(),
        added,
        certificate: if ours { certificate(directory)? } else { None },
    })
}

pub fn run(arguments: &Setup) -> Result<()> {
    let done = prepare(arguments)?;
    let file = arguments.file.display();
    if done.created {
        println!("Created {file} with new secrets. They were not printed.");
    } else if done.added.is_empty() {
        println!("{file} is complete. Nothing was changed.");
    } else {
        println!("Added to {file}: {}", done.added.join(", "));
        println!("Values that were already there were kept.");
    }
    if let Some(path) = done.certificate {
        println!(
            "Created {}, a certificate for this machine only. Use a real one before others connect.",
            path.display()
        );
    }
    Ok(())
}

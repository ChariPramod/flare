use flare_core::{ApiError, Page, Result, page::PageQuery};
use flare_mail::address::Mailbox;
use regex::Regex;
use serde::{Deserialize, Deserializer};
use std::sync::LazyLock;
use uuid::Uuid;

pub fn nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::deserialize(deserializer).map(Some)
}

pub fn given<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub fn included<'a>(value: Option<&'a str>, known: &[&str]) -> Result<Vec<&'a str>> {
    let names: Vec<&str> = value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .collect();
    match names.iter().find(|name| !known.contains(name)) {
        None => Ok(names),
        Some(name) => Err(ApiError::validation(format!(
            "The `include` does not know {name:?}. It can hold: {}.",
            known.join(", ")
        ))),
    }
}

pub fn page(mut query: PageQuery, default_limit: i64) -> Result<Page> {
    query.limit.get_or_insert(default_limit);
    query.try_into()
}

pub fn text(field: &str, value: &str, max: usize) -> Result<String> {
    let value = value.trim();
    if value.chars().count() > max {
        return Err(ApiError::validation(format!(
            "The `{field}` can have at most {max} characters."
        )));
    }
    if value.contains('\0') {
        return Err(ApiError::validation(format!(
            "The `{field}` cannot contain null characters."
        )));
    }
    Ok(value.to_owned())
}

pub fn required_text(field: &str, value: &str, max: usize) -> Result<String> {
    let value = text(field, value, max)?;
    if value.is_empty() {
        return Err(ApiError::validation(format!(
            "The `{field}` cannot be empty."
        )));
    }
    Ok(value)
}

fn invalid_email() -> ApiError {
    ApiError::validation("The `email` must be a valid address such as `ada@example.com`.")
}

pub fn email(value: &str) -> Result<String> {
    match Mailbox::parse(value) {
        Ok(mailbox) if mailbox.name.is_none() && mailbox.address.len() <= 320 => {
            Ok(mailbox.address)
        }
        _ => Err(invalid_email()),
    }
}

pub fn strict_email(value: &str) -> Result<String> {
    static SHAPE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^[a-z0-9_'+\-.]*[a-z0-9_+\-]@([a-z0-9][a-z0-9\-]*\.)+[a-z]{2,}$")
            .expect("the pattern is valid")
    });
    if SHAPE.is_match(value) {
        email(value)
    } else {
        Err(invalid_email())
    }
}

pub fn pattern(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reference {
    Id(Uuid),
    Email(String),
}

impl Reference {
    pub fn parse(value: &str) -> Result<Self> {
        if let Ok(id) = value.parse() {
            return Ok(Self::Id(id));
        }
        email(value).map(Self::Email).map_err(|_| {
            ApiError::validation("Identify the contact by its `id` or by its email address.")
        })
    }
}

pub fn addresses<'de, D>(deserializer: D) -> Result<Option<Vec<String>>, D::Error>
where
    D: Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged, expecting = "expected an address or a list of addresses")]
    enum Addresses {
        One(String),
        Many(Vec<String>),
    }
    let addresses: Option<Addresses> = Option::deserialize(deserializer)?;
    Ok(Some(match addresses {
        None => Vec::new(),
        Some(Addresses::One(address)) => vec![address],
        Some(Addresses::Many(addresses)) => addresses,
    }))
}

pub fn mailboxes(field: &str, values: &[String], max: usize) -> Result<()> {
    if values.len() > max {
        return Err(ApiError::validation(format!(
            "The `{field}` can have at most {max} addresses."
        )));
    }
    values.iter().try_for_each(|value| mailbox(field, value))
}

pub fn mailbox(field: &str, value: &str) -> Result<()> {
    Mailbox::parse(value)
        .map(|_| ())
        .map_err(|error| ApiError::validation(format!("Invalid `{field}` field. {error}")))
}

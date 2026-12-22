use anyhow::Context;
use flare_core::{ApiError, App, Result, Tenant};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use std::collections::BTreeMap;
use uuid::Uuid;

const MAX_HEADERS: usize = 10;
const MAX_NAME: usize = 100;
const MAX_VALUE: usize = 2000;
const RESERVED: &[&str] = &[
    "accept-encoding",
    "connection",
    "content-encoding",
    "content-length",
    "content-type",
    "expect",
    "forwarded",
    "host",
    "keep-alive",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "user-agent",
];
const RESERVED_PREFIXES: &[&str] = &["svix-", "webhook-", "proxy-", "x-forwarded-"];

#[derive(Clone, Default)]
pub struct Headers(BTreeMap<String, String>);

fn scope(tenant: Tenant, endpoint_id: Uuid) -> String {
    format!(
        "{}/{}/webhook-headers/{endpoint_id}",
        tenant.org_id, tenant.environment_id
    )
}

fn check(name: &str, value: &str) -> Result<()> {
    if name.len() > MAX_NAME || HeaderName::from_bytes(name.as_bytes()).is_err() {
        return Err(ApiError::validation(format!(
            "`{name}` in `headers` is not a valid header name."
        )));
    }
    if RESERVED.contains(&name)
        || RESERVED_PREFIXES
            .iter()
            .any(|prefix| name.starts_with(prefix))
    {
        return Err(ApiError::validation(format!(
            "Flare sets the header `{name}` itself, so it cannot be in `headers`."
        ))
        .hint("Use a name of your own, such as `authorization` or `x-acme-token`."));
    }
    if value.is_empty() || value.len() > MAX_VALUE || HeaderValue::from_str(value).is_err() {
        return Err(ApiError::validation(format!(
            "The value of `{name}` in `headers` needs between 1 and {MAX_VALUE} characters on one line."
        )));
    }
    Ok(())
}

impl Headers {
    pub fn parse(given: BTreeMap<String, String>) -> Result<Self> {
        if given.len() > MAX_HEADERS {
            return Err(ApiError::validation(format!(
                "A webhook can have up to {MAX_HEADERS} `headers`."
            )));
        }
        let mut headers = BTreeMap::new();
        for (name, value) in given {
            let name = name.to_ascii_lowercase();
            check(&name, &value)?;
            if headers.contains_key(&name) {
                return Err(ApiError::validation(format!(
                    "The header `{name}` is in `headers` twice."
                )));
            }
            headers.insert(name, value);
        }
        Ok(Self(headers))
    }

    pub fn seal(&self, app: &App, tenant: Tenant, id: Uuid) -> anyhow::Result<Option<String>> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let text = serde_json::to_string(&self.0)?;
        app.cipher.encrypt(&text, &scope(tenant, id)).map(Some)
    }

    pub fn open(app: &App, tenant: Tenant, id: Uuid, cipher: Option<&str>) -> anyhow::Result<Self> {
        let Some(cipher) = cipher else {
            return Ok(Self::default());
        };
        let text = app
            .cipher
            .decrypt(cipher, &scope(tenant, id))
            .context("the custom headers could not be read; save them again")?;
        Ok(Self(serde_json::from_str(&text)?))
    }

    pub fn names(&self) -> Vec<String> {
        self.0.keys().cloned().collect()
    }

    pub fn to_map(&self) -> anyhow::Result<HeaderMap> {
        self.0
            .iter()
            .map(|(name, value)| {
                let mut value = HeaderValue::from_str(value)?;
                value.set_sensitive(true);
                Ok((HeaderName::from_bytes(name.as_bytes())?, value))
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(name: &str, value: &str) -> Result<Headers> {
        Headers::parse(BTreeMap::from([(name.to_owned(), value.to_owned())]))
    }

    #[test]
    fn names_flare_sets_itself_are_refused() {
        for name in [
            "Host",
            "content-type",
            "Svix-Signature",
            "webhook-id",
            "Transfer-Encoding",
            "x-forwarded-for",
            "bad name",
            "",
        ] {
            assert!(parse(name, "x").is_err(), "{name}");
        }
        for value in ["", "a\r\nHost: evil.test"] {
            assert!(parse("x-token", value).is_err(), "{value:?}");
        }
        assert_eq!(
            parse("Authorization", "Bearer x").unwrap().names(),
            ["authorization"]
        );
    }
}

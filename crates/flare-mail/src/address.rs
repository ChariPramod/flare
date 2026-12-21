use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mailbox {
    pub name: Option<String>,
    pub address: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InvalidAddress;

impl fmt::Display for InvalidAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("The email address needs to follow the `email@example.com` or `Name <email@example.com>` format.")
    }
}

impl std::error::Error for InvalidAddress {}

const MAX_LENGTH: usize = 998;
const MAX_LOCAL: usize = 64;

fn local_part(value: &str) -> bool {
    let allowed =
        |byte: u8| byte.is_ascii_alphanumeric() || b"!#$%&'*+-/=?^_`{|}~.".contains(&byte);
    !value.is_empty()
        && value.len() <= MAX_LOCAL
        && value.bytes().all(allowed)
        && !value.starts_with('.')
        && !value.ends_with('.')
        && !value.contains("..")
}

pub fn domain_name(value: &str) -> Result<String, InvalidAddress> {
    let ascii = idna::domain_to_ascii_strict(value).map_err(|_| InvalidAddress)?;
    let labels: Vec<&str> = ascii.split('.').collect();
    let valid = labels.len() >= 2
        && labels.iter().all(|label| !label.is_empty())
        && !labels
            .last()
            .is_some_and(|label| label.bytes().all(|byte| byte.is_ascii_digit()));
    if valid {
        Ok(ascii)
    } else {
        Err(InvalidAddress)
    }
}

fn bare_address(value: &str) -> Result<String, InvalidAddress> {
    let (local, domain) = value.rsplit_once('@').ok_or(InvalidAddress)?;
    if !local_part(local) {
        return Err(InvalidAddress);
    }
    Ok(format!(
        "{}@{}",
        local.to_ascii_lowercase(),
        domain_name(domain)?
    ))
}

fn display_name(value: &str) -> Result<Option<String>, InvalidAddress> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if let Some(quoted) = value
        .strip_prefix('"')
        .and_then(|rest| rest.strip_suffix('"'))
    {
        let mut name = String::new();
        let mut characters = quoted.chars();
        while let Some(character) = characters.next() {
            match character {
                '\\' => name.push(characters.next().ok_or(InvalidAddress)?),
                '"' => return Err(InvalidAddress),
                other => name.push(other),
            }
        }
        return Ok(Some(name).filter(|name| !name.is_empty()));
    }
    if value.contains(['<', '>', '@', '"']) {
        return Err(InvalidAddress);
    }
    Ok(Some(value.to_owned()))
}

impl Mailbox {
    pub fn parse(value: &str) -> Result<Self, InvalidAddress> {
        let value = value.trim();
        if value.len() > MAX_LENGTH || value.chars().any(char::is_control) {
            return Err(InvalidAddress);
        }
        match value.strip_suffix('>') {
            Some(rest) => {
                let (name, address) = rest.rsplit_once('<').ok_or(InvalidAddress)?;
                Ok(Self {
                    name: display_name(name)?,
                    address: bare_address(address.trim())?,
                })
            }
            None => Ok(Self {
                name: None,
                address: bare_address(value)?,
            }),
        }
    }

    pub fn domain(&self) -> &str {
        domain_of(&self.address)
    }
}

pub fn domain_of(address: &str) -> &str {
    address.rsplit_once('@').map_or("", |(_, domain)| domain)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_and_named_mailboxes() {
        let plain = Mailbox::parse(" User@Example.COM ").unwrap();
        assert_eq!(plain.address, "user@example.com");
        let named = Mailbox::parse("Acme, Inc. <Team@Example.com>").unwrap();
        assert_eq!(named.name.as_deref(), Some("Acme, Inc."));
        assert_eq!(named.address, "team@example.com");
        let quoted = Mailbox::parse(r#""A \"B\" <x>" <a@example.com>"#).unwrap();
        assert_eq!(quoted.name.as_deref(), Some(r#"A "B" <x>"#));
        let international = Mailbox::parse("a@bücher.example").unwrap();
        assert_eq!(international.address, "a@xn--bcher-kva.example");
    }

    #[test]
    fn refuses_ambiguous_or_malformed_mailboxes() {
        for value in [
            "",
            "a",
            "@example.com",
            "a@",
            "a@localhost",
            "a@127.0.0.1",
            "a b@example.com",
            "a..b@example.com",
            ".a@example.com",
            "a@example..com",
            "a@-example.com",
            "other@example.com, Name <approved@example.com>",
            "a@example.com, b@example.com",
            "Name <a@example.com> extra",
            "Name <a@example.com",
            "a@example.com\r\nBcc: x@example.com",
        ] {
            assert!(Mailbox::parse(value).is_err(), "{value}");
        }
    }
}

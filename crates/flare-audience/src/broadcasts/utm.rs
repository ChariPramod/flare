use anyhow::anyhow;
use flare_core::{ApiError, Result};
use lol_html::{RewriteStrSettings, element, rewrite_str};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, sync::LazyLock};
use url::form_urlencoded::{byte_serialize, parse};

const MAX_VALUE: usize = 200;
const OWN_PAGES: &str = "/unsubscribe/";

static LINK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)https?://[^\s<>"]+"#).expect("valid pattern"));

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Utm {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    medium: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    campaign: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    term: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    content: Option<String>,
}

impl Utm {
    fn values(&self) -> impl Iterator<Item = (&'static str, &str)> {
        [
            ("utm_source", &self.source),
            ("utm_medium", &self.medium),
            ("utm_campaign", &self.campaign),
            ("utm_term", &self.term),
            ("utm_content", &self.content),
        ]
        .into_iter()
        .filter_map(|(name, value)| Some((name, value.as_deref()?)))
    }

    pub fn check(&self) -> Result<()> {
        if self.values().next().is_none() {
            return Err(ApiError::validation(
                "The `utm` needs at least one of `source`, `medium`, `campaign`, `term` and `content`. Send null to remove it.",
            ));
        }
        for (name, value) in self.values() {
            if value.trim().is_empty() || value.chars().count() > MAX_VALUE {
                return Err(ApiError::validation(format!(
                    "The `utm.{}` must have between 1 and {MAX_VALUE} characters.",
                    name.trim_start_matches("utm_")
                )));
            }
        }
        Ok(())
    }

    fn tag(&self, link: &str, separator: &str) -> String {
        let fragment = link
            .match_indices('#')
            .find(|(index, _)| !link[..*index].ends_with('&'))
            .map_or(link.len(), |(index, _)| index);
        let (address, fragment) = link.split_at(fragment);
        let query = address.split_once('?').map(|(_, query)| query);
        let plain = query.unwrap_or_default().replace("&amp;", "&");
        let used: HashSet<String> = parse(plain.as_bytes())
            .map(|(name, _)| name.to_ascii_lowercase())
            .collect();
        let mut tagged = address.to_owned();
        let mut next = match query {
            None => "?",
            Some("") => "",
            Some(_) if address.ends_with('&') || address.ends_with("&amp;") => "",
            Some(_) => separator,
        };
        for (name, value) in self.values().filter(|(name, _)| !used.contains(*name)) {
            tagged.push_str(next);
            tagged.push_str(name);
            tagged.push('=');
            tagged.extend(byte_serialize(value.trim().as_bytes()));
            next = separator;
        }
        tagged + fragment
    }

    pub fn html(&self, html: &str, unsubscribe_url: &str) -> Result<String> {
        let own = own_pages(unsubscribe_url);
        let handler = element!("a[href]", |anchor| {
            let href = anchor.get_attribute("href").unwrap_or_default();
            let href = href.trim();
            if is_web(href) && !href.replace("&amp;", "&").starts_with(own) {
                anchor.set_attribute("href", &self.tag(href, "&amp;"))?;
            }
            Ok(())
        });
        let settings = RewriteStrSettings {
            element_content_handlers: vec![handler],
            ..RewriteStrSettings::new()
        };
        rewrite_str(html, settings)
            .map_err(|error| anyhow!("could not tag the links: {error}").into())
    }

    pub fn text(&self, text: &str, unsubscribe_url: &str) -> String {
        let own = own_pages(unsubscribe_url);
        LINK.replace_all(text, |found: &regex::Captures<'_>| {
            let whole = &found[0];
            let link = whole.trim_end_matches(|c: char| ".,;:!?)]}'*_".contains(c));
            if link.starts_with(own) {
                return whole.to_owned();
            }
            format!("{}{}", self.tag(link, "&"), &whole[link.len()..])
        })
        .into_owned()
    }
}

fn is_web(link: &str) -> bool {
    let start = link.get(..8).unwrap_or(link).to_ascii_lowercase();
    start.starts_with("http://") || start.starts_with("https://")
}

fn own_pages(unsubscribe_url: &str) -> &str {
    unsubscribe_url
        .find(OWN_PAGES)
        .map_or(unsubscribe_url, |at| {
            &unsubscribe_url[..at + OWN_PAGES.len()]
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    const OWN: &str = "https://api.example.com/unsubscribe/abc";

    fn utm() -> Utm {
        from_value(json!({"source": "flare", "campaign": "Été & co"})).unwrap()
    }

    #[test]
    fn links_are_tagged_once_and_own_pages_never() {
        let tagged = "utm_source=flare&amp;utm_campaign=%C3%89t%C3%A9+%26+co";
        for (href, expected) in [
            ("https://a.test", format!("https://a.test?{tagged}")),
            ("https://a.test/?", format!("https://a.test/?{tagged}")),
            (
                "HTTP://a.test/x?b=1&amp;c=2#top",
                format!("HTTP://a.test/x?b=1&amp;c=2&amp;{tagged}#top"),
            ),
            (
                "https://a.test/?q=it&#39;s",
                format!("https://a.test/?q=it&#39;s&amp;{tagged}"),
            ),
            (
                "https://a.test/?UTM_Source=me",
                "https://a.test/?UTM_Source=me&amp;utm_campaign=%C3%89t%C3%A9+%26+co".into(),
            ),
            (OWN, OWN.into()),
            (
                "https://api.example.com/unsubscribe/other",
                "https://api.example.com/unsubscribe/other".into(),
            ),
            ("mailto:a@b.test", "mailto:a@b.test".into()),
            ("#top", "#top".into()),
        ] {
            let html = |href: &str| format!("<p>x</p><a class=\"b\" href=\"{href}\">go</a>");
            let once = utm().html(&html(href), OWN).unwrap();
            assert_eq!(once, html(&expected), "{href}");
            assert_eq!(utm().html(&once, OWN).unwrap(), once, "{href}");
        }
    }

    #[test]
    fn links_in_plain_text_keep_their_punctuation() {
        let text = format!("See https://a.test/x. Or (http://b.test?a=1)!\n{OWN}");
        let tagged = utm().text(&text, OWN);
        let tags = "utm_source=flare&utm_campaign=%C3%89t%C3%A9+%26+co";
        assert_eq!(
            tagged,
            format!("See https://a.test/x?{tags}. Or (http://b.test?a=1&{tags})!\n{OWN}")
        );
        assert_eq!(utm().text(&tagged, OWN), tagged);
    }

    #[test]
    fn empty_and_long_values_are_refused() {
        for value in [
            json!({}),
            json!({"source": " "}),
            json!({"term": "x".repeat(201)}),
        ] {
            assert!(from_value::<Utm>(value).unwrap().check().is_err());
        }
        assert!(from_value::<Utm>(json!({"name": "x"})).is_err());
        assert!(utm().check().is_ok());
    }
}

use anyhow::{Result, anyhow};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use flare_core::crypto::{hmac_matches, hmac_sha256};
use lol_html::{RewriteStrSettings, element, rewrite_str};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const DOMAIN: &[u8] = b"flare-tracking-v1.";
const MAX_TOKEN: usize = 12_000;
const MAX_URL: usize = 2048;
const LIFETIME_DAYS: i64 = 90;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Open,
    Click,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Token {
    pub id: Uuid,
    pub kind: Kind,
    pub exp: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

pub struct Rewrite<'a> {
    pub id: Uuid,
    pub opens: bool,
    pub clicks: bool,
    pub base_url: &'a str,
    pub untracked_prefix: &'a str,
    pub secret: &'a str,
    pub now: DateTime<Utc>,
}

pub fn sign(token: &Token, secret: &str) -> String {
    let json = serde_json::to_vec(token).expect("tracking tokens serialize");
    let body = URL_SAFE_NO_PAD.encode(json);
    let signature = hmac_sha256(secret.as_bytes(), &[DOMAIN, body.as_bytes()]);
    format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature))
}

pub fn verify(token: &str, secret: &str, now: DateTime<Utc>) -> Option<Token> {
    if token.len() > MAX_TOKEN {
        return None;
    }
    let (body, signature) = token.split_once('.')?;
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    if !hmac_matches(secret.as_bytes(), &[DOMAIN, body.as_bytes()], &signature) {
        return None;
    }
    let token: Token = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
    let has_target = token.url.as_deref().is_some_and(trackable);
    (token.exp >= now.timestamp() && (token.kind == Kind::Open || has_target)).then_some(token)
}

fn trackable(url: &str) -> bool {
    let scheme = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    url.len() <= MAX_URL && (scheme.starts_with("http://") || scheme.starts_with("https://"))
}

pub fn rewrite_html(html: &str, options: &Rewrite<'_>) -> Result<String> {
    if !options.opens && !options.clicks {
        return Ok(html.to_owned());
    }
    let exp = (options.now + Duration::days(LIFETIME_DAYS)).timestamp();
    let base = options.base_url.trim_end_matches('/');
    let link = |kind, url| {
        let token = Token {
            id: options.id,
            kind,
            exp,
            url,
        };
        format!("{base}/t/{}", sign(&token, options.secret))
    };
    let mut output = if options.clicks {
        let handlers = vec![element!("a[href]", |anchor| {
            let href = anchor.get_attribute("href").unwrap_or_default();
            let href = href.trim().replace("&amp;", "&");
            if trackable(&href) && !href.starts_with(options.untracked_prefix) {
                anchor.set_attribute("href", &link(Kind::Click, Some(href)))?;
            }
            Ok(())
        })];
        rewrite_str(
            html,
            RewriteStrSettings {
                element_content_handlers: handlers,
                ..RewriteStrSettings::new()
            },
        )
        .map_err(|error| anyhow!("could not rewrite links: {error}"))?
    } else {
        html.to_owned()
    };
    if options.opens {
        let pixel = format!(
            r#"<img src="{}" width="1" height="1" alt="" style="display:none" />"#,
            link(Kind::Open, None)
        );
        match output.to_ascii_lowercase().rfind("</body>") {
            Some(index) => output.insert_str(index, &pixel),
            None => output.push_str(&pixel),
        }
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SECRET: &str = "tracking-secret";

    fn options(now: DateTime<Utc>) -> Rewrite<'static> {
        Rewrite {
            id: Uuid::nil(),
            opens: true,
            clicks: true,
            base_url: "https://track.example.com/",
            untracked_prefix: "https://api.example.com/unsubscribe/",
            secret: SECRET,
            now,
        }
    }

    #[test]
    fn links_and_pixel_carry_verifiable_tokens() {
        let now = Utc::now();
        let html = r#"<html><body><a href="https://example.com/?a=1&amp;b=2">x</a><a href="mailto:a@example.com">m</a></body></html>"#;
        let output = rewrite_html(html, &options(now)).unwrap();
        assert!(output.contains("mailto:a@example.com"));
        assert!(output.ends_with("</body></html>"));
        let tokens: Vec<Token> = output
            .split("https://track.example.com/t/")
            .skip(1)
            .map(|rest| verify(rest.split('"').next().unwrap(), SECRET, now).unwrap())
            .collect();
        assert_eq!(
            tokens[0].url.as_deref(),
            Some("https://example.com/?a=1&b=2")
        );
        assert_eq!(tokens[1].kind, Kind::Open);
    }

    #[test]
    fn unsubscribe_links_are_left_alone() {
        let html = r#"<a href="https://api.example.com/unsubscribe/abc">stop</a><a href="https://example.com/">go</a>"#;
        let output = rewrite_html(html, &options(Utc::now())).unwrap();
        assert!(output.contains(r#"href="https://api.example.com/unsubscribe/abc""#));
        assert!(!output.contains(r#"href="https://example.com/""#));
    }

    #[test]
    fn forged_expired_and_unsafe_tokens_are_refused() {
        let now = Utc::now();
        let token = |url: &str, exp| Token {
            id: Uuid::nil(),
            kind: Kind::Click,
            exp,
            url: Some(url.into()),
        };
        let valid = sign(&token("https://example.com", now.timestamp() + 5), SECRET);
        assert!(verify(&valid, SECRET, now).is_some());
        assert!(verify(&valid, "other", now).is_none());
        assert!(verify(&valid, SECRET, now + Duration::seconds(6)).is_none());
        let script = sign(&token("javascript:alert(1)", now.timestamp() + 5), SECRET);
        assert!(verify(&script, SECRET, now).is_none());
    }
}

use lol_html::{RewriteStrSettings, element, rewrite_str, text};
use mail_parser::{MessageParser, PartKind, html_to_text};
use regex::{Match, Regex};
use serde::Serialize;
use std::{cell::RefCell, collections::HashSet, sync::LazyLock};

const NEAR: usize = 80;
const NUMBERED: [&str; 4] = ["order", "commande", "invoice", "facture"];

static URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"https?://[^\s<>"'\])]+"#).expect("valid pattern"));
static KEYWORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\b(codes?|otp|pin|passcode|one[- ]time|v[eé]rif\w*|confirm(?:ation|er|ez)?|token|password|mot de passe)\b")
        .expect("valid pattern")
});
static CODE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(?:\d{3}[- ]\d{3}|\d{4,8}|[A-Z0-9]{3,4}-[A-Z0-9]{3,4}|[A-Z0-9]{5,8})\b")
        .expect("valid pattern")
});

#[derive(Debug, Default)]
pub struct Bodies {
    pub html: Option<String>,
    pub text: Option<String>,
}

pub fn bodies(raw: &[u8]) -> Bodies {
    let Some(message) = MessageParser::default().parse(raw) else {
        return Bodies::default();
    };
    Bodies {
        html: message
            .html_body()
            .find(|part| matches!(part.kind(), PartKind::Html))
            .and_then(|part| part.text())
            .map(|html| html.into_owned()),
        text: message
            .text_body()
            .find(|part| matches!(part.kind(), PartKind::Text))
            .and_then(|part| part.text())
            .map(|text| text.into_owned()),
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Link {
    pub url: String,
    pub text: String,
}

#[derive(Debug)]
pub struct Findings {
    pub links: Vec<Link>,
    pub codes: Vec<String>,
}

pub fn inspect(bodies: &Bodies) -> Findings {
    let visible = match (&bodies.html, &bodies.text) {
        (Some(html), _) => html_to_text(html),
        (None, Some(text)) => text.clone(),
        (None, None) => String::new(),
    };
    let links = match (&bodies.html, &bodies.text) {
        (Some(html), _) => anchors(html),
        (None, Some(text)) => URL
            .find_iter(text)
            .map(|url| {
                url.as_str()
                    .trim_end_matches(['.', ',', ';', ':', '!', '?'])
            })
            .map(|url| Link {
                url: url.to_owned(),
                text: url.to_owned(),
            })
            .collect(),
        (None, None) => Vec::new(),
    };
    Findings {
        links,
        codes: codes(&visible),
    }
}

fn anchors(html: &str) -> Vec<Link> {
    let links = RefCell::new(Vec::<Link>::new());
    let handlers = vec![
        element!("a[href]", |anchor| {
            links.borrow_mut().push(Link {
                url: anchor.get_attribute("href").unwrap_or_default(),
                text: String::new(),
            });
            Ok(())
        }),
        text!("a[href]", |chunk| {
            if let Some(link) = links.borrow_mut().last_mut() {
                link.text.push_str(chunk.as_str());
            }
            Ok(())
        }),
    ];
    let settings = RewriteStrSettings {
        element_content_handlers: handlers,
        ..RewriteStrSettings::new()
    };
    if rewrite_str(html, settings).is_err() {
        return Vec::new();
    }
    links
        .into_inner()
        .into_iter()
        .map(|link| Link {
            url: html_to_text(&link.url).trim().to_owned(),
            text: html_to_text(&link.text).trim().to_owned(),
        })
        .collect()
}

fn codes(visible: &str) -> Vec<String> {
    let visible = URL.replace_all(visible, " ");
    let candidates: Vec<Match<'_>> = CODE
        .find_iter(&visible)
        .filter(|found| stands_alone(&visible, found) && plausible(found.as_str()))
        .collect();
    let mut codes: Vec<String> = Vec::new();
    for keyword in KEYWORD.find_iter(&visible) {
        let after = candidates.partition_point(|found| found.start() < keyword.end());
        let before = candidates.partition_point(|found| found.end() <= keyword.start());
        let nearest = before
            .checked_sub(1)
            .into_iter()
            .chain([after])
            .filter_map(|index| candidates.get(index))
            .map(|found| (distance(&keyword, found), found))
            .filter(|(distance, _)| *distance <= NEAR)
            .min_by_key(|(distance, _)| *distance);
        if let Some((_, found)) = nearest {
            codes.push(normalize(found.as_str()));
        }
    }
    if codes.is_empty() {
        codes = candidates
            .iter()
            .map(|found| found.as_str())
            .filter(|code| code.len() == 6 && code.bytes().all(|byte| byte.is_ascii_digit()))
            .map(str::to_owned)
            .collect();
    }
    let mut seen = HashSet::new();
    codes.retain(|code| seen.insert(code.clone()));
    codes
}

fn distance(keyword: &Match<'_>, found: &Match<'_>) -> usize {
    if found.start() >= keyword.end() {
        found.start() - keyword.end()
    } else {
        keyword.start() - found.end()
    }
}

fn stands_alone(text: &str, found: &Match<'_>) -> bool {
    let joins = |c: char| "-./:,".contains(c);
    let mut before = text[..found.start()].chars().rev();
    let mut after = text[found.end()..].chars();
    let (previous, earlier) = (before.next(), before.next());
    let (next, later) = (after.next(), after.next());
    let digit = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    let named = text[..found.start()].split_whitespace().next_back();
    !named.is_some_and(|word| NUMBERED.contains(&word.to_lowercase().as_str()))
        && !previous.is_some_and(|c| "#$€£+".contains(c))
        && !(previous.is_some_and(joins) && digit(earlier))
        && !(next.is_some_and(joins) && digit(later))
}

fn plausible(code: &str) -> bool {
    if !code.bytes().any(|byte| byte.is_ascii_digit()) {
        return false;
    }
    !matches!(code.parse::<u32>(), Ok(1900..=2099))
}

fn normalize(code: &str) -> String {
    let digits: String = code.chars().filter(char::is_ascii_digit).collect();
    if code.contains(|c: char| c.is_ascii_uppercase()) {
        code.to_owned()
    } else {
        digits
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn from_html(html: &str) -> Findings {
        inspect(&Bodies {
            html: Some(html.into()),
            text: None,
        })
    }

    #[test]
    fn codes_are_found_where_people_put_them() {
        for (html, expected) in [
            (
                "<p>Your verification code is <b>493021</b>. Order 88213 of 2026.</p>",
                "493021",
            ),
            (
                "<p>Votre code : 123 456</p><p>Tel +225 07-08-09</p>",
                "123456",
            ),
            (
                "<div>Use this code to sign in</div><h1>K7P-2QX</h1>",
                "K7P-2QX",
            ),
            ("<p>Confirm your email: 7741</p>", "7741"),
            (
                "<p>Welcome</p><p>551020</p><p>&copy; 2026 Acme, 10115 Berlin</p>",
                "551020",
            ),
        ] {
            assert_eq!(from_html(html).codes, [expected], "{html}");
        }
        for html in [
            "<p>Invoice #482913 for $1200, call 555-123-4567</p>",
            "<p>HELLO there</p>",
            "<p>Your order 1045 is confirmed</p>",
            "<p>Votre commande 1045 est confirmée</p>",
            "<p>Please confirm invoice 48291</p>",
            "<a href=\"https://example.com/verify/123456\">Verify</a>",
        ] {
            assert!(from_html(html).codes.is_empty(), "{html}");
        }
    }

    #[test]
    fn a_body_full_of_codes_is_read_quickly() {
        let text = "Your code is 493021 and then 551020. ".repeat(50_000);
        let started = std::time::Instant::now();
        let found = inspect(&Bodies {
            html: None,
            text: Some(text),
        });
        assert_eq!(found.codes, ["493021"]);
        assert!(started.elapsed().as_secs() < 10, "{:?}", started.elapsed());
    }

    #[test]
    fn links_come_with_their_text() {
        let found = from_html(
            r#"<a href="https://example.com/?a=1&amp;b=2"><span>Confirm</span> email</a> <a href="mailto:x@example.com">x</a>"#,
        );
        assert_eq!(found.links[0].url, "https://example.com/?a=1&b=2");
        assert_eq!(found.links[0].text, "Confirm email");
        assert_eq!(found.links.len(), 2);
        let text = inspect(&Bodies {
            html: None,
            text: Some("Go to https://example.com/x?y=1.".into()),
        });
        assert_eq!(text.links[0].url, "https://example.com/x?y=1");
    }
}

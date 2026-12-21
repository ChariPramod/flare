use super::{
    Findings, Report,
    Severity::{High, Low, Medium},
    html::{Link, Page, read},
    same_site,
};
use crate::address::{Mailbox, domain_of};
use regex::Regex;
use std::{collections::BTreeMap, sync::LazyLock};
use url::Url;

const CLIP_BYTES: usize = 102 * 1024;
const LONG_SUBJECT: usize = 70;
const MIN_VISIBLE_TEXT: usize = 40;
const BASE64_RUN: usize = 1_000;
const EXAMPLES: usize = 3;
const SHORTENERS: &[&str] = &[
    "bit.ly",
    "tinyurl.com",
    "t.co",
    "goo.gl",
    "ow.ly",
    "is.gd",
    "v.gd",
    "buff.ly",
    "rebrand.ly",
    "cutt.ly",
    "rb.gy",
    "shorturl.at",
    "tiny.cc",
    "bl.ink",
    "t.ly",
    "s.id",
    "lnkd.in",
    "youtu.be",
];

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("valid pattern")
}

static MERGE_TAG: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"\{\{[^{}]{0,80}\}{0,3}|\{%[^%]{0,80}%\}|\*\|\w{1,60}\|\*|%%\w{1,60}%%|<%=?[^%]{0,80}%>",
    )
});
static SHOWN_HOST: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^(?:https?://)?((?:[a-z0-9-]+\.)+[a-z]{2,})(?:[/:?#]\S*)?$"));
static NO_REPLY: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^(no|not|do[-_.]?not)[-_.]?reply"));
static SPAMMY_PHRASE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)\b(act now|100% free|free money|risk[- ]free|click here|you('ve| have)? won|winner|congratulations|guaranteed?|limited time|urgent|cash bonus|double your|earn \S+ (fast|per|a) |no obligation|once in a lifetime|order now|prize|make money|lowest price|viagra|casino)\b",
    )
});
static REPEATED_PUNCTUATION: LazyLock<Regex> = LazyLock::new(|| pattern(r"[!?]{2,}|\${2,}|€{2,}"));
static FAKE_REPLY: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)^\s*(re|fwd?)\s*:"));

pub struct Input<'a> {
    pub from: &'a str,
    pub subject: &'a str,
    pub html: Option<&'a str>,
    pub text: Option<&'a str>,
    pub headers: &'a BTreeMap<String, String>,
    pub marketing: bool,
    pub tracking_domain: Option<&'a str>,
}

pub fn check(input: &Input<'_>) -> Report {
    let mut findings = Findings::default();
    let sender = Mailbox::parse(input.from)
        .map_or_else(|_| input.from.trim().to_owned(), |mailbox| mailbox.address);
    let domain = domain_of(&sender);
    check_sender(&sender, &mut findings);
    check_subject(input, &mut findings);
    check_merge_tags(input, &mut findings);
    check_unsubscribe(input, &mut findings);
    check_tracking(input.tracking_domain, domain, &mut findings);
    let filled = |body: Option<&str>| body.is_some_and(|body| !body.trim().is_empty());
    if !filled(input.text) && !filled(input.html) {
        findings.add(
            "empty_body",
            High,
            "The email is empty",
            "There is no HTML and no plain text.",
            "Add a message before you send.",
        );
    } else if !filled(input.text) {
        findings.add(
            "missing_plain_text",
            Medium,
            "There is no plain text version",
            "Some people and spam filters read the plain text part, and HTML-only mail is a common spam signal.",
            "Send a `text` version next to `html`.",
        );
    }
    let mut embedded = false;
    if let Some(html) = input.html.filter(|html| !html.trim().is_empty()) {
        let page = read(html);
        check_html(html, &page, &mut findings);
        check_links(&page.links, input.tracking_domain, domain, &mut findings);
        embedded = page.has_embedded_image;
    }
    check_blobs(input, embedded, &mut findings);
    findings.report()
}

fn examples(values: &[String]) -> String {
    let mut shown: Vec<&str> = Vec::new();
    for value in values {
        if !shown.contains(&value.as_str()) {
            shown.push(value);
        }
    }
    let more = shown.len().saturating_sub(EXAMPLES);
    let list = shown[..shown.len() - more].join(", ");
    if more > 0 {
        format!("{list} and {more} more")
    } else {
        list
    }
}

fn check_sender(sender: &str, findings: &mut Findings) {
    if NO_REPLY.is_match(sender) {
        findings.add(
            "no_reply_sender",
            Medium,
            "The sender does not accept replies",
            format!("{sender} tells people not to answer. Mailbox providers count replies as a sign that mail is wanted."),
            "Send from an address that someone reads, or set `reply_to`.",
        );
    }
}

fn check_subject(input: &Input<'_>, findings: &mut Findings) {
    let subject = input.subject.trim();
    if subject.is_empty() {
        return findings.add(
            "missing_subject",
            Medium,
            "There is no subject",
            "Mail without a subject is often filtered and rarely opened.",
            "Add a short subject that says what the email is about.",
        );
    }
    let length = subject.chars().count();
    if length > LONG_SUBJECT {
        findings.add(
            "long_subject",
            Low,
            "The subject is very long",
            format!("It has {length} characters. Phones show about 40 and most inboxes cut it at {LONG_SUBJECT}."),
            "Put the important words first and shorten the rest.",
        );
    }
    let mut reasons = Vec::new();
    let letters = subject.chars().filter(|letter| letter.is_alphabetic());
    let capitals = letters
        .clone()
        .filter(|letter| letter.is_uppercase())
        .count();
    if letters.count() >= 8 && capitals * 10 > length * 6 {
        reasons.push("it is written in capitals".to_owned());
    }
    if let Some(found) = REPEATED_PUNCTUATION.find(subject) {
        reasons.push(format!("it repeats `{}`", found.as_str()));
    }
    if let Some(found) = SPAMMY_PHRASE.find(subject) {
        reasons.push(format!("it says `{}`", found.as_str()));
    }
    if input.marketing && FAKE_REPLY.is_match(subject) {
        reasons.push("it pretends to be a reply or a forward".to_owned());
    }
    if !reasons.is_empty() {
        findings.add(
            "spammy_subject",
            Medium,
            "The subject looks like spam",
            format!(
                "Filters and people distrust this subject because {}.",
                reasons.join(" and ")
            ),
            "Write it the way you would to a colleague.",
        );
    }
}

fn check_merge_tags(input: &Input<'_>, findings: &mut Findings) {
    let sources = [
        Some(input.from),
        Some(input.subject),
        input.html,
        input.text,
    ];
    let tags: Vec<String> = sources
        .into_iter()
        .flatten()
        .flat_map(|source| MERGE_TAG.find_iter(source))
        .map(|found| found.as_str().trim().to_owned())
        .collect();
    if !tags.is_empty() {
        findings.add(
            "unrendered_merge_tag",
            High,
            "A merge tag was left in the content",
            format!("Recipients would see {}.", examples(&tags)),
            "Check the variable names and give each one a fallback value.",
        );
    }
}

fn header<'a>(headers: &'a BTreeMap<String, String>, name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(found, _)| found.eq_ignore_ascii_case(name))
        .map(|(_, value)| value.as_str())
}

fn check_unsubscribe(input: &Input<'_>, findings: &mut Findings) {
    if !input.marketing {
        return;
    }
    let Some(target) = header(input.headers, "List-Unsubscribe") else {
        return findings.add(
            "missing_unsubscribe",
            High,
            "Marketing mail has no unsubscribe header",
            "Gmail and Yahoo require `List-Unsubscribe` on bulk mail and reject or filter mail without it.",
            "Add `List-Unsubscribe` and `List-Unsubscribe-Post`, or send it as a broadcast, which adds both.",
        );
    };
    let one_click = header(input.headers, "List-Unsubscribe-Post")
        .is_some_and(|value| value.trim() == "List-Unsubscribe=One-Click");
    if !one_click || !target.to_ascii_lowercase().contains("<https://") {
        findings.add(
            "missing_one_click_unsubscribe",
            Medium,
            "Unsubscribing takes more than one click",
            "Bulk mail needs an HTTPS `List-Unsubscribe` link and the header `List-Unsubscribe-Post: List-Unsubscribe=One-Click`.",
            "Add both headers. The link must unsubscribe on a POST request without a login.",
        );
    }
}

fn check_tracking(tracking: Option<&str>, domain: &str, findings: &mut Findings) {
    let Some(tracking) = tracking.filter(|tracking| !same_site(tracking, domain)) else {
        return;
    };
    findings.add(
        "tracking_domain_mismatch",
        Medium,
        "Links are tracked through another domain",
        format!("Clicks and opens go through {tracking}, but the email comes from {domain}. Filters distrust shared tracking domains."),
        format!("Set up a tracking subdomain such as links.{domain}."),
    );
}

fn check_html(html: &str, page: &Page, findings: &mut Findings) {
    if html.len() > CLIP_BYTES {
        findings.add(
            "gmail_clipping",
            Medium,
            "Gmail will cut this email",
            format!("The HTML is {} KB. Gmail hides everything after 102 KB, including the unsubscribe link and the open pixel.", html.len() / 1024),
            "Remove repeated inline styles, comments and unused sections.",
        );
    }
    if !page.active_elements.is_empty() {
        let names: Vec<String> = page
            .active_elements
            .iter()
            .map(|name| format!("<{name}>"))
            .collect();
        findings.add(
            "active_content",
            High,
            "The HTML uses elements that inboxes remove or block",
            format!("Found {}.", names.join(", ")),
            "Link to a web page for anything interactive.",
        );
    }
    if page.images > 0 && page.text_length.saturating_sub(page.hidden_length) < MIN_VISIBLE_TEXT {
        findings.add(
            "image_only",
            High,
            "The email is almost only images",
            "Many inboxes hide images at first, so people would see an empty email, and filters read it as spam.",
            "Write the main message as text and keep images for decoration.",
        );
    }
    if page.images_without_alt > 0 {
        findings.add(
            "image_without_alt",
            Low,
            "Some images have no alternative text",
            format!(
                "{} of {} images have no `alt` attribute.",
                page.images_without_alt, page.images
            ),
            "Describe each image in `alt`, or use `alt=\"\"` when it is decoration.",
        );
    }
    if !page.has_preheader {
        findings.add(
            "missing_preheader",
            Low,
            "There is no preview text",
            "Inboxes show the first words of the email next to the subject, often a menu or `View in browser`.",
            "Start the body with a hidden element that holds one sentence of preview text.",
        );
    }
}

fn web_link(link: &Link) -> Option<(Url, String)> {
    let url = Url::parse(&link.href).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_owned();
    Some((url, host))
}

fn shown_host(text: &str) -> Option<String> {
    let host = SHOWN_HOST.captures(text.trim())?[1].to_ascii_lowercase();
    let suffix = psl::suffix(host.as_bytes())?;
    suffix.is_known().then_some(host)
}

fn check_links(links: &[Link], tracking: Option<&str>, domain: &str, findings: &mut Findings) {
    let (mut misleading, mut short, mut insecure, mut hosts) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for link in links {
        let Some((url, host)) = web_link(link) else {
            continue;
        };
        let tracked = tracking.is_some_and(|tracking| tracking.eq_ignore_ascii_case(&host));
        if let Some(shown) = shown_host(&link.text)
            && !tracked
            && !same_site(&shown, &host)
        {
            misleading.push(format!("`{shown}` goes to {host}"));
        }
        if SHORTENERS.contains(&host.trim_start_matches("www.")) {
            short.push(host.clone());
        }
        if url.scheme() == "http" {
            insecure.push(host.clone());
        }
        hosts.push(host);
    }
    if !misleading.is_empty() {
        findings.add(
            "misleading_link",
            High,
            "A link shows one site and opens another",
            format!(
                "{}. This is how phishing works, so filters block it.",
                examples(&misleading)
            ),
            "Show the real address, or use words such as `Open your invoice`.",
        );
    }
    if !short.is_empty() {
        findings.add(
            "link_shortener",
            Medium,
            "The email uses shortened links",
            format!(
                "Found {}. Spammers hide addresses this way and some shorteners are blocked.",
                examples(&short)
            ),
            "Use the full address, for example youtube.com/watch instead of youtu.be.",
        );
    }
    if !insecure.is_empty() {
        findings.add(
            "insecure_link",
            Low,
            "Some links do not use HTTPS",
            format!("Links to {} use http.", examples(&insecure)),
            "Change them to https.",
        );
    }
    if !domain.is_empty() && !hosts.is_empty() && !hosts.iter().any(|host| same_site(host, domain))
    {
        findings.add(
            "links_leave_sender_domain",
            Low,
            "No link goes to your own domain",
            format!(
                "The email comes from {domain} and links only to {}.",
                examples(&hosts)
            ),
            format!(
                "Link to pages on {domain}. Mail whose links match the sender is trusted more."
            ),
        );
    }
}

fn longest_base64_run(text: &str) -> usize {
    text.as_bytes()
        .split(|byte| !(byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=')))
        .map(<[u8]>::len)
        .max()
        .unwrap_or(0)
}

fn check_blobs(input: &Input<'_>, embedded: bool, findings: &mut Findings) {
    let largest = [input.html, input.text]
        .into_iter()
        .flatten()
        .map(longest_base64_run)
        .max()
        .unwrap_or(0);
    if embedded || largest >= BASE64_RUN {
        findings.add(
            "embedded_base64",
            Medium,
            "A file is embedded in the body",
            "Gmail and Outlook do not show `data:` images, and long encoded text looks like malware to filters.",
            "Host the image and link to it, or attach it with a `content_id` and use `cid:`.",
        );
    }
}

use mail_parser::html_to_text;
use regex::Regex;
use std::sync::LazyLock;

const ATTRIBUTION_LINES: usize = 4;
const BLOCK_LINES: usize = 6;
const SNIPPET: usize = 200;

fn pattern(source: &str) -> Regex {
    Regex::new(source).expect("the pattern is valid")
}

static ATTRIBUTION: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^(on|le|am|el|il|op|em|den)\b.*[\d@].*\b(wrote|a écrit|schrieb.*|escribió|ha scritto|schreef.*|escreveu|skrev.*)\s*:$",
    )
});
static SEPARATOR: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^-{2,}\s*(original message|message d'origine|message original|ursprüngliche nachricht|mensaje original|messaggio originale|mensagem original)\s*-{2,}$",
    )
});
static FORWARDED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^(-{2,}\s*(forwarded message|message transféré|weitergeleitete nachricht|mensaje reenviado|messaggio inoltrato|mensagem encaminhada)\s*-{2,}|begin forwarded message:)$",
    )
});
static FROM: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^\*?(from|de|von|da|van)\s?:\*?\s*\S"));
static SENT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?i)^\*?(sent|date|envoyé|gesendet|datum|enviado|fecha|inviato|data|verzonden)\s?:\*?\s*\S",
    )
});

enum Quote {
    Rest,
    Lines(usize),
}

pub fn plain_text(text: Option<&str>, html: Option<&str>) -> Option<String> {
    match (text, html) {
        (Some(text), _) if !text.trim().is_empty() => Some(text.to_owned()),
        (_, Some(html)) => Some(html_to_text(html)),
        _ => None,
    }
}

pub fn new_text(text: Option<&str>, html: Option<&str>) -> Option<String> {
    let text = plain_text(text, html)?.replace("\r\n", "\n");
    let lines: Vec<&str> = text.lines().map(str::trim_end).collect();
    let kept = strip(&lines);
    let whole = text.trim();
    Some(if kept.is_empty() {
        whole.to_owned()
    } else {
        kept
    })
}

pub fn is_forward(text: Option<&str>, html: Option<&str>) -> bool {
    plain_text(text, html)
        .is_some_and(|text| text.lines().any(|line| FORWARDED.is_match(line.trim())))
}

pub fn snippet(text: Option<&str>, html: Option<&str>) -> String {
    let text = new_text(text, html).unwrap_or_default().replace('\0', "");
    let mut lines = text.lines();
    let note: Vec<&str> = lines
        .by_ref()
        .take_while(|line| !FORWARDED.is_match(line.trim()))
        .collect();
    let words = first_words(&note.join("\n"));
    if !words.is_empty() {
        return words;
    }
    let original: Vec<&str> = lines.skip_while(|line| !line.trim().is_empty()).collect();
    first_words(&original.join("\n"))
}

pub fn first_words(text: &str) -> String {
    let words: Vec<&str> = text.split_whitespace().collect();
    words.join(" ").chars().take(SNIPPET).collect()
}

fn strip(lines: &[&str]) -> String {
    let mut kept: Vec<&str> = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        if FORWARDED.is_match(lines[index].trim()) {
            kept.extend(&lines[index..]);
            break;
        }
        match quote_at(&lines[index..]) {
            Some(Quote::Rest) => break,
            Some(Quote::Lines(count)) => index += count,
            None => {
                kept.push(lines[index]);
                index += 1;
            }
        }
    }
    while kept.last().is_some_and(|line| is_rule(line)) {
        kept.pop();
    }
    kept.join("\n").trim().to_owned()
}

fn is_rule(line: &str) -> bool {
    let line = line.trim();
    line.is_empty() || (line.len() >= 10 && line.chars().all(|character| character == '_'))
}

fn quote_at(lines: &[&str]) -> Option<Quote> {
    let line = lines[0].trim();
    if line.starts_with('>') {
        return Some(Quote::Lines(1));
    }
    if SEPARATOR.is_match(line) || is_reply_block(lines) {
        return Some(Quote::Rest);
    }
    let length = attribution_length(lines)?;
    let quoted = lines[length..]
        .iter()
        .find(|line| !line.trim().is_empty())
        .is_some_and(|line| line.trim_start().starts_with('>'));
    Some(if quoted {
        Quote::Lines(length)
    } else {
        Quote::Rest
    })
}

fn is_reply_block(lines: &[&str]) -> bool {
    FROM.is_match(lines[0].trim())
        && lines
            .iter()
            .skip(1)
            .take(BLOCK_LINES)
            .any(|line| SENT.is_match(line.trim()))
}

fn attribution_length(lines: &[&str]) -> Option<usize> {
    let mut joined = String::new();
    for (index, line) in lines.iter().take(ATTRIBUTION_LINES).enumerate() {
        let line = line.trim();
        if line.is_empty() {
            return None;
        }
        if !joined.is_empty() {
            joined.push(' ');
        }
        joined.push_str(line);
        if ATTRIBUTION.is_match(&joined) {
            return Some(index + 1);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(text: &str) -> String {
        new_text(Some(text), None).unwrap()
    }

    #[test]
    fn drops_the_quoted_history() {
        for (text, expected) in [
            (
                "Thanks!\r\n\r\nOn Mon, May 4, 2026 at 10:00 AM Ada Lovelace <ada@example.org>\r\nwrote:\r\n> Hello\r\n> World\r\n",
                "Thanks!",
            ),
            (
                "Merci\n\nLe lun. 4 mai 2026 à 10:00, Ada <ada@example.org> a écrit :\n> Bonjour",
                "Merci",
            ),
            (
                "Danke\n\nAm 04.05.2026 um 10:00 schrieb Ada <ada@example.org>:\n\n> Hallo",
                "Danke",
            ),
            (
                "Done.\n\n________________________________\nFrom: Ada <ada@example.org>\nSent: Monday, May 4, 2026 10:00\nTo: Support\nSubject: Refund\n\nPlease refund me",
                "Done.",
            ),
            ("OK\n\n-----Original Message-----\nFrom: Ada\nHello", "OK"),
            (
                "On 4 May 2026, Ada <ada@example.org> wrote:\n> Which day?\n\nFriday.\n\n> What time?\nNoon.",
                "Friday.\n\nNoon.",
            ),
        ] {
            assert_eq!(reply(text), expected);
        }
    }

    #[test]
    fn keeps_text_that_is_not_a_reply() {
        for text in [
            "On Monday I wrote:\nfirst, buy milk",
            "From: the bottom of my heart, thank you",
            "> only a quote",
            "FYI\n\n---------- Forwarded message ---------\nFrom: Ada <ada@example.org>\nDate: Mon, 4 May 2026\n\nSee this",
        ] {
            assert_eq!(reply(text), text);
        }
    }

    #[test]
    fn snippets_hold_the_first_new_words() {
        let forward = "---------- Forwarded message ---------\nFrom: Ada <ada@example.org>\nSubject: Refund\n\nPlease  refund\nme";
        for (text, expected) in [
            (
                "Thanks!\n\nOn Mon, May 4, 2026 Ada <ada@example.org> wrote:\n> Hello",
                "Thanks!",
            ),
            ("  Two\n\nlines\0 ", "Two lines"),
            (forward, "Please refund me"),
            (&format!("Can you check?\n\n{forward}"), "Can you check?"),
            ("", ""),
        ] {
            assert_eq!(snippet(Some(text), None), expected);
        }
        assert_eq!(snippet(None, Some("<p>Hi <b>Bob</b></p>")), "Hi Bob");
        assert_eq!(snippet(Some(&"é".repeat(500)), None).chars().count(), 200);
        assert!(is_forward(Some(forward), None));
        assert!(!is_forward(Some("Forwarded message"), None));
    }

    #[test]
    fn reads_html_only_replies() {
        let html = "<div>Sounds good</div><div>On May 4, 2026, Ada &lt;ada@example.org&gt; wrote:<br><blockquote>Lunch?</blockquote></div>";
        assert_eq!(new_text(None, Some(html)).unwrap(), "Sounds good");
        assert_eq!(new_text(None, None), None);
    }
}

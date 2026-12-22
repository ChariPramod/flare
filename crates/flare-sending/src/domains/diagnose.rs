use super::records::{self, Change, Kind, Purpose, Record, Status};
use anyhow::Result;
use flare_core::dns::{Dns, Mx};
use std::collections::BTreeMap;

const TXT_PART: usize = 255;

struct Problem {
    text: String,
    change: Change,
    expected: Option<String>,
}

impl Problem {
    fn new(change: Change, text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            change,
            expected: None,
        }
    }
}

pub async fn check(dns: &dyn Dns, domain: &str, mut record: Record) -> Record {
    record.change = None;
    record.expected = None;
    let examined = match record.kind {
        Kind::Txt => examine_txt(dns, domain, &record).await,
        Kind::Mx => examine_mx(dns, domain, &record).await,
        Kind::Cname => examine_cname(dns, domain, &record).await,
    };
    let (status, found, problem) = match examined {
        Ok((found, None)) => (Status::Verified, found, None),
        Ok((found, Some(problem))) => {
            record.change = Some(problem.change);
            record.expected = problem.expected;
            (Status::Failed, found, Some(problem.text))
        }
        Err(error) => {
            tracing::warn!(host = record.name, error = %format!("{error:#}"), "DNS lookup failed");
            (
                Status::TemporaryFailure,
                Vec::new(),
                Some(format!(
                    "The DNS servers for {} did not answer. We will check again shortly.",
                    record.name
                )),
            )
        }
    };
    record.status = status;
    record.found = found;
    record.problem = problem;
    record
}

type Examined = Result<(Vec<String>, Option<Problem>)>;

async fn missing(dns: &dyn Dns, domain: &str, record: &Record) -> Result<Problem> {
    let zone = records::zone(domain);
    let doubled = format!("{}.{zone}", record.name);
    let misplaced = match record.kind {
        Kind::Txt => !dns.txt(&doubled).await?.is_empty(),
        Kind::Mx => !dns.mx(&doubled).await?.is_empty(),
        Kind::Cname => dns.cname(&doubled).await?.is_some(),
    };
    let relative = records::relative(&record.name, zone);
    let text = if misplaced {
        format!(
            "The host was entered twice, as {doubled}. Your DNS provider adds {zone} itself, so enter `{relative}` as the host."
        )
    } else {
        format!(
            "No {} record exists at {} yet. Add it at your DNS provider; changes can take up to 72 hours to appear.",
            match record.kind {
                Kind::Txt => "TXT",
                Kind::Mx => "MX",
                Kind::Cname => "CNAME",
            },
            record.name
        )
    };
    Ok(Problem::new(Change::Add, text))
}

async fn examine_txt(dns: &dyn Dns, domain: &str, record: &Record) -> Examined {
    let values = dns.txt(&record.name).await?;
    let problem = match record.purpose {
        _ if values.is_empty() => Some(missing(dns, domain, record).await?),
        Purpose::Dkim => dkim_problem(&record.value, &values),
        _ => spf_problem(&record.value, &values),
    };
    Ok((values, problem))
}

fn tags(value: &str) -> BTreeMap<String, String> {
    value
        .split(';')
        .filter_map(|part| part.split_once('='))
        .map(|(name, value)| {
            let value: String = value.split_whitespace().collect();
            (name.trim().to_ascii_lowercase(), value)
        })
        .collect()
}

fn dkim_problem(expected: &str, values: &[String]) -> Option<Problem> {
    let [value] = values else {
        return Some(Problem::new(
            Change::RemoveOthers,
            format!(
                "{} TXT records exist at this host. Keep only the one shown here and delete the others.",
                values.len()
            ),
        ));
    };
    let wanted = tags(expected).remove("p").unwrap_or_default();
    let found = tags(value);
    let key = found.get("p").map(String::as_str).unwrap_or_default();
    if key == wanted {
        let standard = |tag: &str, wanted: &str| found.get(tag).is_none_or(|value| value == wanted);
        return (!standard("v", "DKIM1") || !standard("k", "rsa")).then(|| {
            Problem::new(
                Change::Replace,
                "The key is right, but the value must start with `v=DKIM1; k=rsa;`. Copy the whole value again.",
            )
        });
    }
    let unquoted: String = value
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '"' && *c != '\\')
        .collect();
    let text: String = if unquoted.ends_with(&format!("p={wanted}")) {
        "The value contains quotation marks or backslashes. Paste it without them.".into()
    } else if !found.contains_key("p") {
        "This TXT record is not a DKIM key. Replace its value with the one shown here.".into()
    } else if !key.is_empty() && wanted.starts_with(key) {
        let length = value.chars().count();
        if length == TXT_PART {
            format!(
                "The DKIM value is cut off at {TXT_PART} characters. Paste the full value, or split it into quoted parts of at most {TXT_PART} characters if your DNS provider requires it."
            )
        } else {
            format!(
                "The DKIM value is cut off after {length} of {} characters. Paste the full value.",
                expected.len()
            )
        }
    } else {
        "The DKIM record holds a different key. Replace its value with the one shown here.".into()
    };
    Some(Problem::new(Change::Replace, text))
}

fn with_mechanisms(record: &str, missing: &[&str]) -> String {
    let mut terms: Vec<&str> = record.split_whitespace().collect();
    let end = terms
        .iter()
        .position(|term| {
            term.trim_start_matches(['-', '~', '?', '+'])
                .eq_ignore_ascii_case("all")
        })
        .unwrap_or(terms.len());
    for (offset, mechanism) in missing.iter().enumerate() {
        terms.insert(end + offset, mechanism);
    }
    terms.join(" ")
}

fn mechanisms(record: &str) -> Vec<&str> {
    record
        .split_whitespace()
        .skip(1)
        .filter(|term| {
            !term
                .trim_start_matches(['-', '~', '?', '+'])
                .eq_ignore_ascii_case("all")
        })
        .collect()
}

fn spf_problem(expected: &str, values: &[String]) -> Option<Problem> {
    let is_spf = |value: &&String| {
        value
            .split_whitespace()
            .next()
            .is_some_and(|version| version.eq_ignore_ascii_case("v=spf1"))
    };
    let records: Vec<&String> = values.iter().filter(is_spf).collect();
    let wanted = mechanisms(expected);
    match records[..] {
        [] if values.iter().any(|value| value.contains("v=spf1")) => Some(Problem::new(
            Change::Replace,
            "The SPF value contains quotation marks or extra text before `v=spf1`. Paste it exactly as shown.",
        )),
        [] => Some(Problem::new(
            Change::Add,
            "A TXT record exists here, but none is an SPF record. Add the value shown here as another TXT record.",
        )),
        [record] => {
            let present = mechanisms(record);
            let missing: Vec<&str> = wanted
                .into_iter()
                .filter(|term| !present.iter().any(|known| known.eq_ignore_ascii_case(term)))
                .collect();
            (!missing.is_empty()).then(|| {
                let merged = with_mechanisms(record, &missing);
                Problem {
                    text: format!(
                        "The SPF record does not allow our servers. Change it to `{merged}`."
                    ),
                    change: Change::Replace,
                    expected: Some(merged),
                }
            })
        }
        [first, ref others @ ..] => {
            let mut missing: Vec<&str> = Vec::new();
            let present = mechanisms(first);
            for term in others
                .iter()
                .flat_map(|other| mechanisms(other))
                .chain(wanted)
            {
                if !present.contains(&term) && !missing.contains(&term) {
                    missing.push(term);
                }
            }
            let count = if others.len() == 1 {
                "Two".into()
            } else {
                records.len().to_string()
            };
            let merged = with_mechanisms(first, &missing);
            Some(Problem {
                text: format!(
                    "{count} SPF records exist at this host, and receivers reject that. Replace them with one: `{merged}`."
                ),
                change: Change::RemoveOthers,
                expected: Some(merged),
            })
        }
    }
}

fn appended(expected: &str, found: &str) -> Option<Problem> {
    found.strip_prefix(expected)?.strip_prefix('.')?;
    Some(Problem {
        text: format!(
            "The value was saved as {found} because your DNS provider added your domain to it. Enter it with a dot at the end: `{expected}.`"
        ),
        change: Change::Replace,
        expected: Some(format!("{expected}.")),
    })
}

async fn examine_mx(dns: &dyn Dns, domain: &str, record: &Record) -> Examined {
    let hosts = dns.mx(&record.name).await?;
    let found = hosts
        .iter()
        .map(|mx| format!("{} {}", mx.preference, mx.host))
        .collect();
    let problem = if hosts.is_empty() {
        Some(missing(dns, domain, record).await?)
    } else {
        mx_problem(record, &hosts)
    };
    Ok((found, problem))
}

fn mx_problem(record: &Record, hosts: &[Mx]) -> Option<Problem> {
    let expected = record.value.trim_end_matches('.').to_ascii_lowercase();
    let Some(ours) = hosts.iter().find(|mx| mx.host == expected) else {
        if let Some(problem) = hosts.iter().find_map(|mx| appended(&expected, &mx.host)) {
            return Some(problem);
        }
        let others = hosts
            .iter()
            .map(|mx| mx.host.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let text = if record.purpose == Purpose::Receiving {
            format!(
                "Mail for {name} goes to {others}. Replace these MX records only if you want to receive here instead; to keep your current mailboxes, receive on a subdomain such as inbound.{name}.",
                name = record.name
            )
        } else {
            format!("The MX record points to {others} instead of {expected}.")
        };
        return Some(Problem::new(Change::Replace, text));
    };
    let stronger = hosts
        .iter()
        .find(|mx| mx.host != expected && mx.preference <= ours.preference)?;
    Some(Problem::new(
        Change::RemoveOthers,
        format!(
            "{} has priority {} and takes mail before or instead of ours ({}). Remove it, or give ours a lower number.",
            stronger.host, stronger.preference, ours.preference
        ),
    ))
}

async fn examine_cname(dns: &dyn Dns, domain: &str, record: &Record) -> Examined {
    let expected = record.value.trim_end_matches('.').to_ascii_lowercase();
    match dns.cname(&record.name).await? {
        Some(target) if target == expected => Ok((vec![target], None)),
        Some(target) => {
            let problem = appended(&expected, &target).unwrap_or_else(|| {
                Problem::new(
                    Change::Replace,
                    format!("The CNAME points to {target} instead of {expected}."),
                )
            });
            Ok((vec![target], Some(problem)))
        }
        None => {
            let addresses: Vec<String> = dns
                .ips(&record.name)
                .await?
                .iter()
                .map(ToString::to_string)
                .collect();
            let problem = if addresses.is_empty() {
                missing(dns, domain, record).await?
            } else {
                Problem::new(
                    Change::Replace,
                    "The host answers with an address instead of a CNAME. On Cloudflare, switch the record from Proxied to DNS only; elsewhere, replace the A or AAAA record with the CNAME.",
                )
            };
            Ok((addresses, Some(problem)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn values(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    fn dkim(values_found: &[&str]) -> String {
        let expected = format!("v=DKIM1; k=rsa; p={}", "Ab1+".repeat(98));
        dkim_problem(&expected, &values(values_found))
            .map(|problem| problem.text)
            .unwrap_or_default()
    }

    #[test]
    fn dkim_mistakes_are_named() {
        let full = format!("v=DKIM1; k=rsa; p={}", "Ab1+".repeat(98));
        assert_eq!(dkim(&[&full]), "");
        assert_eq!(dkim(&[&full.replace("Ab1+Ab1+", "Ab1+ Ab1+")]), "");
        assert!(dkim(&[&full[..255]]).starts_with("The DKIM value is cut off at 255"));
        assert!(dkim(&[&full[..100]]).contains("after 100 of"));
        assert!(dkim(&[&format!("\"{full}\"")]).contains("quotation marks"));
        assert!(dkim(&["v=DKIM1; k=rsa; p=AAAA"]).contains("different key"));
        assert!(dkim(&["hello"]).contains("not a DKIM key"));
        assert!(dkim(&[&full, "x"]).starts_with("2 TXT records"));
    }

    #[test]
    fn spf_mistakes_come_with_the_corrected_record() {
        let problem = |found: &[&str]| {
            spf_problem("v=spf1 include:mail.flare.test ~all", &values(found))
                .map(|problem| problem.text)
                .unwrap_or_default()
        };
        assert_eq!(problem(&["v=spf1 include:mail.flare.test -all"]), "");
        assert!(
            problem(&["v=spf1 include:_spf.google.com ~all"])
                .contains("`v=spf1 include:_spf.google.com include:mail.flare.test ~all`")
        );
        let two = problem(&["v=spf1 include:a.test ~all", "v=spf1 include:b.test -all"]);
        assert!(two.starts_with("Two SPF records exist"));
        assert!(
            two.contains("`v=spf1 include:a.test include:b.test include:mail.flare.test ~all`")
        );
        let merged = spf_problem(
            "v=spf1 include:mail.flare.test ~all",
            &values(&["v=spf1 mx -all"]),
        )
        .unwrap();
        assert_eq!(
            merged.expected.as_deref(),
            Some("v=spf1 mx include:mail.flare.test -all")
        );
        assert_eq!(merged.change, Change::Replace);
        assert!(problem(&["google-site-verification=x"]).contains("none is an SPF record"));
    }
}

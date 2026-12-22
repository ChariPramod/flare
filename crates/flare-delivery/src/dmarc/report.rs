use chrono::{DateTime, Duration, Utc};
use flare_core::{ApiError, Result};
use quick_xml::{Reader, events::Event};
use serde::Deserialize;
use std::net::IpAddr;

const MAX_ROWS: usize = 5_000;
const MAX_NAME: usize = 255;
const MAX_SIGNATURES: usize = 10;
const DISPOSITIONS: [&str; 3] = ["none", "quarantine", "reject"];

#[derive(Debug, Deserialize)]
struct Feedback {
    report_metadata: Metadata,
    policy_published: Policy,
    #[serde(default)]
    record: Vec<Row>,
}

#[derive(Debug, Deserialize)]
struct Metadata {
    org_name: String,
    report_id: String,
    date_range: Range,
}

#[derive(Debug, Deserialize)]
struct Range {
    begin: i64,
    end: i64,
}

#[derive(Debug, Deserialize)]
struct Policy {
    domain: String,
    #[serde(default)]
    p: String,
}

#[derive(Debug, Deserialize)]
struct Row {
    row: Counted,
    identifiers: Identifiers,
    #[serde(default)]
    auth_results: Results,
}

#[derive(Debug, Deserialize)]
struct Counted {
    source_ip: IpAddr,
    count: u32,
    policy_evaluated: Evaluated,
}

#[derive(Debug, Deserialize)]
struct Evaluated {
    #[serde(default)]
    disposition: String,
    #[serde(default)]
    dkim: String,
    #[serde(default)]
    spf: String,
}

#[derive(Debug, Deserialize)]
struct Identifiers {
    #[serde(default)]
    header_from: String,
}

#[derive(Debug, Default, Deserialize)]
struct Results {
    #[serde(default)]
    dkim: Vec<Checked>,
    #[serde(default)]
    spf: Vec<Checked>,
}

#[derive(Debug, Deserialize)]
struct Checked {
    #[serde(default)]
    domain: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Source {
    pub ip: IpAddr,
    pub messages: u32,
    pub disposition: String,
    pub dkim_pass: bool,
    pub spf_pass: bool,
    pub header_from: Option<String>,
    pub dkim_domains: Vec<String>,
    pub spf_domains: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub reporter: String,
    pub report_id: String,
    pub domain: String,
    pub policy: String,
    pub begins_at: DateTime<Utc>,
    pub ends_at: DateTime<Utc>,
    pub sources: Vec<Source>,
}

fn unreadable(detail: &str) -> ApiError {
    ApiError::validation(format!(
        "The file is not a DMARC aggregate report: {detail}."
    ))
}

fn clean(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_NAME / 4)
        .collect::<String>()
        .trim()
        .to_owned()
}

fn host(value: &str) -> String {
    clean(value).trim_end_matches('.').to_ascii_lowercase()
}

fn choice(value: &str) -> String {
    let value = value.trim().to_ascii_lowercase();
    if DISPOSITIONS.contains(&value.as_str()) {
        value
    } else {
        "none".into()
    }
}

fn domains(checked: &[Checked]) -> Vec<String> {
    let mut domains: Vec<String> = checked
        .iter()
        .take(MAX_SIGNATURES)
        .map(|result| host(&result.domain))
        .filter(|domain| !domain.is_empty())
        .collect();
    domains.sort_unstable();
    domains.dedup();
    domains
}

fn passed(value: &str) -> bool {
    value.trim().eq_ignore_ascii_case("pass")
}

fn refuse_declarations(text: &str) -> Result<()> {
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event() {
            Ok(Event::DocType(_)) => {
                return Err(ApiError::validation(
                    "The report declares a document type. Reports with one are refused, because it can define entities.",
                ));
            }
            Ok(Event::Eof) => return Ok(()),
            Ok(_) => {}
            Err(_) => return Err(unreadable("it is not valid XML")),
        }
    }
}

pub fn parse(content: &[u8], now: DateTime<Utc>) -> Result<Report> {
    let text = std::str::from_utf8(content).map_err(|_| unreadable("it is not UTF-8 text"))?;
    let text = text.trim_start_matches('\u{feff}');
    refuse_declarations(text)?;
    let feedback: Feedback = quick_xml::de::from_str(text)
        .map_err(|_| unreadable("a required part is missing or has a wrong value"))?;
    if feedback.record.len() > MAX_ROWS {
        return Err(ApiError::validation(format!(
            "The report has more than {MAX_ROWS} records."
        )));
    }
    let time = |seconds| {
        DateTime::from_timestamp(seconds, 0).ok_or_else(|| unreadable("its dates are not valid"))
    };
    let begins_at = time(feedback.report_metadata.date_range.begin)?;
    let ends_at = time(feedback.report_metadata.date_range.end)?;
    if begins_at > ends_at || ends_at > now + Duration::days(2) {
        return Err(unreadable("its dates are not valid"));
    }
    let reporter = clean(&feedback.report_metadata.org_name);
    let report_id = clean(&feedback.report_metadata.report_id);
    if reporter.is_empty() || report_id.is_empty() {
        return Err(unreadable("it does not name its sender"));
    }
    Ok(Report {
        reporter,
        report_id,
        domain: host(&feedback.policy_published.domain),
        policy: choice(&feedback.policy_published.p),
        begins_at,
        ends_at,
        sources: feedback
            .record
            .into_iter()
            .map(|record| Source {
                ip: record.row.source_ip.to_canonical(),
                messages: record.row.count,
                disposition: choice(&record.row.policy_evaluated.disposition),
                dkim_pass: passed(&record.row.policy_evaluated.dkim),
                spf_pass: passed(&record.row.policy_evaluated.spf),
                header_from: Some(host(&record.identifiers.header_from))
                    .filter(|from| !from.is_empty()),
                dkim_domains: domains(&record.auth_results.dkim),
                spf_domains: domains(&record.auth_results.spf),
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORT: &str = r#"<?xml version="1.0" encoding="UTF-8" ?>
<feedback>
  <report_metadata><org_name>google.com</org_name><email>noreply@google.com</email>
    <report_id>123</report_id><date_range><begin>1764547200</begin><end>1764633599</end></date_range></report_metadata>
  <policy_published><domain>Example.com</domain><adkim>r</adkim><p>quarantine</p><pct>100</pct></policy_published>
  <record><row><source_ip>192.0.2.1</source_ip><count>12</count>
      <policy_evaluated><disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>example.com</header_from></identifiers>
    <auth_results><dkim><domain>example.com</domain><result>pass</result></dkim>
      <dkim><domain>mailer.test</domain><result>pass</result></dkim>
      <spf><domain>mailer.test</domain><result>pass</result></spf></auth_results></record>
  <record><row><source_ip>2001:db8::1</source_ip><count>3</count>
      <policy_evaluated><disposition>quarantine</disposition><dkim>fail</dkim><spf>fail</spf></policy_evaluated></row>
    <identifiers><header_from>example.com</header_from></identifiers></record>
</feedback>"#;

    fn now() -> DateTime<Utc> {
        DateTime::from_timestamp(1_764_700_000, 0).unwrap()
    }

    fn refusal(text: &str) -> String {
        parse(text.as_bytes(), now()).unwrap_err().message
    }

    #[test]
    fn a_report_becomes_sources() {
        let report = parse(REPORT.as_bytes(), now()).unwrap();
        assert_eq!(
            (report.reporter.as_str(), report.domain.as_str()),
            ("google.com", "example.com")
        );
        assert_eq!(report.policy, "quarantine");
        let [first, second] = &report.sources[..] else {
            panic!("{report:?}");
        };
        assert_eq!(
            (first.messages, first.dkim_pass, first.spf_pass),
            (12, true, false)
        );
        assert_eq!(first.dkim_domains, ["example.com", "mailer.test"]);
        assert_eq!((second.messages, second.dkim_pass), (3, false));
        assert_eq!(second.disposition, "quarantine");
    }

    #[test]
    fn declarations_and_entities_are_refused() {
        let bomb = REPORT.replace(
            "<feedback>",
            "<!DOCTYPE feedback [<!ENTITY a \"aaaa\"><!ENTITY b \"&a;&a;\">]><feedback>",
        );
        assert!(refusal(&bomb).contains("document type"));
        let file = REPORT.replace(
            "<feedback>",
            "<!DOCTYPE feedback SYSTEM \"file:///etc/passwd\"><feedback>",
        );
        assert!(refusal(&file).contains("document type"));
        assert!(
            refusal(&REPORT.replace("google.com</org", "&secret;</org")).contains("not a DMARC")
        );
    }

    #[test]
    fn broken_reports_are_refused() {
        for (from, to) in [
            ("<feedback>", "<other>"),
            ("<report_id>123</report_id>", ""),
            ("192.0.2.1", "nowhere"),
            ("<count>12</count>", "<count>-1</count>"),
            ("1764633599", "1764540000"),
            ("1764633599", "9999999999"),
            ("google.com</org_name>", " </org_name>"),
        ] {
            assert!(
                refusal(&REPORT.replacen(from, to, 1)).contains("not a DMARC"),
                "{to}"
            );
        }
        let start = REPORT.find("<record>").unwrap();
        let end = REPORT.find("</record>").unwrap() + "</record>".len();
        let many = REPORT[start..end].repeat(MAX_ROWS + 1);
        let long = format!("{}{many}{}", &REPORT[..start], &REPORT[end..]);
        assert!(refusal(&long).contains("more than"));
    }
}

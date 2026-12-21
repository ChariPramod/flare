use super::{
    Findings, Report,
    Severity::{High, Low, Medium},
    same_site, site,
    spf::{self, Policy, Survey, Verdict},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::dns::Dns;
use mail_auth::{
    dkim::DomainKey,
    dmarc::{Alignment, DmarcRecord, Policy as DmarcPolicy},
    dns::TxtRecordParser,
    spf::Qualifier,
};
use std::net::IpAddr;

const MAX_SPF_LOOKUPS: usize = 10;
const SHORT_RSA_KEY_BYTES: usize = 250;

pub async fn authentication(
    dns: &dyn Dns,
    domain: &str,
    selectors: &[&str],
    sending_ips: &[IpAddr],
) -> Report {
    authentication_via(dns, domain, domain, selectors, sending_ips).await
}

pub async fn authentication_via(
    dns: &dyn Dns,
    domain: &str,
    return_path: &str,
    selectors: &[&str],
    sending_ips: &[IpAddr],
) -> Report {
    let mut findings = Findings::default();
    check_spf(dns, return_path, sending_ips, &mut findings).await;
    if selectors.is_empty() {
        findings.add(
            "dkim_missing",
            High,
            "DKIM is not set up",
            format!("No DKIM selector is known for {domain}."),
            "Create a DKIM key for the domain and publish its record.",
        );
    }
    for selector in selectors {
        check_dkim(dns, domain, selector, &mut findings).await;
    }
    let alignment = check_dmarc(dns, domain, &mut findings).await;
    check_mx(dns, domain, return_path, &mut findings).await;
    check_alignment(domain, return_path, alignment, &mut findings);
    findings.report()
}

fn unavailable(name: &str, findings: &mut Findings) {
    findings.add(
        "dns_unavailable",
        Low,
        "A DNS record could not be read",
        format!("The lookup for {name} failed, so it was not checked."),
        "Run the check again in a minute. If it keeps failing, check the domain's name servers.",
    );
}

async fn check_spf(dns: &dyn Dns, domain: &str, sending_ips: &[IpAddr], findings: &mut Findings) {
    let networks: Vec<String> = sending_ips.iter().map(network).collect();
    let Ok(texts) = dns.txt(domain).await else {
        return unavailable(domain, findings);
    };
    let mut records = spf::records(texts);
    let Some(text) = records.pop() else {
        return findings.add(
            "spf_missing",
            High,
            "SPF is missing",
            format!("{domain} does not say which servers may send for it."),
            if networks.is_empty() {
                "Publish exactly the SPF record shown for the domain, then check again.".to_owned()
            } else {
                format!(
                    "Publish a TXT record at {domain}: v=spf1 {} ~all",
                    networks.join(" ")
                )
            },
        );
    };
    if !records.is_empty() {
        return findings.add(
            "spf_multiple",
            High,
            "There is more than one SPF record",
            format!(
                "{domain} has {} SPF records. Receivers then ignore all of them.",
                records.len() + 1
            ),
            "Merge them into one record that starts with v=spf1.",
        );
    }
    let mut survey = Survey::default();
    let policy = Policy::load(dns, domain.to_owned(), text, &mut survey).await;
    if !survey.problems.is_empty() {
        return findings.add(
            "spf_invalid",
            High,
            "The SPF record is broken",
            survey.problems.join(" "),
            "Fix or remove the part that fails. Receivers treat a broken record as an error.",
        );
    }
    if survey.lookups > MAX_SPF_LOOKUPS {
        findings.add(
            "spf_too_many_lookups",
            High,
            "SPF needs too many DNS lookups",
            format!(
                "The record needs {} lookups and the limit is {MAX_SPF_LOOKUPS}, so SPF fails.",
                survey.lookups
            ),
            "Remove includes you no longer use, or replace them with ip4 and ip6 entries.",
        );
    }
    if survey.uses_ptr {
        findings.add(
            "spf_ptr",
            Low,
            "SPF uses the ptr mechanism",
            "It is slow, unreliable and discouraged by the standard.",
            "Replace ptr with ip4, ip6 or include.",
        );
    }
    check_spf_default(&policy, findings);
    let refused: Vec<String> = sending_ips
        .iter()
        .filter(|ip| policy.verdict(**ip) == Verdict::Refused)
        .map(network)
        .collect();
    if !refused.is_empty() {
        findings.add(
            "spf_sender_not_allowed",
            High,
            "SPF does not allow your sending servers",
            format!(
                "The record at {domain} does not cover {}.",
                refused.join(", ")
            ),
            format!("Add {} before the `all` term.", refused.join(" ")),
        );
    }
}

fn network(ip: &IpAddr) -> String {
    match ip {
        IpAddr::V4(ip) => format!("ip4:{ip}"),
        IpAddr::V6(ip) => format!("ip6:{ip}"),
    }
}

fn check_spf_default(policy: &Policy, findings: &mut Findings) {
    match policy.default_qualifier() {
        Some(Qualifier::Pass) => findings.add(
            "spf_allows_everyone",
            High,
            "SPF allows the whole internet to send for you",
            "The record ends with `+all` or `all`, so anyone can pass SPF as your domain.",
            "End the record with ~all or -all.",
        ),
        None | Some(Qualifier::Neutral) => findings.add(
            "spf_no_default",
            Low,
            "SPF does not say what to do with other servers",
            "The record has no `~all` or `-all` at the end.",
            "End the record with ~all.",
        ),
        Some(Qualifier::Fail | Qualifier::SoftFail) => {}
    }
}

fn tag<'a>(record: &'a str, name: &str) -> Option<&'a str> {
    record
        .split(';')
        .filter_map(|tag| tag.split_once('='))
        .find(|(found, _)| found.trim() == name)
        .map(|(_, value)| value.trim())
}

fn whole_der(key: &[u8]) -> bool {
    match key {
        [0x30, 0x82, high, low, rest @ ..] => {
            rest.len() == usize::from(u16::from_be_bytes([*high, *low]))
        }
        [0x30, 0x81, length, rest @ ..] => rest.len() == usize::from(*length),
        _ => false,
    }
}

async fn check_dkim(dns: &dyn Dns, domain: &str, selector: &str, findings: &mut Findings) {
    let name = format!("{selector}._domainkey.{domain}");
    let Ok(texts) = dns.txt(&name).await else {
        return unavailable(&name, findings);
    };
    let records: Vec<&String> = texts
        .iter()
        .filter(|text| tag(text, "p").is_some())
        .collect();
    let [record] = records.as_slice() else {
        let detail = if records.is_empty() {
            format!("There is no DKIM key at {name}.")
        } else {
            format!(
                "There are {} DKIM records at {name} and there must be one.",
                records.len()
            )
        };
        return findings.add(
            "dkim_missing",
            High,
            "The DKIM key is not published",
            detail,
            "Publish exactly the DKIM record shown for the domain, then check again.",
        );
    };
    let key: String = tag(record, "p")
        .unwrap_or_default()
        .split_whitespace()
        .collect();
    if key.is_empty() {
        return findings.add(
            "dkim_revoked",
            High,
            "The DKIM key is revoked",
            format!("The record at {name} has an empty key."),
            "Publish the current key, or sign with another selector.",
        );
    }
    let rsa = tag(record, "k").is_none_or(|kind| kind.eq_ignore_ascii_case("rsa"));
    let bytes = STANDARD.decode(&key).unwrap_or_default();
    if DomainKey::parse(record.as_bytes()).is_err() || (rsa && !whole_der(&bytes)) {
        return findings.add(
            "dkim_invalid",
            High,
            "The DKIM record is broken",
            format!(
                "The key at {name} cannot be read. It is often cut off or pasted with extra quotes."
            ),
            "Copy the whole value again. Split long values into strings of at most 255 characters.",
        );
    }
    if rsa && bytes.len() < SHORT_RSA_KEY_BYTES {
        findings.add(
            "dkim_weak_key",
            Medium,
            "The DKIM key is short",
            format!("The RSA key at {name} has fewer than 2048 bits."),
            "Rotate to a 2048-bit key.",
        );
    }
    if tag(record, "t").is_some_and(|flags| flags.split(':').any(|flag| flag.trim() == "y")) {
        findings.add(
            "dkim_testing",
            Low,
            "DKIM is in test mode",
            format!("The record at {name} has t=y, so receivers may ignore the signature."),
            "Remove t=y.",
        );
    }
}

async fn check_dmarc(dns: &dyn Dns, domain: &str, findings: &mut Findings) -> Option<Alignment> {
    let organisation = site(domain);
    let mut found = None;
    for holder in [domain, organisation.as_str()] {
        let name = format!("_dmarc.{holder}");
        let Ok(texts) = dns.txt(&name).await else {
            unavailable(&name, findings);
            return None;
        };
        let records: Vec<String> = texts
            .into_iter()
            .filter(|text| text.trim_start().starts_with("v=DMARC1"))
            .collect();
        if !records.is_empty() {
            found = Some((name, records, holder != domain));
            break;
        }
    }
    let Some((name, records, inherited)) = found else {
        findings.add(
            "dmarc_missing",
            High,
            "DMARC is missing",
            format!("Gmail and Yahoo require a DMARC record from bulk senders, and {domain} has none."),
            format!("Publish a TXT record at _dmarc.{domain}: v=DMARC1; p=none; rua=mailto:dmarc@{domain}"),
        );
        return None;
    };
    let parsed = match records.as_slice() {
        [record] => DmarcRecord::parse(record.trim().as_bytes()).ok(),
        _ => None,
    };
    let Some(record) = parsed else {
        findings.add(
            "dmarc_invalid",
            High,
            "The DMARC record is broken",
            format!(
                "{name} must hold exactly one valid record. Found: {}",
                records.join(" | ")
            ),
            "Keep one record such as v=DMARC1; p=none; rua=mailto:dmarc@example.com",
        );
        return None;
    };
    let policy = match record.sp {
        DmarcPolicy::Unspecified => record.p,
        own if inherited => own,
        _ => record.p,
    };
    if matches!(policy, DmarcPolicy::None | DmarcPolicy::Unspecified) {
        findings.add(
            "dmarc_not_enforced",
            Low,
            "DMARC only watches",
            format!("The policy at {name} is p=none, so forged mail from {domain} is still delivered."),
            "When the reports show that your own mail passes, move to p=quarantine and then p=reject.",
        );
    }
    if record.rua.is_empty() {
        findings.add(
            "dmarc_no_reports",
            Low,
            "DMARC reports go nowhere",
            format!("{name} has no rua address, so you cannot see who sends as {domain}."),
            format!("Add rua=mailto:dmarc@{domain}."),
        );
    }
    Some(record.aspf)
}

async fn check_mx(dns: &dyn Dns, domain: &str, return_path: &str, findings: &mut Findings) {
    match dns.mx(domain).await {
        Err(_) => unavailable(domain, findings),
        Ok(records) if records.iter().any(|record| !record.host.is_empty()) => {}
        Ok(_) => findings.add(
            "mx_missing",
            Medium,
            "The domain cannot receive email",
            format!(
                "{domain} has no mail server, so replies bounce and some filters trust it less."
            ),
            "Publish an MX record, even if it only forwards replies.",
        ),
    }
    if return_path == domain {
        return;
    }
    let (mx, ips) = (dns.mx(return_path).await, dns.ips(return_path).await);
    let reachable = match (&mx, &ips) {
        (Ok(mx), Ok(ips)) => !mx.is_empty() || !ips.is_empty(),
        _ => true,
    };
    if !reachable {
        findings.add(
            "return_path_unreachable",
            High,
            "Bounces cannot come back",
            format!("The return path {return_path} has no mail server, so bounces are lost and some receivers refuse the mail."),
            format!("Publish the return path record for {return_path}."),
        );
    }
}

fn check_alignment(
    domain: &str,
    return_path: &str,
    alignment: Option<Alignment>,
    findings: &mut Findings,
) {
    let exact = domain.eq_ignore_ascii_case(return_path);
    let strict = matches!(alignment, Some(Alignment::Strict));
    if exact || (!strict && same_site(domain, return_path)) {
        return;
    }
    let reason = if strict {
        "the DMARC record asks for strict SPF alignment (aspf=s)"
    } else {
        "they belong to different organisations"
    };
    findings.add(
        "return_path_not_aligned",
        Medium,
        "The return path does not match the sender",
        format!("Mail from {domain} uses the return path {return_path}, and {reason}. SPF cannot satisfy DMARC, so everything depends on DKIM."),
        format!("Use a return path under {domain} and relaxed alignment (aspf=r)."),
    );
}

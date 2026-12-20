use flare_core::dns::Dns;
use mail_auth::{
    dns::TxtRecordParser,
    spf::{Macro, Mechanism, Qualifier, SpfRecord},
};
use std::{
    future::Future,
    net::{IpAddr, Ipv4Addr, Ipv6Addr},
    pin::Pin,
};

const MAX_LOADED: usize = 40;

#[derive(Debug)]
enum Matcher {
    Everyone,
    Network(Vec<IpAddr>, u32, u128),
    Include(Box<Policy>),
    Unknown,
}

#[derive(Debug, Default)]
pub struct Policy {
    directives: Vec<(Qualifier, Matcher)>,
    redirect: Option<Box<Policy>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Pass,
    Refused,
    Unknown,
}

#[derive(Debug, Default)]
pub struct Survey {
    pub lookups: usize,
    pub problems: Vec<String>,
    pub uses_ptr: bool,
}

pub fn records(texts: Vec<String>) -> Vec<String> {
    texts
        .into_iter()
        .filter(|text| {
            let version = text.split(' ').next().unwrap_or_default();
            version.eq_ignore_ascii_case("v=spf1")
        })
        .collect()
}

fn well_formed(term: &str) -> bool {
    let mechanism = term.trim_start_matches(['+', '-', '~', '?']);
    let end = mechanism.find([':', '/', '=']).unwrap_or(mechanism.len());
    let (name, value) = mechanism.split_at(end);
    if value.starts_with('=') {
        return !name.is_empty() && value.len() > 1;
    }
    let network = |longest: u8, parse: fn(&str) -> bool| {
        let network = value.trim_start_matches(':');
        let (address, prefix) = network
            .split_once('/')
            .map_or((network, None), |(address, prefix)| (address, Some(prefix)));
        parse(address)
            && prefix.is_none_or(|prefix| prefix.parse::<u8>().is_ok_and(|bits| bits <= longest))
    };
    match name.to_ascii_lowercase().as_str() {
        "all" => value.is_empty(),
        "a" | "mx" | "ptr" => true,
        "include" | "exists" => value.len() > 1,
        "ip4" => network(32, |address| address.parse::<Ipv4Addr>().is_ok()),
        "ip6" => network(128, |address| address.parse::<Ipv6Addr>().is_ok()),
        _ => false,
    }
}

fn literal(name: &Macro, current: &str) -> Option<String> {
    match name {
        Macro::None => Some(current.to_owned()),
        Macro::Literal(text) => String::from_utf8(text.to_vec()).ok(),
        _ => None,
    }
}

fn covers(networks: &[IpAddr], v4: u32, v6: u128, ip: IpAddr) -> bool {
    networks.iter().any(|network| match (network, ip) {
        (IpAddr::V4(network), IpAddr::V4(ip)) => u32::from(*network) & v4 == u32::from(ip) & v4,
        (IpAddr::V6(network), IpAddr::V6(ip)) => u128::from(*network) & v6 == u128::from(ip) & v6,
        _ => false,
    })
}

impl Policy {
    pub fn load<'a>(
        dns: &'a dyn Dns,
        domain: String,
        text: String,
        survey: &'a mut Survey,
    ) -> Pin<Box<dyn Future<Output = Self> + Send + 'a>> {
        Box::pin(async move {
            if let Some(term) = text
                .split_whitespace()
                .skip(1)
                .find(|term| !well_formed(term))
            {
                let problem = format!("The record at {domain} has an invalid term: {term}");
                survey.problems.push(problem);
                return Self::default();
            }
            let Ok(record) = SpfRecord::parse(text.as_bytes()) else {
                let problem = format!("The record at {domain} has a syntax error: {text}");
                survey.problems.push(problem);
                return Self::default();
            };
            let mut policy = Self::default();
            for directive in &record.directives {
                let matcher = match &directive.mechanism {
                    Mechanism::All => Matcher::Everyone,
                    Mechanism::Ip4 { addr, mask } => {
                        Matcher::Network(vec![(*addr).into()], *mask, u128::MAX)
                    }
                    Mechanism::Ip6 { addr, mask } => {
                        Matcher::Network(vec![(*addr).into()], u32::MAX, *mask)
                    }
                    Mechanism::A {
                        macro_string,
                        ip4_mask,
                        ip6_mask,
                    } => {
                        survey.lookups += 1;
                        let hosts = literal(macro_string, &domain).into_iter().collect();
                        networks(dns, hosts, *ip4_mask, *ip6_mask).await
                    }
                    Mechanism::Mx {
                        macro_string,
                        ip4_mask,
                        ip6_mask,
                    } => {
                        survey.lookups += 1;
                        let mut hosts = Vec::new();
                        if let Some(name) = literal(macro_string, &domain) {
                            let records = dns.mx(&name).await.unwrap_or_default();
                            hosts.extend(records.into_iter().map(|record| record.host));
                        }
                        networks(dns, hosts, *ip4_mask, *ip6_mask).await
                    }
                    Mechanism::Include { macro_string } => {
                        survey.lookups += 1;
                        match literal(macro_string, &domain) {
                            Some(name) => Self::follow(dns, name, survey)
                                .await
                                .map_or(Matcher::Unknown, Matcher::Include),
                            None => Matcher::Unknown,
                        }
                    }
                    Mechanism::Exists { .. } => {
                        survey.lookups += 1;
                        Matcher::Unknown
                    }
                    Mechanism::Ptr { .. } => {
                        survey.lookups += 1;
                        survey.uses_ptr = true;
                        Matcher::Unknown
                    }
                };
                policy
                    .directives
                    .push((directive.qualifier.clone(), matcher));
            }
            if let Some(target) = &record.redirect
                && !policy.has_default()
            {
                survey.lookups += 1;
                if let Some(name) = literal(target, &domain) {
                    policy.redirect = Self::follow(dns, name, survey).await;
                }
            }
            policy
        })
    }

    async fn follow(dns: &dyn Dns, name: String, survey: &mut Survey) -> Option<Box<Self>> {
        if survey.lookups > MAX_LOADED {
            return None;
        }
        let found = match dns.txt(&name).await {
            Ok(texts) => records(texts),
            Err(_) => return None,
        };
        match <[String; 1]>::try_from(found) {
            Ok([text]) => Some(Box::new(Self::load(dns, name, text, survey).await)),
            Err(found) => {
                let text = format!("{name} has {} SPF records instead of one.", found.len());
                survey.problems.push(text);
                None
            }
        }
    }

    fn has_default(&self) -> bool {
        self.directives
            .iter()
            .any(|(_, matcher)| matches!(matcher, Matcher::Everyone))
    }

    pub fn default_qualifier(&self) -> Option<Qualifier> {
        let own = self
            .directives
            .iter()
            .find(|(_, matcher)| matches!(matcher, Matcher::Everyone))
            .map(|(qualifier, _)| qualifier.clone());
        own.or_else(|| self.redirect.as_ref()?.default_qualifier())
    }

    pub fn verdict(&self, ip: IpAddr) -> Verdict {
        let mut uncertain = false;
        for (qualifier, matcher) in &self.directives {
            let matched = match matcher {
                Matcher::Everyone => true,
                Matcher::Network(networks, v4, v6) => covers(networks, *v4, *v6, ip),
                Matcher::Include(policy) => match policy.verdict(ip) {
                    Verdict::Pass => true,
                    Verdict::Refused => false,
                    Verdict::Unknown => {
                        uncertain = true;
                        false
                    }
                },
                Matcher::Unknown => {
                    uncertain = true;
                    false
                }
            };
            if matched {
                return match qualifier {
                    Qualifier::Pass => Verdict::Pass,
                    _ if uncertain => Verdict::Unknown,
                    _ => Verdict::Refused,
                };
            }
        }
        match &self.redirect {
            Some(policy) => policy.verdict(ip),
            None if uncertain => Verdict::Unknown,
            None => Verdict::Refused,
        }
    }
}

async fn networks(dns: &dyn Dns, hosts: Vec<String>, v4: u32, v6: u128) -> Matcher {
    let mut ips = Vec::new();
    for host in hosts.iter().take(10) {
        ips.extend(dns.ips(host).await.unwrap_or_default());
    }
    Matcher::Network(ips, v4, v6)
}

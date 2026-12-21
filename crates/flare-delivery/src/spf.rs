use anyhow::Result;
use flare_core::dns::Dns;
use futures::{FutureExt, future::BoxFuture};
use std::net::IpAddr;

const MAX_LOOKUPS: u32 = 10;

struct Check<'a> {
    dns: &'a dyn Dns,
    source: IpAddr,
    lookups: u32,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Answer {
    Pass,
    Fail,
    NoMatch,
}

pub async fn passes(dns: &dyn Dns, domain: &str, source: IpAddr) -> Result<bool> {
    let mut check = Check {
        dns,
        source,
        lookups: 0,
    };
    Ok(check.evaluate(domain.to_owned()).await? == Answer::Pass)
}

fn contains(network: &str, source: IpAddr) -> bool {
    let (address, prefix) = match network.split_once('/') {
        Some((address, prefix)) => (address, prefix.parse::<u32>().ok()),
        None => (network, Some(128)),
    };
    let (Ok(address), Some(prefix)) = (address.parse::<IpAddr>(), prefix) else {
        return false;
    };
    let (left, right, width) = match (address, source) {
        (IpAddr::V4(left), IpAddr::V4(right)) => {
            (u128::from(left.to_bits()), u128::from(right.to_bits()), 32)
        }
        (IpAddr::V6(left), IpAddr::V6(right)) => (left.to_bits(), right.to_bits(), 128),
        _ => return false,
    };
    let host_bits = width - prefix.min(width);
    left.checked_shr(host_bits).unwrap_or(0) == right.checked_shr(host_bits).unwrap_or(0)
}

impl Check<'_> {
    fn evaluate(&mut self, domain: String) -> BoxFuture<'_, Result<Answer>> {
        async move {
            let records = self.dns.txt(&domain).await?;
            let mut policies = records.iter().filter(|record| {
                record
                    .split_whitespace()
                    .next()
                    .is_some_and(|version| version.eq_ignore_ascii_case("v=spf1"))
            });
            let (Some(policy), None) = (policies.next(), policies.next()) else {
                return Ok(Answer::NoMatch);
            };
            let mut redirect = None;
            for term in policy.split_whitespace().skip(1) {
                let term = term.to_ascii_lowercase();
                if let Some(target) = term.strip_prefix("redirect=") {
                    redirect = Some(target.to_owned());
                    continue;
                }
                let (qualifier, mechanism) = match term.strip_prefix(['+', '-', '~', '?']) {
                    Some(rest) => (&term[..1], rest),
                    None => ("+", term.as_str()),
                };
                if self.matches(mechanism, &domain).await? {
                    return Ok(if qualifier == "+" {
                        Answer::Pass
                    } else {
                        Answer::Fail
                    });
                }
            }
            match redirect {
                Some(target) if self.allowed() => self.evaluate(target).await,
                _ => Ok(Answer::NoMatch),
            }
        }
        .boxed()
    }

    fn allowed(&mut self) -> bool {
        self.lookups += 1;
        self.lookups <= MAX_LOOKUPS
    }

    async fn matches(&mut self, mechanism: &str, domain: &str) -> Result<bool> {
        let (name, value) = mechanism.split_once(':').unwrap_or((mechanism, ""));
        let (name, prefix) = name.split_once('/').unwrap_or((name, ""));
        let (target, prefix) = match value.split_once('/') {
            Some((target, prefix)) => (target, prefix),
            None => (value, prefix),
        };
        let target = if target.is_empty() { domain } else { target };
        match name {
            "all" => Ok(true),
            "ip4" | "ip6" => Ok(contains(&mechanism[4..], self.source)),
            "include" if self.allowed() => {
                Ok(self.evaluate(target.to_owned()).await? == Answer::Pass)
            }
            "a" if self.allowed() => self.hosts_match(&[target.to_owned()], prefix).await,
            "mx" if self.allowed() => {
                let hosts: Vec<String> = self
                    .dns
                    .mx(target)
                    .await?
                    .into_iter()
                    .map(|mx| mx.host)
                    .collect();
                self.hosts_match(&hosts, prefix).await
            }
            _ => Ok(false),
        }
    }

    async fn hosts_match(&self, hosts: &[String], prefix: &str) -> Result<bool> {
        let prefix = prefix.split('/').next().unwrap_or_default();
        for host in hosts.iter().take(MAX_LOOKUPS as usize) {
            for ip in self.dns.ips(host).await? {
                let network = if prefix.is_empty() || ip.is_ipv6() {
                    ip.to_string()
                } else {
                    format!("{ip}/{prefix}")
                };
                if contains(&network, self.source) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flare_core::dns::FakeDns;

    #[tokio::test]
    async fn follows_includes_addresses_and_redirects() {
        let dns = FakeDns::default();
        dns.set_txt("example.com", &["v=spf1 include:spf.flare.test mx ~all"]);
        dns.set_txt(
            "spf.flare.test",
            &["v=spf1 ip4:203.0.113.0/28 ip6:2001:db8::/32 -all"],
        );
        dns.set_mx("example.com", &[(10, "mx.example.com")]);
        dns.set_ips("mx.example.com", &["198.51.100.7".parse().unwrap()]);
        dns.set_txt(
            "moved.example",
            &["unrelated", "v=spf1 redirect=example.com"],
        );
        dns.set_txt("twice.example", &["v=spf1 +all", "v=spf1 +all"]);
        dns.set_txt("loop.example", &["v=spf1 include:loop.example -all"]);
        for (domain, source, expected) in [
            ("example.com", "203.0.113.9", true),
            ("example.com", "203.0.113.17", false),
            ("example.com", "2001:db8::5", true),
            ("example.com", "198.51.100.7", true),
            ("moved.example", "203.0.113.9", true),
            ("twice.example", "203.0.113.9", false),
            ("loop.example", "203.0.113.9", false),
            ("missing.example", "203.0.113.9", false),
        ] {
            let answer = passes(&dns, domain, source.parse().unwrap()).await.unwrap();
            assert_eq!(answer, expected, "{domain} {source}");
        }
    }
}

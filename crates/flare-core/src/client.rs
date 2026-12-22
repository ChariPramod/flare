use crate::config::Config;
use axum::{
    extract::ConnectInfo,
    http::{Extensions, HeaderMap},
};
use ipnet::IpNet;
use std::net::{IpAddr, SocketAddr};

const FORWARDED_FOR: &str = "x-forwarded-for";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VerifiedAddress(pub IpAddr);

pub fn network(value: &str) -> Option<IpNet> {
    let value = value.trim();
    let network = match value.parse::<IpAddr>() {
        Ok(ip) => IpNet::from(ip.to_canonical()),
        Err(_) => value.parse::<IpNet>().ok()?,
    };
    Some(network.trunc())
}

pub fn contains(networks: &[IpNet], ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    networks.iter().any(|network| network.contains(&ip))
}

pub fn address(config: &Config, extensions: &Extensions, headers: &HeaderMap) -> Option<IpAddr> {
    if let Some(VerifiedAddress(ip)) = extensions.get() {
        return Some(*ip);
    }
    let ConnectInfo(peer) = extensions.get::<ConnectInfo<SocketAddr>>()?;
    Some(behind_proxies(config, peer.ip().to_canonical(), headers))
}

fn behind_proxies(config: &Config, peer: IpAddr, headers: &HeaderMap) -> IpAddr {
    let chain: Vec<&str> = headers
        .get_all(FORWARDED_FOR)
        .iter()
        .map(|value| value.to_str().unwrap_or(""))
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .collect();
    let mut hops = chain
        .iter()
        .rev()
        .map_while(|hop| hop.parse::<IpAddr>().ok())
        .map(|ip| ip.to_canonical());
    if config.trusted_proxies.is_empty() {
        return match config.trust_forwarded_for {
            true => hops.next().unwrap_or(peer),
            false => peer,
        };
    }
    let mut client = peer;
    while contains(&config.trusted_proxies, client) {
        match hops.next() {
            Some(hop) => client = hop,
            None => break,
        }
    }
    client
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn seen(settings: &[(&str, &str)], peer: &str, forwarded: &'static str) -> String {
        let env: HashMap<String, String> = [
            ("DATABASE_URL", "postgres://localhost/flare"),
            ("JWT_SECRET", "01234567890123456789012345678901"),
            ("FLARE_ENCRYPTION_KEY", "key"),
            ("FLARE_STORAGE_DIR", "/tmp/flare"),
        ]
        .iter()
        .chain(settings)
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect();
        let config = Config::from_map(env).unwrap();
        let mut extensions = Extensions::new();
        extensions.insert(ConnectInfo(SocketAddr::new(peer.parse().unwrap(), 1)));
        let mut headers = HeaderMap::new();
        headers.insert(FORWARDED_FOR, forwarded.parse().unwrap());
        address(&config, &extensions, &headers).unwrap().to_string()
    }

    #[test]
    fn a_forwarded_address_counts_only_behind_a_trusted_proxy() {
        assert_eq!(seen(&[], "10.0.0.2", "6.6.6.6"), "10.0.0.2");
        let trusted = [("TRUST_PROXY", "10.0.0.2, 172.30.0.0/16")];
        for (peer, forwarded, expected) in [
            ("203.0.113.9", "6.6.6.6", "203.0.113.9"),
            ("10.0.0.2", "6.6.6.6, 198.51.100.7", "198.51.100.7"),
            (
                "::ffff:10.0.0.2",
                "198.51.100.7, 172.30.1.1",
                "198.51.100.7",
            ),
            ("10.0.0.2", "198.51.100.7, nonsense", "10.0.0.2"),
            ("10.0.0.2", "172.30.1.1", "172.30.1.1"),
        ] {
            assert_eq!(seen(&trusted, peer, forwarded), expected, "{forwarded}");
        }
        let ingress = [("FLARE_FORWARD_CLIENT_IP", "true")];
        assert_eq!(
            seen(&ingress, "10.0.0.2", "6.6.6.6, 198.51.100.7"),
            "198.51.100.7"
        );
        let private = [("TRUST_PROXY", "uniquelocal")];
        assert_eq!(
            seen(&private, "192.168.1.4", "198.51.100.7"),
            "198.51.100.7"
        );
    }

    #[test]
    fn networks_are_addresses_or_ranges() {
        assert_eq!(
            network("203.0.113.9").unwrap().to_string(),
            "203.0.113.9/32"
        );
        assert_eq!(network("10.1.2.3/8").unwrap().to_string(), "10.0.0.0/8");
        assert_eq!(
            network("::ffff:10.0.0.1").unwrap().to_string(),
            "10.0.0.1/32"
        );
        for value in ["", "example.com", "10.0.0.0/33", "10.0.0"] {
            assert!(network(value).is_none(), "{value}");
        }
    }
}

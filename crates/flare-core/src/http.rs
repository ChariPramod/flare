use crate::dns::Dns;
use anyhow::{Context, Result, bail, ensure};
use bytes::{Bytes, BytesMut};
use futures::StreamExt;
use reqwest::{Method, header::HeaderMap, redirect::Policy};
use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    sync::Arc,
    time::{Duration, Instant},
};
use url::{Host, Url};

pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public_v4(ip),
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(ip) => public_v4(ip),
            None => public_v6(ip),
        },
    }
}

fn public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || a == 0
        || a >= 240
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && (b == 18 || b == 19)))
}

fn public_v6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    let global = (segments[0] & 0xe000) == 0x2000;
    let documentation = segments[0] == 0x2001 && segments[1] == 0x0db8;
    let teredo_or_orchid = segments[0] == 0x2001 && segments[1] < 0x0200;
    let six_to_four = segments[0] == 0x2002;
    global && !documentation && !teredo_or_orchid && !six_to_four
}

pub struct SafeRequest {
    pub method: Method,
    pub url: Url,
    pub headers: HeaderMap,
    pub body: Bytes,
    pub timeout: Duration,
    pub max_response_bytes: usize,
    pub truncate: bool,
}

#[derive(Debug)]
pub struct SafeResponse {
    pub status: u16,
    pub headers: HeaderMap,
    pub body: Bytes,
    pub latency: Duration,
}

#[derive(Clone)]
pub struct SafeHttp {
    dns: Arc<dyn Dns>,
    allowed_origins: Arc<Vec<String>>,
}

impl SafeHttp {
    pub fn new(dns: Arc<dyn Dns>, allowed_origins: Vec<String>) -> Self {
        Self {
            dns,
            allowed_origins: Arc::new(allowed_origins),
        }
    }

    fn trusted(&self, url: &Url) -> bool {
        let origin = url.origin().ascii_serialization();
        self.allowed_origins
            .iter()
            .any(|allowed| allowed.trim_end_matches('/') == origin)
    }

    pub async fn check(&self, url: &Url) -> Result<Vec<SocketAddr>> {
        ensure!(
            matches!(url.scheme(), "http" | "https"),
            "URL must use HTTP or HTTPS"
        );
        ensure!(
            url.username().is_empty() && url.password().is_none(),
            "URL must not contain credentials"
        );
        let trusted = self.trusted(url);
        let port = url.port_or_known_default().context("URL has no port")?;
        ensure!(
            trusted || matches!(port, 80 | 443),
            "URL must use a standard port"
        );
        let ips = match url.host().context("URL has no host")? {
            Host::Ipv4(ip) => vec![IpAddr::V4(ip)],
            Host::Ipv6(ip) => vec![IpAddr::V6(ip)],
            Host::Domain("localhost") if trusted => vec![IpAddr::V4(Ipv4Addr::LOCALHOST)],
            Host::Domain(name) => self.dns.ips(name).await?,
        };
        ensure!(!ips.is_empty(), "URL host does not resolve");
        ensure!(
            trusted || ips.iter().copied().all(is_public),
            "URL resolves to a non-public address"
        );
        Ok(ips
            .into_iter()
            .map(|ip| SocketAddr::new(ip, port))
            .collect())
    }

    pub async fn send(&self, request: SafeRequest) -> Result<SafeResponse> {
        let addresses = self.check(&request.url).await?;
        let host = request.url.host_str().context("URL has no host")?;
        let client = reqwest::Client::builder()
            .redirect(Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(5))
            .timeout(request.timeout)
            .resolve_to_addrs(host, &addresses)
            .build()?;
        let started = Instant::now();
        let response = client
            .request(request.method, request.url)
            .headers(request.headers)
            .body(request.body)
            .send()
            .await?;
        let status = response.status().as_u16();
        let headers = response.headers().clone();
        let mut body = BytesMut::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            let room = request.max_response_bytes - body.len();
            if chunk.len() > room {
                if !request.truncate {
                    bail!(
                        "response exceeds the {} byte limit",
                        request.max_response_bytes
                    );
                }
                body.extend_from_slice(&chunk[..room]);
                break;
            }
            body.extend_from_slice(&chunk);
        }
        Ok(SafeResponse {
            status,
            headers,
            body: body.freeze(),
            latency: started.elapsed(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dns::FakeDns;

    #[test]
    fn only_global_addresses_are_public() {
        for ip in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "192.0.0.1",
            "198.18.0.1",
            "0.0.0.0",
            "240.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
            "2001:db8::1",
            "2002:7f00:1::",
            "64:ff9b::7f00:1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[tokio::test]
    async fn private_targets_are_refused_unless_allowed() {
        let dns = Arc::new(FakeDns::default());
        dns.set_ips("internal.example.com", &["10.0.0.5".parse().unwrap()]);
        let http = SafeHttp::new(dns, vec!["http://127.0.0.1:9999".into()]);
        let check = |url: &str| {
            let http = http.clone();
            let url = Url::parse(url).unwrap();
            async move { http.check(&url).await }
        };
        assert!(check("https://internal.example.com/").await.is_err());
        assert!(check("http://127.0.0.1/").await.is_err());
        assert!(check("ftp://example.com/").await.is_err());
        assert!(check("https://user:pass@1.1.1.1/").await.is_err());
        assert!(check("https://1.1.1.1:8443/").await.is_err());
        assert!(check("https://1.1.1.1/").await.is_ok());
        assert!(check("http://127.0.0.1:9999/hook").await.is_ok());
    }

    #[tokio::test]
    async fn one_private_answer_refuses_the_whole_name() {
        let dns = Arc::new(FakeDns::default());
        let answers = ["1.1.1.1".parse().unwrap(), "10.0.0.5".parse().unwrap()];
        dns.set_ips("mixed.example.com", &answers);
        let http = SafeHttp::new(dns, Vec::new());
        let url = Url::parse("https://mixed.example.com/").unwrap();
        let error = http.check(&url).await.unwrap_err();
        assert_eq!(error.to_string(), "URL resolves to a non-public address");
    }

    #[tokio::test]
    async fn requests_go_to_the_checked_address_and_no_further() {
        use axum::{Router, response::Redirect, routing::get};
        let router = Router::new()
            .route("/moved", get(async || Redirect::temporary("/secret")))
            .route("/secret", get(async || "secret"))
            .route("/long", get(async || "x".repeat(2000)));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let origin = format!("http://receiver.example.com:{port}");
        let dns = Arc::new(FakeDns::default());
        dns.set_ips("receiver.example.com", &["127.0.0.1".parse().unwrap()]);
        let http = SafeHttp::new(dns, vec![origin.clone()]);
        let ask = async |path: &str, truncate| {
            let request = SafeRequest {
                method: Method::GET,
                url: Url::parse(&format!("{origin}{path}")).unwrap(),
                headers: HeaderMap::new(),
                body: Bytes::new(),
                timeout: Duration::from_secs(5),
                max_response_bytes: 1000,
                truncate,
            };
            http.send(request).await
        };
        let moved = ask("/moved", false).await.unwrap();
        assert_eq!((moved.status, moved.body.len()), (307, 0));
        assert_eq!(ask("/long", true).await.unwrap().body.len(), 1000);
        let error = ask("/long", false).await.unwrap_err();
        assert_eq!(error.to_string(), "response exceeds the 1000 byte limit");
    }
}

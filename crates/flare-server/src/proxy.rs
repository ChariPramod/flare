use anyhow::{Context, Result, ensure};
use axum::{
    body::Body,
    extract::{ConnectInfo, Request},
    http::{
        HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, Version, header,
        uri::{Authority, PathAndQuery, Scheme},
    },
    response::{IntoResponse, Response},
};
use flare_core::ApiError;
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::{
    client::legacy::{Client, connect::HttpConnector},
    rt::{TokioExecutor, TokioIo},
};
use std::{net::SocketAddr, time::Duration};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const IDLE_TIMEOUT: Duration = Duration::from_secs(4);
const ROOTS: &[&str] = &["/v1", "/socket.io", "/health", "/ready", "/internal"];
const PREFIXES: &[&str] = &["/docs", "/novu"];
const OWN: &[&str] = &["/v1/auth/", "/v1/operator/"];
const HOP_BY_HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];
const FORWARDED_FOR: HeaderName = HeaderName::from_static("x-forwarded-for");
const FORWARDED_HOST: HeaderName = HeaderName::from_static("x-forwarded-host");
const FORWARDED_PROTO: HeaderName = HeaderName::from_static("x-forwarded-proto");

pub struct Proxy {
    client: Client<HttpsConnector<HttpConnector>, Body>,
    scheme: Scheme,
    authority: Authority,
    base_path: String,
    trust_forwarded: bool,
}

pub fn serves(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    if OWN.iter().any(|own| lower.starts_with(own)) {
        return false;
    }
    PREFIXES.iter().any(|prefix| path.starts_with(prefix))
        || ROOTS.iter().any(|root| {
            path.strip_prefix(root)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        })
}

impl Proxy {
    pub fn new(upstream: &str, trust_forwarded: bool) -> Result<Self> {
        let parts = upstream
            .parse::<Uri>()
            .context("FLARE_UPSTREAM_URL is invalid")?
            .into_parts();
        let scheme = parts.scheme.unwrap_or(Scheme::HTTP);
        ensure!(
            scheme == Scheme::HTTP || scheme == Scheme::HTTPS,
            "FLARE_UPSTREAM_URL must use HTTP or HTTPS"
        );
        let mut tcp = HttpConnector::new();
        tcp.set_connect_timeout(Some(CONNECT_TIMEOUT));
        tcp.set_nodelay(true);
        tcp.enforce_http(false);
        let connector = HttpsConnectorBuilder::new()
            .with_provider_and_webpki_roots(rustls::crypto::aws_lc_rs::default_provider())?
            .https_or_http()
            .enable_http1()
            .wrap_connector(tcp);
        Ok(Self {
            client: Client::builder(TokioExecutor::new())
                .pool_idle_timeout(IDLE_TIMEOUT)
                .build(connector),
            scheme,
            authority: parts.authority.context("FLARE_UPSTREAM_URL needs a host")?,
            base_path: parts
                .path_and_query
                .map(|path| path.path().trim_end_matches('/').to_owned())
                .unwrap_or_default(),
            trust_forwarded,
        })
    }

    pub async fn forward(&self, request: Request) -> Response {
        match self.send(request).await {
            Ok(response) => response,
            Err(error) => ApiError {
                source: Some(error),
                ..ApiError::new(
                    StatusCode::BAD_GATEWAY,
                    "service_unavailable",
                    "The service behind this path is temporarily unavailable.",
                )
            }
            .into_response(),
        }
    }

    fn target(&self, uri: &Uri) -> Result<Uri> {
        let path = uri.path_and_query().map_or("/", PathAndQuery::as_str);
        Ok(Uri::builder()
            .scheme(self.scheme.clone())
            .authority(self.authority.clone())
            .path_and_query(format!("{}{path}", self.base_path))
            .build()?)
    }

    async fn send(&self, mut request: Request) -> Result<Response> {
        let upgrade = requested_upgrade(request.headers());
        let downstream = upgrade.is_some().then(|| hyper::upgrade::on(&mut request));
        let peer = request
            .extensions()
            .get::<ConnectInfo<SocketAddr>>()
            .map(|ConnectInfo(peer)| *peer);
        *request.uri_mut() = self.target(request.uri())?;
        *request.version_mut() = Version::HTTP_11;
        self.rewrite_headers(request.headers_mut(), peer)?;
        if let Some(protocol) = &upgrade {
            set_upgrade(request.headers_mut(), protocol.clone());
        }
        let mut response = self.client.request(request).await?;
        let switched = response.status() == StatusCode::SWITCHING_PROTOCOLS;
        let protocol = response.headers().get(header::UPGRADE).cloned();
        remove_hop_by_hop(response.headers_mut());
        if switched {
            let downstream = downstream.context("unexpected protocol switch")?;
            let upstream = hyper::upgrade::on(&mut response);
            tokio::spawn(async move {
                if let Err(error) = tunnel(downstream, upstream).await {
                    tracing::debug!(error = %format!("{error:#}"), "upgraded connection ended");
                }
            });
            if let Some(protocol) = protocol {
                set_upgrade(response.headers_mut(), protocol);
            }
        }
        Ok(response.map(Body::new))
    }

    fn rewrite_headers(&self, headers: &mut HeaderMap, peer: Option<SocketAddr>) -> Result<()> {
        remove_hop_by_hop(headers);
        headers.remove(header::EXPECT);
        if !self.trust_forwarded {
            let forged: Vec<HeaderName> = headers
                .keys()
                .filter(|name| claims_client_identity(name.as_str()))
                .cloned()
                .collect();
            for name in forged {
                headers.remove(name);
            }
        }
        if let Some(peer) = peer {
            let ip = peer.ip().to_canonical().to_string();
            let chain: Vec<&str> = headers
                .get_all(&FORWARDED_FOR)
                .iter()
                .filter_map(|value| value.to_str().ok())
                .chain([ip.as_str()])
                .collect();
            let chain = HeaderValue::try_from(chain.join(", "))?;
            headers.insert(FORWARDED_FOR, chain);
        }
        let host = headers.remove(header::HOST);
        if let (Some(host), false) = (host, headers.contains_key(&FORWARDED_HOST)) {
            headers.insert(FORWARDED_HOST, host);
        }
        if !headers.contains_key(&FORWARDED_PROTO) {
            headers.insert(FORWARDED_PROTO, HeaderValue::from_static("http"));
        }
        Ok(())
    }
}

fn claims_client_identity(name: &str) -> bool {
    name.starts_with("x-forwarded-")
        || matches!(name, "forwarded" | "x-real-ip" | "x-flare-client-ip")
}

fn requested_upgrade(headers: &HeaderMap) -> Option<HeaderValue> {
    let wants = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|token| token.trim().eq_ignore_ascii_case("upgrade"));
    headers.get(header::UPGRADE).filter(|_| wants).cloned()
}

fn set_upgrade(headers: &mut HeaderMap, protocol: HeaderValue) {
    headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
    headers.insert(header::UPGRADE, protocol);
}

fn remove_hop_by_hop(headers: &mut HeaderMap) {
    let named: Vec<HeaderName> = headers
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|name| name.trim().parse().ok())
        .collect();
    for name in named {
        headers.remove(name);
    }
    for name in HOP_BY_HOP {
        headers.remove(*name);
    }
}

async fn tunnel(
    downstream: hyper::upgrade::OnUpgrade,
    upstream: hyper::upgrade::OnUpgrade,
) -> Result<()> {
    let (downstream, upstream) = tokio::try_join!(downstream, upstream)?;
    tokio::io::copy_bidirectional(&mut TokioIo::new(downstream), &mut TokioIo::new(upstream))
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_paths_of_the_existing_api_are_forwarded() {
        for path in [
            "/v1/emails",
            "/v1",
            "/docs",
            "/docs-json",
            "/socket.io/",
            "/novu/v1/inbox",
            "/health",
        ] {
            assert!(serves(path), "{path}");
        }
        for path in [
            "/",
            "/v10/emails",
            "/healthz",
            "/emailz",
            "/socket.iox",
            "/v1/auth/login",
            "/V1/Auth/login/",
        ] {
            assert!(!serves(path), "{path}");
        }
    }

    fn rewritten(trust: bool) -> HeaderMap {
        let proxy = Proxy::new("http://api.internal:4000/base/", trust).unwrap();
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("host", "mail.example.com"),
            ("connection", "keep-alive, X-Secret-Hop"),
            ("x-secret-hop", "1"),
            ("x-forwarded-for", "6.6.6.6"),
            ("x-forwarded-proto", "https"),
            ("x-real-ip", "6.6.6.6"),
            ("x-flare-client-ip", "6.6.6.6"),
            ("x-kept", "yes"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        let peer = "203.0.113.9:1000".parse().unwrap();
        proxy.rewrite_headers(&mut headers, Some(peer)).unwrap();
        headers
    }

    #[test]
    fn forged_forwarding_headers_are_replaced() {
        let headers = rewritten(false);
        assert_eq!(headers["x-forwarded-for"], "203.0.113.9");
        assert_eq!(headers["x-forwarded-proto"], "http");
        assert_eq!(headers["x-forwarded-host"], "mail.example.com");
        assert_eq!(headers["x-kept"], "yes");
        for gone in [
            "host",
            "connection",
            "x-secret-hop",
            "x-real-ip",
            "x-flare-client-ip",
        ] {
            assert!(!headers.contains_key(gone), "{gone}");
        }
    }

    #[test]
    fn a_trusted_ingress_extends_the_chain() {
        let headers = rewritten(true);
        assert_eq!(headers["x-forwarded-for"], "6.6.6.6, 203.0.113.9");
        assert_eq!(headers["x-forwarded-proto"], "https");
        assert_eq!(headers["x-flare-client-ip"], "6.6.6.6");
    }

    #[test]
    fn the_request_target_is_passed_through_unchanged() {
        let proxy = Proxy::new("http://api.internal:4000/base/", false).unwrap();
        let uri = "/v1/a%2Fb/../c?q='x'&y=%27".parse().unwrap();
        assert_eq!(
            proxy.target(&uri).unwrap(),
            "http://api.internal:4000/base/v1/a%2Fb/../c?q='x'&y=%27"
        );
    }
}

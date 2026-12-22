use crate::{proxy::upstream, support::Running};
use reqwest::{Client, Method, Response};
use serde_json::Value;

const WEB: &str = "http://localhost:3000";

async fn preflight(server: &Running, path: &str, method: &str) -> Response {
    Client::new()
        .request(Method::OPTIONS, server.url(path))
        .header("origin", WEB)
        .header("access-control-request-method", method)
        .header("access-control-request-headers", "authorization")
        .send()
        .await
        .unwrap()
}

#[tokio::test]
async fn sign_in_never_leaves_this_server() {
    let upstream = upstream().await;
    let server = Running::start(&[("FLARE_UPSTREAM_URL", &upstream)]).await;
    let http = Client::new();
    for path in ["/v1/auth/unknown", "/v1/AUTH/login", "/v1/Auth/login"] {
        let answer = http.post(server.url(path)).send().await.unwrap();
        assert_eq!(answer.status(), 404, "{path}");
    }
    let config = http.get(server.url("/v1/auth/config")).send().await;
    let config: Value = config.unwrap().json().await.unwrap();
    assert_eq!(config["oidc_url"], Value::Null);
    server.stop().await;
}

#[tokio::test]
async fn proofs_are_checked_where_the_request_is_answered() {
    let upstream = upstream().await;
    let server = Running::start(&[
        ("FLARE_UPSTREAM_URL", &upstream),
        (
            "FLARE_DASHBOARD_PROXY_SECRET",
            "fdp_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=",
        ),
    ])
    .await;
    let call = async |path: &str| {
        Client::new()
            .get(server.url(path))
            .bearer_auth(&server.test.key)
            .header("x-flare-proxy-version", "1")
            .send()
            .await
            .unwrap()
    };
    for path in ["/v1/environments", "/v1/auth/config", "/emails"] {
        let refused = call(path).await;
        assert_eq!(refused.status(), 401, "{path}");
        assert_eq!(refused.headers()["x-flare-proxy-error"], "invalid-proof");
    }
    let forwarded: Value = call("/v1/not-moved").await.json().await.unwrap();
    assert_eq!(forwarded["headers"]["x-flare-proxy-version"], "1");
    server.stop().await;
}

#[tokio::test]
async fn transfers_have_their_own_preflight() {
    let upstream = upstream().await;
    let server = Running::start(&[("FLARE_UPSTREAM_URL", &upstream)]).await;
    for path in ["/v1/browser-transfers", "/v1/emails"] {
        let answer = preflight(&server, path, "POST").await;
        assert_eq!(answer.status(), 204);
        assert_eq!(answer.headers()["access-control-allow-origin"], WEB);
        assert!(
            !answer
                .headers()
                .contains_key("access-control-allow-credentials")
        );
    }
    let ordinary = preflight(&server, "/v1/environments", "GET").await;
    assert_eq!(
        ordinary.headers()["access-control-allow-credentials"],
        "true"
    );
    let send = async |path: &str| {
        Client::new()
            .post(server.url(path))
            .bearer_auth("fbt_token")
            .send()
            .await
            .unwrap()
    };
    let refused = send("/v1/browser-transfers").await;
    assert_eq!(refused.status(), 401);
    let forwarded: Value = send("/v1/not-moved").await.json().await.unwrap();
    assert_eq!(forwarded["headers"]["authorization"], "Bearer fbt_token");
    server.stop().await;
}

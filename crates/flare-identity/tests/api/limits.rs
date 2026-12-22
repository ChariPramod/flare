use crate::shared::Api;
use flare_identity::limits::take;
use serde_json::json;

async fn strict() -> Api {
    Api::with_env(&[("AUTH_RATE_LIMIT", "0.5"), ("AUTH_RATE_BURST", "3")]).await
}

#[tokio::test]
async fn sign_in_routes_share_one_limit_for_each_address() {
    let api = strict().await;
    let login = json!({"email": "a@example.com", "password": "x"});
    api.public("POST", "/v1/auth/login", login)
        .await
        .expect(401);
    api.public("POST", "/v1/auth/login", json!({}))
        .await
        .expect(400);
    let last = api.public("GET", "/v1/auth/config", json!({})).await;
    assert_eq!(last.headers["ratelimit-limit"], "3");
    assert_eq!(last.headers["ratelimit-remaining"], "0");
    last.expect(200);
    let refused = api.public("GET", "/v1/auth/config", json!({})).await;
    assert_eq!(refused.headers["retry-after"], "2");
    refused.expect(429);
    api.execute("update rate_buckets set updated_at = updated_at - interval '2 seconds'")
        .await;
    api.public("GET", "/v1/auth/config", json!({}))
        .await
        .expect(200);
    api.public("GET", "/v1/auth/config", json!({}))
        .await
        .expect(429);
    api.call("GET", "/v1/environments", None).await.expect(200);
}

#[tokio::test]
async fn a_bucket_never_gives_more_than_its_burst() {
    let api = Api::new().await;
    let app = &api.test.app;
    let mut attempts = tokio::task::JoinSet::new();
    for _ in 0..20 {
        let app = app.clone();
        attempts.spawn(async move { take(&app, "k", 0.001, 5).await.unwrap().retry_after });
    }
    let allowed = attempts
        .join_all()
        .await
        .iter()
        .filter(|retry| retry.is_none())
        .count();
    assert_eq!(allowed, 5);
    api.execute("update rate_buckets set updated_at = updated_at - interval '1 year'")
        .await;
    assert_eq!(take(app, "k", 0.001, 5).await.unwrap().remaining, 4);
    assert_eq!(take(app, "other", 0.001, 5).await.unwrap().remaining, 4);
}

#[tokio::test]
async fn sign_in_is_closed_while_the_limiter_does_not_work() {
    let api = Api::new().await;
    api.execute("alter table rate_buckets rename to away").await;
    let closed = api.public("GET", "/v1/auth/config", json!({})).await;
    assert_eq!(closed.headers["retry-after"], "1");
    closed.expect(503);
    let api = Api::with_env(&[("AUTH_RATE_LIMIT", "fast")]).await;
    api.public("GET", "/v1/auth/config", json!({}))
        .await
        .expect(503);
}

#[tokio::test]
async fn old_buckets_and_tokens_are_forgotten() {
    let api = Api::new().await;
    for key in ["old", "new"] {
        take(&api.test.app, key, 0.001, 5).await.unwrap();
    }
    api.execute("update rate_buckets set full_at = now() where key = 'old'")
        .await;
    api.execute("insert into one_time_tokens(purpose, token_hash, expires_at) values ('oidc_state', 'a', now()), ('oidc_state', 'b', now() + interval '1 minute')").await;
    api.run_job("forget-one-time-tokens").await;
    let left: String = api
        .value("select (select string_agg(key, ',') from rate_buckets) || (select string_agg(token_hash, ',') from one_time_tokens)")
        .await;
    assert_eq!(left, "newb");
}

#[tokio::test]
async fn an_ipv6_customer_has_one_limit_for_all_of_its_addresses() {
    use axum::{body::Body, extract::ConnectInfo, http::Request};
    use tower::ServiceExt;
    let api = strict().await;
    let ask = async |address: &str| {
        let mut request = Request::get("/v1/auth/config").body(Body::empty()).unwrap();
        let peer = std::net::SocketAddr::new(address.parse().unwrap(), 1);
        request.extensions_mut().insert(ConnectInfo(peer));
        let response = api.router.clone().oneshot(request).await.unwrap();
        response.status().as_u16()
    };
    for address in ["2001:db8:0:1::1", "2001:db8:0:1::2", "2001:db8:0:1:ffff::3"] {
        assert_eq!(ask(address).await, 200, "{address}");
    }
    assert_eq!(ask("2001:db8:0:1:abcd::4").await, 429);
    assert_eq!(ask("2001:db8:0:2::1").await, 200);
    assert_eq!(ask("203.0.113.1").await, 200);
}

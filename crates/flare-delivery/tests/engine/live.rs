use crate::{server::MailServer, support::run_job};
use flare_core::testing::{TestApp, dkim_pair};
use flare_delivery::transports::Transports;
use serde_json::{Value, json};
use std::net::{IpAddr, Ipv4Addr};
use uuid::Uuid;

pub fn relay(id: &str, port: u16) -> Value {
    json!({"id": id, "kind": "smtp", "server_id": id, "pool_id": "pool", "credential_version": "v1",
        "host": "127.0.0.1", "port": port, "secure": false, "delivery_tls_required": false})
}

fn direct() -> Value {
    json!({"id": "direct-main", "kind": "direct", "server_id": "server", "pool_id": "pool",
        "credential_version": "v1", "helo_name": "mx.flare.test", "source_ips": ["8.8.8.8"]})
}

pub async fn with_transports(transports: &[Value], extra: &[(&str, &str)]) -> TestApp {
    let definitions = json!(transports).to_string();
    let mut env = vec![
        ("MAIL_TRANSPORTS", definitions.as_str()),
        ("MAIL_DEFAULT_DELIVERY_MODE", "live"),
    ];
    env.extend(extra);
    let test = TestApp::with_env(&env).await;
    let ids: Vec<&str> = transports
        .iter()
        .map(|transport| transport["id"].as_str().unwrap())
        .collect();
    bind_route(&test, &ids).await;
    test
}

pub async fn bind_route(test: &TestApp, ids: &[&str]) -> Uuid {
    let transports = Transports::from_config(&test.app.config).unwrap();
    let identities: Vec<_> = ids
        .iter()
        .map(|id| transports.find(id).unwrap().identity.clone())
        .collect();
    let route_id = Uuid::new_v4();
    sqlx::query(
        "insert into mail_routes(id, revision, name, traffic_class, trust_tier, transport_instances,
            instance_snapshot, physical_ips, verified_at, created_by)
         values ($1, 1, 'Main', 'transactional', 'customer', $2, $3, '[\"8.8.8.8\"]', now(), 'test')",
    )
    .bind(route_id)
    .bind(json!(ids))
    .bind(json!(identities))
    .execute(&test.app.db)
    .await
    .unwrap();
    sqlx::query("update sending_policies set route_bindings = $1")
        .bind(json!({"transactional": {"id": route_id, "revision": 1}}))
        .execute(&test.app.db)
        .await
        .unwrap();
    route_id
}

pub async fn through_relay() -> (TestApp, MailServer) {
    let server = MailServer::start().await;
    let test = with_transports(&[relay("relay-main", server.port)], &[]).await;
    (test, server)
}

pub async fn directly() -> (TestApp, MailServer) {
    let server = MailServer::start().await;
    (directly_to(server.port).await, server)
}

pub async fn directly_to(port: u16) -> TestApp {
    let port = port.to_string();
    let extra = [
        ("MAIL_DIRECT_PORT", port.as_str()),
        ("MAIL_DIRECT_ALLOW_PRIVATE_IPS", "true"),
    ];
    let test = with_transports(&[direct()], &extra).await;
    for domain in ["example.org", "example.net"] {
        test.dns.set_mx(domain, &[(10, "mx.example.org")]);
    }
    let local = IpAddr::V4(Ipv4Addr::LOCALHOST);
    test.dns.set_ips("mx.example.org", &[local]);
    test
}

pub fn publish_dns(test: &TestApp) {
    let key = format!("v=DKIM1; k=rsa; p={}", dkim_pair().public_key);
    test.dns
        .set_txt("flaretest._domainkey.example.com", &[&key]);
    test.dns
        .set_txt("_dmarc.example.com", &["v=DMARC1; p=none"]);
    test.dns
        .set_txt("mx.flare.test", &["v=spf1 ip4:8.8.8.8 -all"]);
}

pub async fn dispatch(test: &TestApp) {
    run_job(&test.app, "mail-dispatch").await;
}

pub async fn dispatch_again(test: &TestApp, id: Uuid) {
    sqlx::query("update messages set next_attempt_at = now() where id = $1")
        .bind(id)
        .execute(&test.app.db)
        .await
        .unwrap();
    dispatch(test).await;
}

pub async fn attempts(test: &TestApp, id: Uuid) -> Vec<(String, String, Value)> {
    sqlx::query_as(
        "select instance_id, status, recipients from transport_attempts where message_id = $1 order by ordinal",
    )
    .bind(id)
    .fetch_all(&test.app.db)
    .await
    .unwrap()
}

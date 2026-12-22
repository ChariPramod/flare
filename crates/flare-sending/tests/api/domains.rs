use crate::shared::{Api, email, ids};
use anyhow::{Result, bail};
use axum::http::StatusCode;
use flare_core::dns::{Dns, Mx};
use serde_json::{Value, json};
use std::{net::IpAddr, sync::Arc};
use uuid::Uuid;

struct Outage;

#[async_trait::async_trait]
impl Dns for Outage {
    async fn txt(&self, _: &str) -> Result<Vec<String>> {
        bail!("timed out")
    }
    async fn mx(&self, _: &str) -> Result<Vec<Mx>> {
        bail!("timed out")
    }
    async fn cname(&self, _: &str) -> Result<Option<String>> {
        bail!("timed out")
    }
    async fn ips(&self, _: &str) -> Result<Vec<IpAddr>> {
        bail!("timed out")
    }
}

fn path(domain: &Value) -> String {
    format!("/domains/{}", domain["id"].as_str().unwrap())
}

fn records(domain: &Value) -> impl DoubleEndedIterator<Item = &Value> {
    domain["records"]
        .as_array()
        .unwrap()
        .iter()
        .chain([&domain["dmarc"]])
}

fn record<'a>(domain: &'a Value, label: &str, kind: &str) -> &'a Value {
    records(domain)
        .rev()
        .find(|record| record["record"] == label && record["type"] == kind)
        .unwrap_or_else(|| panic!("no {label} {kind} in {domain}"))
}

fn publish(api: &Api, domain: &Value) {
    for record in records(domain) {
        let host = record["host"].as_str().unwrap();
        let value = record["value"].as_str().unwrap();
        match record["type"].as_str().unwrap() {
            "TXT" => api.test.dns.set_txt(host, &[value]),
            "MX" => api.test.dns.set_mx(host, &[(10, value)]),
            _ => api.test.dns.set_cname(host, value),
        }
    }
}

async fn due(api: &Api) {
    api.execute("update domains set next_check_at = now()")
        .await;
    let (first, second) = tokio::join!(api.run_job("check-domains"), api.run_job("check-domains"));
    assert!(first + second > 0);
}

async fn events(api: &Api, kind: &str) -> i64 {
    sqlx::query_scalar("select count(*) from event_outbox where type = $1")
        .bind(kind)
        .fetch_one(&api.test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_domain_is_created_published_and_verified() {
    let api = Api::new().await;
    let domain = api
        .post(
            "/domains",
            json!({"name": "Mail.Acme.com", "customReturnPath": "outbound", "open_tracking": true,
                "tracking_subdomain": "links", "tls": "enforced", "capabilities": {"receiving": "enabled"}}),
            201,
        )
        .await;
    assert_eq!(domain["object"], "domain");
    assert_eq!(domain["name"], "mail.acme.com");
    assert_eq!(domain["status"], "not_started");
    assert_eq!(domain["region"], "us-east-1");
    assert_eq!(domain["tls"], "enforced");
    assert_eq!(
        domain["capabilities"],
        json!({"sending": "enabled", "receiving": "enabled"})
    );
    assert_eq!(domain["tracking_subdomain"], "links");
    let dkim = record(&domain, "DKIM", "TXT");
    assert!(dkim["name"].as_str().unwrap().ends_with("._domainkey.mail"));
    assert_eq!(
        (&dkim["ttl"], &dkim["status"]),
        (&json!("Auto"), &json!("not_started"))
    );
    let bounces = record(&domain, "SPF", "MX");
    assert_eq!(
        (&bounces["name"], &bounces["priority"]),
        (&json!("outbound.mail"), &json!(10))
    );
    assert_eq!(record(&domain, "SPF", "TXT")["name"], "outbound.mail");
    assert_eq!(record(&domain, "Tracking", "CNAME")["name"], "links.mail");
    assert_eq!(record(&domain, "Receiving", "MX")["name"], "mail");
    assert_eq!(
        record(&domain, "DMARC", "TXT")["host"],
        "_dmarc.mail.acme.com"
    );
    let verify = format!("{}/verify", path(&domain));
    let pending = api.post(&verify, json!({}), 200).await;
    assert_eq!(pending["status"], "pending");
    assert!(
        record(&pending, "DKIM", "TXT")["problem"]
            .as_str()
            .unwrap()
            .contains("No TXT record exists")
    );
    publish(&api, &domain);
    due(&api).await;
    let verified = api.get(&path(&domain)).await;
    assert_eq!(verified["status"], "verified", "{verified}");
    assert!(verified["verified_at"].is_string());
    assert!(record(&verified, "DKIM", "TXT").get("problem").is_none());
    assert_eq!(events(&api, "domain.created").await, 1);
    assert_eq!(events(&api, "domain.updated").await, 2);
    due(&api).await;
    assert_eq!(events(&api, "domain.updated").await, 2);
    let evidence: Value =
        sqlx::query_scalar("select dmarc_evidence from domains where name = 'mail.acme.com'")
            .fetch_one(&api.test.app.db)
            .await
            .unwrap();
    assert_eq!(
        (&evidence["status"], &evidence["policy"]),
        (&json!("verified"), &json!("none"))
    );
    let listed = api.get("/domains").await;
    assert_eq!(ids(&listed).len(), 2);
    assert!(listed["data"][0].get("records").is_none());
}

#[tokio::test]
async fn postal_deployments_get_the_records_postal_needs() {
    let api = Api::with_env(&[
        ("MAIL_TRANSPORTS", r#"[{"id": "main", "kind": "postal"}]"#),
        ("POSTAL_HOSTNAME", "postal.acme.net"),
    ])
    .await;
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    let spf = record(&domain, "SPF", "TXT");
    assert_eq!(
        (&spf["name"], &spf["value"]),
        (&json!("@"), &json!("v=spf1 include:postal.acme.net ~all"))
    );
    let bounces = record(&domain, "SPF", "CNAME");
    assert_eq!(
        (&bounces["name"], &bounces["value"]),
        (&json!("psrp"), &json!("postal.acme.net"))
    );
}

#[tokio::test]
async fn unusable_domains_are_refused() {
    let api = Api::new().await;
    for body in [
        json!({}),
        json!({"name": "https://acme.com"}),
        json!({"name": "localhost"}),
        json!({"name": "co.uk"}),
        json!({"name": "acme.com", "tls": "maybe"}),
        json!({"name": "acme.com", "region": "us east"}),
        json!({"name": "acme.com", "custom_return_path": "a.b"}),
        json!({"name": "acme.com", "click_tracking": true, "tracking_subdomain": "send"}),
        json!({"name": "acme.com", "capabilities": {"sending": "disabled"}}),
    ] {
        let refused = api.call("POST", "/domains", Some(body.clone())).await;
        assert_eq!(refused.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }
    let twice = api
        .post("/domains", json!({"name": "example.com"}), 403)
        .await;
    assert_eq!(
        twice["message"],
        "The `example.com` domain has been registered already."
    );
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    let forge = api
        .post(&format!("{}/forge", path(&domain)), json!({}), 422)
        .await;
    assert_eq!(forge["name"], "forge_unavailable");
    assert!(forge["hint"].as_str().unwrap().contains("dkim/rotate"));
    let link = api
        .call("GET", &format!("{}/connect-link", path(&domain)), None)
        .await
        .expect(422);
    assert!(link["hint"].as_str().unwrap().contains("/dns"));
    api.post(
        &format!("{}/verify", path(&domain)),
        json!({"scope": ["forge"]}),
        409,
    )
    .await;
}

#[tokio::test]
async fn every_mistake_in_dns_is_explained() {
    let api = Api::new().await;
    let dns = &api.test.dns;
    let domain = api
        .post("/domains", json!({"name": "acme.com", "click_tracking": true, "capabilities": {"receiving": "enabled"}}), 201)
        .await;
    let dkim = record(&domain, "DKIM", "TXT");
    let (host, value) = (
        dkim["host"].as_str().unwrap(),
        dkim["value"].as_str().unwrap(),
    );
    dns.set_txt(host, &[&value[..255]]);
    dns.set_txt("send.acme.com", &["v=spf1 a ~all", "v=spf1 mx ~all"]);
    dns.set_mx("send.acme.com.acme.com", &[(10, "mx.flare.test")]);
    dns.set_mx("acme.com", &[(1, "aspmx.l.google.com")]);
    let tracking = record(&domain, "Tracking", "CNAME")["value"]
        .as_str()
        .unwrap();
    dns.set_cname("track.acme.com", &format!("{tracking}.acme.com"));
    dns.set_txt("_dmarc.acme.com", &["v=DMARC1; p=sometimes"]);
    let checked = api
        .post(&format!("{}/verify", path(&domain)), json!({}), 200)
        .await;
    for (label, kind, expected) in [
        ("DKIM", "TXT", "cut off at 255 characters"),
        ("SPF", "TXT", "Two SPF records exist"),
        ("SPF", "MX", "entered twice, as send.acme.com.acme.com"),
        ("Receiving", "MX", "goes to aspmx.l.google.com"),
        ("Tracking", "CNAME", "with a dot at the end"),
        ("DMARC", "TXT", "is not valid"),
    ] {
        let problem = record(&checked, label, kind)["problem"].as_str().unwrap();
        assert!(problem.contains(expected), "{label} {kind}: {problem}");
    }
    for (label, kind, change, expected) in [
        ("DKIM", "TXT", "replace", value),
        ("SPF", "MX", "add", "mx.flare.test"),
        ("Receiving", "MX", "replace", "mx.flare.test"),
        ("Tracking", "CNAME", "replace", &format!("{tracking}.")),
        ("DMARC", "TXT", "replace", "v=DMARC1; p=none"),
    ] {
        let wrong = record(&checked, label, kind);
        assert_eq!(wrong["change"], change, "{wrong}");
        assert_eq!(wrong["expected"], expected, "{wrong}");
    }
    let spf = record(&checked, "SPF", "TXT");
    assert_eq!(spf["change"], "remove_others");
    assert!(
        spf["expected"]
            .as_str()
            .unwrap()
            .starts_with("v=spf1 a mx ")
    );
    assert_eq!(
        record(&checked, "DKIM", "TXT")["found"],
        json!([&value[..255]])
    );
}

#[tokio::test]
async fn an_outage_never_stops_a_verified_domain_but_lost_dns_does() {
    let mut api = Api::new().await;
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    publish(&api, &domain);
    due(&api).await;
    let working = std::mem::replace(&mut api.test.app.dns, Arc::new(Outage));
    for _ in 0..5 {
        due(&api).await;
    }
    let outage = api.get(&path(&domain)).await;
    assert_eq!(outage["status"], "verified");
    api.test.app.dns = working;
    api.test.dns.set_txt(
        record(&domain, "DKIM", "TXT")["host"].as_str().unwrap(),
        &[],
    );
    let mut seen = Vec::new();
    for _ in 0..3 {
        due(&api).await;
        seen.push(
            api.get(&path(&domain)).await["status"]
                .as_str()
                .unwrap()
                .to_owned(),
        );
    }
    assert_eq!(seen, ["partially_failed", "partially_failed", "failed"]);
    publish(&api, &domain);
    due(&api).await;
    assert_eq!(api.get(&path(&domain)).await["status"], "verified");
}

#[tokio::test]
async fn asking_for_checks_does_not_keep_a_lost_domain() {
    let api = Api::new().await;
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    publish(&api, &domain);
    due(&api).await;
    api.test.dns.set_txt(
        record(&domain, "DKIM", "TXT")["host"].as_str().unwrap(),
        &[],
    );
    let next_check = || async {
        sqlx::query_scalar::<_, chrono::DateTime<chrono::Utc>>(
            "select next_check_at from domains where name = 'acme.com'",
        )
        .fetch_one(&api.test.app.db)
        .await
        .unwrap()
    };
    let verify = format!("{}/verify", path(&domain));
    for _ in 0..3 {
        due(&api).await;
        let planned = next_check().await;
        api.post(&verify, json!({}), 200).await;
        assert!(next_check().await <= planned);
    }
    let events: i64 = sqlx::query_scalar(
        "select count(*) from event_outbox where type = 'domain.updated' and data->>'status' = 'failed'",
    )
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    assert_eq!(events, 1);
    assert_ne!(api.get(&path(&domain)).await["status"], "verified");
}

#[tokio::test]
async fn changes_keep_what_was_already_verified() {
    let api = Api::new().await;
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    publish(&api, &domain);
    due(&api).await;
    let changed = api
        .call("PATCH", &path(&domain), Some(json!({"click_tracking": true, "tls": "enforced", "capabilities": {"receiving": "enabled"}})))
        .await
        .expect(200);
    assert_eq!(
        (&changed["object"], &changed["id"]),
        (&json!("domain"), &domain["id"])
    );
    assert_eq!(changed["status"], "partially_verified");
    assert_eq!(record(&changed, "DKIM", "TXT")["status"], "verified");
    assert_eq!(record(&changed, "Tracking", "CNAME")["status"], "pending");
    publish(&api, &changed);
    due(&api).await;
    assert_eq!(api.get(&path(&domain)).await["status"], "verified");
    api.call(
        "PATCH",
        &path(&domain),
        Some(json!({"capabilities": {"sending": "disabled", "receiving": "disabled"}})),
    )
    .await
    .expect(422);
}

#[tokio::test]
async fn a_new_dkim_key_takes_over_once_its_record_is_visible() {
    let api = Api::new().await;
    let domain = api.post("/domains", json!({"name": "acme.com"}), 201).await;
    publish(&api, &domain);
    due(&api).await;
    let signer = async |api: &Api| {
        let id = api.send(json!({"from": "team@acme.com"})).await;
        let raw = api.get(&format!("/emails/{id}/content")).await;
        let raw = raw["raw"]
            .as_str()
            .unwrap()
            .replace("\r\n", "")
            .replace(['\t', ' '], "");
        raw.split("s=")
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_owned()
    };
    let old = signer(&api).await;
    let rotate = format!("{}/dkim/rotate", path(&domain));
    let rotating = api.post(&rotate, json!({}), 200).await;
    let new = rotating["dkim_rotation"]["selector"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(rotating["dkim_rotation"]["current_selector"], old);
    assert_eq!(rotating["status"], "verified");
    assert_eq!(
        api.post(&rotate, json!({}), 200).await["dkim_rotation"]["selector"],
        new
    );
    due(&api).await;
    assert_eq!(signer(&api).await, old);
    publish(&api, &rotating);
    due(&api).await;
    let rotated = api.get(&path(&domain)).await;
    assert_eq!(rotated["status"], "verified");
    assert!(rotated.get("dkim_rotation").is_none());
    assert!(
        record(&rotated, "DKIM", "TXT")["host"]
            .as_str()
            .unwrap()
            .starts_with(&new)
    );
    assert_eq!(
        rotated["records"].as_array().unwrap().len(),
        domain["records"].as_array().unwrap().len()
    );
    assert_eq!(signer(&api).await, new);
}

async fn deletion_actors(api: &Api) -> Vec<String> {
    sqlx::query_scalar("select actor from event_outbox where type = 'domain.deleted'")
        .fetch_all(&api.test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_claim_moves_a_domain_only_with_proof_and_after_the_safety_checks() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let name = json!({"name": "globex.com"});
    let refused = api.post("/domains", name.clone(), 403).await;
    assert!(refused["hint"].as_str().unwrap().contains("/domains/claim"));
    api.post("/domains/claim", json!({"name": "unclaimed.com"}), 422)
        .await;
    let claim = api.post("/domains/claim", name.clone(), 201).await;
    assert_eq!(claim["object"], "domain_claim");
    assert_eq!(claim["status"], "pending");
    assert_eq!(claim, api.post("/domains/claim", name, 200).await);
    let placeholder = format!("/domains/{}", claim["domain_id"].as_str().unwrap());
    let domain = api.get(&placeholder).await;
    publish(&api, &domain);
    let early = api
        .post(&format!("{placeholder}/verify"), json!({}), 200)
        .await;
    assert_eq!(early["status"], "pending");
    assert!(
        record(&early, "DKIM", "TXT")["problem"]
            .as_str()
            .unwrap()
            .contains("/domains/claim")
    );
    let verify = format!("{placeholder}/claim/verify");
    let unproven = api.post(&verify, json!({}), 200).await;
    assert_eq!(unproven["status"], "pending");
    assert!(unproven["failure_reason"].is_string());
    api.test.dns.set_txt(
        "globex.com",
        &["v=spf1 -all", claim["record"]["value"].as_str().unwrap()],
    );
    let blocked = api.post(&verify, json!({}), 200).await;
    assert_eq!(
        (&blocked["status"], &blocked["blocked_reason"]),
        (&json!("blocked"), &json!("grace_period"))
    );
    api.call_as(
        &stranger.key,
        "GET",
        &format!("/domains/{}", stranger.domain_id),
        None,
    )
    .await
    .expect(200);
    api.execute(
        "update domains set verified_at = now() - interval '4 days' where name = 'globex.com'",
    )
    .await;
    let completed = api.post(&verify, json!({}), 200).await;
    assert_eq!(completed["status"], "completed", "{completed}");
    assert_eq!(deletion_actors(&api).await, ["system"]);
    api.call_as(
        &stranger.key,
        "GET",
        &format!("/domains/{}", stranger.domain_id),
        None,
    )
    .await
    .expect(404);
    api.run_job("check-domains").await;
    assert_eq!(api.get(&placeholder).await["status"], "verified");
    assert_eq!(
        api.get(&format!("{placeholder}/claim")).await["status"],
        "completed"
    );
}

#[tokio::test]
async fn deleting_a_domain_waits_for_its_mail_and_frees_the_name() {
    let api = Api::new().await;
    let domain = format!("/domains/{}", api.test.domain_id);
    let (_, sender) = api
        .test
        .create_key(
            api.test.tenant(),
            "sending_access",
            Some(api.test.domain_id),
        )
        .await;
    let id = api.send(json!({"scheduled_at": "in 1 hour"})).await;
    api.execute("update messages set sandbox = false").await;
    let busy = api.call("DELETE", &domain, None).await.expect(409);
    assert_eq!(busy["name"], "domain_in_use");
    api.execute("update messages set sandbox = true").await;
    let deleted = api.call("DELETE", &domain, None).await.expect(200);
    assert_eq!(
        deleted,
        json!({"object": "domain", "id": api.test.domain_id, "deleted": true})
    );
    api.call("GET", &domain, None).await.expect(404);
    api.call("DELETE", &domain, None).await.expect(404);
    assert!(ids(&api.get("/domains").await).is_empty());
    api.call_as(&sender, "POST", "/emails", Some(email(json!({}))))
        .await
        .expect(401);
    assert_eq!(
        api.get(&format!("/emails/{id}")).await["from"],
        "Acme <team@example.com>"
    );
    let again = api
        .post("/domains", json!({"name": "example.com"}), 201)
        .await;
    assert_ne!(again["id"], json!(api.test.domain_id));
    let key = format!("api_key:{}", api.test.key_id);
    assert_eq!(deletion_actors(&api).await, [key]);
}

#[tokio::test]
async fn the_zone_file_holds_only_what_is_safe_to_import() {
    let api = Api::new().await;
    let domain = api
        .post(
            "/domains",
            json!({"name": "mail.acme.com", "capabilities": {"receiving": "enabled"}}),
            201,
        )
        .await;
    let dns = &api.test.dns;
    dns.set_ns(
        "acme.com",
        &["ada.ns.cloudflare.com", "bob.ns.cloudflare.com"],
    );
    dns.set_txt("_dmarc.mail.acme.com", &["v=DMARC1; p=reject"]);
    dns.set_mx("mail.acme.com", &[(1, "mx.google.com")]);
    let export = api.get(&format!("{}/dns", path(&domain))).await;
    assert_eq!(export["zone"], "acme.com");
    assert_eq!(export["provider"]["name"], "Cloudflare");
    assert!(
        export["provider"]["url"]
            .as_str()
            .unwrap()
            .starts_with("https://dash.cloudflare.com")
    );
    let file = export["zone_file"].as_str().unwrap();
    let line = |start: &str| {
        file.lines()
            .find(|line| line.starts_with(start))
            .unwrap_or_default()
    };
    let dkim = line(record(&domain, "DKIM", "TXT")["host"].as_str().unwrap());
    let parts: Vec<&str> = dkim.split('"').skip(1).step_by(2).collect();
    assert_eq!(
        parts.concat(),
        record(&domain, "DKIM", "TXT")["value"].as_str().unwrap()
    );
    assert!(parts.iter().all(|part| part.len() <= 255));
    assert_eq!(
        line("send.mail.acme.com. 3600 IN MX"),
        "send.mail.acme.com. 3600 IN MX 10 mx.flare.test."
    );
    assert_eq!(
        line("_dmarc"),
        "_dmarc.mail.acme.com. 3600 IN TXT \"v=DMARC1; p=reject\""
    );
    assert!(line("; mail.acme.com:").contains("mx.google.com"), "{file}");
    let path = format!("{}/zone-file", path(&domain));
    let plain = api.call("GET", &path, None).await;
    assert_eq!(plain.status, 200);
    assert_eq!(plain.headers["content-type"], "text/dns; charset=utf-8");
    assert_eq!(
        plain.headers["content-disposition"],
        "attachment; filename=\"mail.acme.com.zone\""
    );
    let text = String::from_utf8(plain.bytes.to_vec()).unwrap();
    assert_eq!(text, format!("$ORIGIN acme.com.\n$TTL 3600\n{file}"));
    let stranger = api.stranger_key().await;
    let foreign = api.call_as(&stranger, "GET", &path, None).await;
    assert_eq!(foreign.status, 404);
}

#[tokio::test]
async fn health_joins_dns_checks_with_thirty_days_of_results() {
    let api = Api::new().await;
    let domain = format!("/domains/{}", api.test.domain_id);
    let health = api.get(&format!("{domain}/health")).await;
    assert_eq!(health["checks"]["dkim"], "fail", "{health}");
    let findings = health["findings"].as_array().unwrap();
    let spf = findings
        .iter()
        .find(|item| item["id"] == "spf_missing")
        .unwrap();
    assert!(!spf["fix"].as_str().unwrap().contains("v=spf1"), "{spf}");
    assert_eq!(health["reputation"]["status"], "not_enough_data");
    api.test.dns.set_txt(
        "_dmarc.example.com",
        &["v=DMARC1; p=reject; rua=mailto:d@example.com"],
    );
    let id = api.send(json!({})).await;
    api.execute("update messages set sandbox = false").await;
    sqlx::query(
        "insert into message_recipients(org_id, environment_id, message_id, address, kind, status, sent_at, delivered_at, bounced_at)
         select $1, $2, $3, n || '@example.org', 'to', 'delivered', now(), case when n > 10 then now() end, case when n <= 10 then now() end
         from generate_series(1, 200) n",
    )
    .bind(api.test.org_id)
    .bind(api.test.development)
    .bind(id)
    .execute(&api.test.app.db)
    .await
    .unwrap();
    let health = api.get(&format!("{domain}/health")).await;
    assert_eq!(health["checks"]["dmarc"], "pass", "{health}");
    assert_eq!(health["reputation"]["status"], "critical");
    assert_eq!(health["reputation"]["bounce_rate"], 0.05);
    assert_eq!(health["reputation"]["complaint_rate"], 0.0);
}

#[tokio::test]
async fn another_tenant_cannot_touch_a_domain() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let domain = format!("/domains/{}", stranger.domain_id);
    let before: Value = sqlx::query_scalar("select to_jsonb(d) from domains d where id = $1")
        .bind(stranger.domain_id)
        .fetch_one(&api.test.app.db)
        .await
        .unwrap();
    for (method, suffix) in [
        ("GET", ""),
        ("PATCH", ""),
        ("DELETE", ""),
        ("POST", "/verify"),
        ("GET", "/claim"),
        ("POST", "/claim/verify"),
        ("GET", "/dns"),
        ("GET", "/health"),
        ("POST", "/dkim/rotate"),
        ("POST", "/forge"),
        ("GET", "/connect-link"),
    ] {
        let response = api
            .call(method, &format!("{domain}{suffix}"), Some(json!({})))
            .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {suffix}");
    }
    let after: Value = sqlx::query_scalar("select to_jsonb(d) from domains d where id = $1")
        .bind(stranger.domain_id)
        .fetch_one(&api.test.app.db)
        .await
        .unwrap();
    assert_eq!(before, after);
    let (_, sender) = api
        .test
        .create_key(api.test.tenant(), "sending_access", None)
        .await;
    api.call_as(&sender, "GET", "/domains", None)
        .await
        .expect(401);
    api.call("GET", &format!("/domains/{}", Uuid::new_v4()), None)
        .await
        .expect(404);
}

#[tokio::test]
async fn an_installation_with_a_region_tells_the_truth_about_it() {
    let api = Api::with_env(&[("FLARE_REGION", "eu-london")]).await;
    let silent = api
        .post("/domains", json!({"name": "one.example.com"}), 201)
        .await;
    assert_eq!(silent["region"], "eu-london");
    let same = api
        .post(
            "/domains",
            json!({"name": "two.example.com", "region": "eu-london"}),
            201,
        )
        .await;
    assert_eq!(same["region"], "eu-london");
    let elsewhere = api
        .post(
            "/domains",
            json!({"name": "three.example.com", "region": "eu-west-1"}),
            422,
        )
        .await;
    assert_eq!(
        elsewhere["message"],
        "Mail is sent from `eu-london` here. Use that `region`, or leave it out."
    );
}

use crate::support::{Fixture, ids, letter};
use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{
    Tenant,
    dns::{Dns, FakeDns, Mx},
};
use flare_inbox::jobs;
use serde_json::{Value, json};
use std::{
    future::pending,
    net::IpAddr,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::time::sleep;

const MIB: usize = 1024 * 1024;

struct PartlyDead(Arc<FakeDns>);

impl PartlyDead {
    async fn reach(&self, name: &str) {
        if name.contains("dead") {
            pending::<()>().await;
        }
    }
}

#[async_trait]
impl Dns for PartlyDead {
    async fn txt(&self, name: &str) -> anyhow::Result<Vec<String>> {
        self.reach(name).await;
        self.0.txt(name).await
    }

    async fn mx(&self, name: &str) -> anyhow::Result<Vec<Mx>> {
        self.reach(name).await;
        self.0.mx(name).await
    }

    async fn cname(&self, name: &str) -> anyhow::Result<Option<String>> {
        self.reach(name).await;
        self.0.cname(name).await
    }

    async fn ips(&self, name: &str) -> anyhow::Result<Vec<IpAddr>> {
        self.reach(name).await;
        self.0.ips(name).await
    }
}

fn with_repeated_image(references: usize, image: &[u8]) -> String {
    let html = "<img src=\"cid:pic@example.org\">\r\n".repeat(references);
    let encoded: Vec<String> = STANDARD
        .encode(image)
        .as_bytes()
        .chunks(76)
        .map(|line| String::from_utf8_lossy(line).into_owned())
        .collect();
    format!(
        "From: ada@example.org\r\nTo: support@example.com\r\nSubject: Pictures\r\nMessage-ID: <pictures@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary=b\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{html}\r\n--b\r\nContent-Type: image/png\r\nContent-Disposition: inline; filename=pic.png\r\nContent-ID: <pic@example.org>\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n--b--\r\n",
        encoded.join("\r\n")
    )
}

fn assert_partly_inlined(email: &Value, references: usize) {
    let html = email["html"].as_str().unwrap();
    let inlined = html.matches("data:image/png;base64,").count();
    let left = html.matches("cid:pic@example.org").count();
    assert!(html.len() < 6 * MIB, "{} bytes", html.len());
    assert!(inlined > 0 && left > 0, "{inlined} inlined, {left} left");
    assert_eq!(inlined + left, references);
}

#[tokio::test]
async fn repeated_inline_images_do_not_multiply_an_answer() {
    let fixture = Fixture::new().await;
    let raw = with_repeated_image(100, &vec![7; 700_000]);
    let id = fixture
        .smtp("ada@example.org", "support@example.com", raw.as_bytes())
        .await
        .unwrap();
    fixture.run_jobs().await;
    let email = fixture.get(&format!("/emails/receiving/{id}")).await;
    assert_partly_inlined(&email, 100);

    let simulation = json!({"from": "ada@example.org", "to": "support@example.com", "raw": raw});
    let simulated = fixture
        .call("POST", "/emails/receiving/simulate", Some(simulation))
        .await
        .expect(201);
    assert_partly_inlined(&simulated, 100);
}

#[tokio::test]
async fn a_page_of_large_emails_is_cut_and_continues() {
    let fixture = Fixture::new().await;
    let inbox = fixture.inbox("support@example.com").await;
    let body = format!("{}\n", "x".repeat(998)).repeat(4 * MIB / 1000);
    for number in 0..4 {
        let message_id = format!("{number}@example.org");
        let raw = letter("ada@example.org", "Re: Big", &message_id, "", &body);
        fixture
            .receive("ada@example.org", "support@example.com", &raw)
            .await;
    }
    let threads = fixture.get(&format!("/inboxes/{inbox}/threads")).await;
    let [thread] = ids(&threads)[..] else {
        panic!("expected one thread");
    };
    let path = format!("/inboxes/{inbox}/threads/{thread}/emails");
    let first = fixture.call("GET", &path, None).await;
    assert!(first.bytes.len() < 21 * MIB, "{}", first.bytes.len());
    let first = first.expect(200);
    assert_eq!(ids(&first).len(), 2);
    assert_eq!(first["has_more"], true);
    let next = fixture
        .get(&format!("{path}?after={}", ids(&first)[1]))
        .await;
    assert_eq!(ids(&next).len(), 2);
    assert_eq!(next["has_more"], false);
    assert!(ids(&next).iter().all(|id| !ids(&first).contains(id)));
}

async fn parsed_within(fixture: &Fixture, id: &str, limit: Duration) -> bool {
    let id: uuid::Uuid = id.parse().unwrap();
    let started = Instant::now();
    while started.elapsed() < limit {
        let status: String =
            sqlx::query_scalar("select status from inbound_messages where id = $1")
                .bind(id)
                .fetch_one(&fixture.test.app.db)
                .await
                .unwrap();
        if status == "parsed" {
            return true;
        }
        sleep(Duration::from_millis(50)).await;
    }
    false
}

#[tokio::test]
async fn senders_with_dead_dns_delay_nobody_else() {
    for (many_domains, many_addresses, recipient) in [
        (false, true, "support@example.com"),
        (true, false, "support@example.com"),
        (true, true, "help@other.com"),
    ] {
        let mut fixture = Fixture::new().await;
        fixture.test.app.dns = Arc::new(PartlyDead(fixture.test.dns.clone()));
        let other = fixture.second_organization().await;
        fixture.test.create_domain(other, "other.com").await;
        for number in 1..=20 {
            let domain = if many_domains { number } else { 1 };
            let address = if many_addresses { number } else { 1 };
            let sender = format!("eve@dead{domain}.example");
            let raw = letter(&sender, "Slow", &format!("{number}@dead"), "", "Wait");
            let ip = format!("198.51.100.{address}");
            fixture
                .deliver(
                    &ip,
                    &sender,
                    &["support@example.com".into()],
                    raw.as_bytes(),
                )
                .await
                .unwrap();
        }
        let raw = letter("ada@example.org", "Real", "real@example.org", "", "Hello");
        let real = fixture
            .smtp("ada@example.org", recipient, raw.as_bytes())
            .await
            .unwrap();
        let app = fixture.test.app.clone();
        let worker = tokio::spawn(async move { jobs(&app).remove(0).run_once(&app).await });
        assert!(
            parsed_within(&fixture, &real, Duration::from_millis(1500)).await,
            "domains: {many_domains}, addresses: {many_addresses}"
        );
        worker.abort();
    }
}

fn with_file(message_id: &str) -> Vec<u8> {
    format!(
        "From: ada@example.org\r\nSubject: Report\r\nMessage-ID: <{message_id}>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nHello all\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=report.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQ=\r\n--b--\r\n"
    )
    .into_bytes()
}

#[tokio::test]
async fn one_message_to_many_addresses_is_stored_once_per_environment() {
    let fixture = Fixture::new().await;
    let production = Tenant {
        org_id: fixture.test.org_id,
        environment_id: fixture.test.production,
    };
    fixture.test.create_domain(production, "example.com").await;
    let recipients: Vec<String> = (0..100)
        .map(|number| format!("person{number}@example.com"))
        .collect();
    let raw = with_file("report@example.org");
    for _ in 0..2 {
        fixture
            .deliver("203.0.113.9", "ada@example.org", &recipients, &raw)
            .await
            .unwrap();
        fixture.run_jobs().await;
    }
    for (sql, expected) in [
        ("select count(distinct raw_key) from inbound_messages", 2),
        ("select count(distinct rcpt_to) from inbound_messages", 100),
        (
            "select count(*) from inbound_messages where status = 'parsed'",
            200,
        ),
        ("select count(distinct body_key) from inbound_messages", 2),
        ("select count(*) from inbound_attachments", 200),
        (
            "select count(distinct object_key) from inbound_attachments",
            2,
        ),
        ("select count(*) from object_uploads", 0),
        (
            "select count(*) from inbound_messages
                where raw_key not like org_id || '/' || environment_id || '/%'",
            0,
        ),
        ("select messages from inbound_usage", 200),
    ] {
        assert_eq!(fixture.count(sql).await, expected, "{sql}");
    }
    assert_eq!(fixture.events("email.received").await.len(), 200);
    let received = fixture
        .get("/emails/receiving?to=person99@example.com")
        .await;
    let email = fixture
        .get(&format!("/emails/receiving/{}", ids(&received)[0]))
        .await;
    assert_eq!(email["to"], json!(["person99@example.com"]));
    assert_eq!(email["text"].as_str().unwrap().trim(), "Hello all");
    assert_eq!(email["attachments"][0]["filename"], "report.pdf");
}

#[tokio::test]
async fn an_organization_receives_a_limited_number_of_emails_per_day() {
    let fixture = Fixture::with_env(&[("INBOUND_DAILY_MESSAGES", "3")]).await;
    let other = fixture.second_organization().await;
    fixture.test.create_domain(other, "other.com").await;
    let pair = ["a@example.com".to_owned(), "b@example.com".to_owned()];
    let single = ["a@example.com".to_owned()];
    let elsewhere = ["a@other.com".to_owned()];
    let deliver = async |message_id: &str, to: &[String]| {
        fixture
            .deliver("203.0.113.9", "ada@example.org", to, &with_file(message_id))
            .await
            .map_err(|reply| reply.code)
    };
    let first = deliver("1@example.org", &pair).await;
    assert!(first.is_ok());
    assert_eq!(deliver("2@example.org", &pair).await, Err(452));
    assert_eq!(deliver("1@example.org", &pair).await, first);
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        2
    );
    assert!(deliver("3@example.org", &single).await.is_ok());
    assert_eq!(deliver("4@example.org", &single).await, Err(452));
    assert!(deliver("4@example.org", &elsewhere).await.is_ok());
    let simulation =
        json!({"from": "ada@example.org", "to": "a@example.com", "subject": "Hi", "text": "Hello"});
    let refused = fixture
        .call("POST", "/emails/receiving/simulate", Some(simulation))
        .await
        .expect(429);
    assert_eq!(refused["name"], "daily_quota_exceeded");
    sqlx::query("update inbound_usage set day = day - 1")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    assert!(deliver("4@example.org", &single).await.is_ok());
}

#[tokio::test]
async fn an_organization_receives_a_limited_number_of_bytes_per_day() {
    let raw = with_file("1@example.org");
    let room = (raw.len() + raw.len() / 2).to_string();
    let fixture = Fixture::with_env(&[("INBOUND_DAILY_BYTES", &room)]).await;
    let recipients: Vec<String> = (0..5)
        .map(|number| format!("person{number}@example.com"))
        .collect();
    let deliver = async |raw: &[u8]| {
        fixture
            .deliver("203.0.113.9", "ada@example.org", &recipients, raw)
            .await
            .map_err(|reply| reply.code)
    };
    assert!(deliver(&raw).await.is_ok());
    assert_eq!(deliver(&with_file("2@example.org")).await, Err(452));
    assert!(deliver(&raw).await.is_ok());
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        5
    );
}

use crate::support::Running;
use flare_core::{Tenant, testing::TestApp};
use flare_mail::smtp::{Exchange, Target, TlsPolicy, Verdict, deliver_trusting};
use rustls::RootCertStore;
use std::{net::SocketAddr, sync::Arc, time::Duration};

const MESSAGE: &str = "From: Acme <team@example.com>\r\nTo: ann@example.org\r\nSubject: Hello\r\nResend-Idempotency-Key: order-1\r\n\r\nHi Ann\r\n";

pub struct Client {
    address: SocketAddr,
    tls: TlsPolicy,
    roots: Arc<RootCertStore>,
}

impl Client {
    pub fn plain(address: SocketAddr) -> Self {
        Self {
            address,
            tls: TlsPolicy::Never,
            roots: Arc::new(RootCertStore::empty()),
        }
    }

    pub async fn send(&self, login: (&str, &str), from: &str, to: &[&str], raw: &str) -> Exchange {
        let credentials = Some((login.0.to_owned(), login.1.to_owned()));
        self.exchange(credentials, from, to, raw).await
    }

    pub async fn exchange(
        &self,
        credentials: Option<(String, String)>,
        from: &str,
        to: &[&str],
        raw: &str,
    ) -> Exchange {
        let target = Target {
            host: "localhost".into(),
            ips: vec![self.address.ip()],
            port: self.address.port(),
            implicit_tls: false,
            tls: self.tls,
            credentials,
            helo: "client.example.com".into(),
            source_ip: None,
            timeout: Duration::from_secs(10),
        };
        let to: Vec<String> = to.iter().map(|address| (*address).to_owned()).collect();
        deliver_trusting(&target, from, &to, raw.as_bytes(), self.roots.clone()).await
    }
}

async fn messages(test: &TestApp) -> i64 {
    sqlx::query_scalar("select count(*) from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn submission_follows_the_rules_of_the_api() {
    let server = Running::start(&[("SUBMISSION_SMTP_PORT", "0")]).await;
    let test = &server.test;
    let client = Client::plain(server.submission.unwrap());
    let key = test.key.as_str();

    let to = ["ann@example.org", "hidden@example.org"];
    let mut replies = Vec::new();
    for _ in 0..2 {
        let sent = client
            .send(("resend", key), "team@example.com", &to, MESSAGE)
            .await;
        assert!(
            sent.recipients
                .iter()
                .all(|result| result.verdict == Verdict::Accepted),
            "{sent:?}"
        );
        replies.push(sent.recipients[0].reply.clone());
    }
    assert_eq!(messages(test).await, 1);
    let id: uuid::Uuid = sqlx::query_scalar("select id from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    for reply in replies {
        assert!(reply.ends_with(&format!("2.0.0 Accepted {id}")), "{reply}");
    }
    let key_path: String = sqlx::query_scalar("select mime_key from messages")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    let raw = test.app.store.get(&key_path, 1_000_000).await.unwrap();
    assert!(!String::from_utf8_lossy(&raw).contains("hidden@example.org"));
    let recipients: i64 = sqlx::query_scalar("select count(*) from message_recipients")
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    assert_eq!(recipients, 2);

    let other = Tenant {
        environment_id: test.production,
        ..test.tenant()
    };
    let foreign = test.create_domain(other, "other.example").await;
    let (_, scoped) = test
        .create_key(other, "sending_access", Some(foreign))
        .await;
    for (login, from, code) in [
        (("resend", "fl_wrong"), "team@example.com", 535),
        (("someone", key), "team@example.com", 535),
        (("flare", scoped.as_str()), "team@example.com", 550),
        (("flare", key), "other@example.com", 550),
    ] {
        let refused = client
            .send(login, from, &["ann@example.org"], MESSAGE)
            .await;
        assert_eq!(refused.recipients[0].code, Some(code), "{refused:?}");
    }
    assert_eq!(messages(test).await, 1);

    let tenant = test.tenant();
    sqlx::query(
        "insert into environment_settings(org_id, environment_id, default_reply_to)
         values ($1, $2, 'help@example.com')
         on conflict (org_id, environment_id) do update set default_reply_to = excluded.default_reply_to",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .execute(&test.app.db)
    .await
    .unwrap();
    let plain = "From: team@example.com\r\nTo: ann@example.org\r\nSubject: Hours\r\n\r\nOpen\r\n";
    client
        .send(
            ("flare", key),
            "team@example.com",
            &["ann@example.org"],
            plain,
        )
        .await;
    let stored: String =
        sqlx::query_scalar("select mime_key from messages where subject = 'Hours'")
            .fetch_one(&test.app.db)
            .await
            .unwrap();
    let raw = test.app.store.get(&stored, 1_000_000).await.unwrap();
    let raw = String::from_utf8_lossy(&raw).into_owned();
    assert!(
        raw.contains("Reply-To: ") && raw.contains("help@example.com"),
        "{raw}"
    );
    server.stop().await;
}

#[tokio::test]
async fn a_client_is_asked_to_retry_while_sign_in_cannot_be_checked() {
    let server = Running::start(&[("SUBMISSION_SMTP_PORT", "0")]).await;
    let client = Client::plain(server.submission.unwrap());
    let login = ("resend", server.test.key.as_str());
    let to = ["ann@example.org"];
    let rename = async |from: &str, to: &str| {
        let statement = format!("alter table {from} rename to {to}");
        sqlx::raw_sql(sqlx::AssertSqlSafe(statement))
            .execute(&server.test.app.db)
            .await
            .unwrap();
    };
    rename("api_keys", "api_keys_away").await;
    let waiting = client.send(login, "team@example.com", &to, MESSAGE).await;
    assert_eq!(waiting.recipients[0].code, Some(454), "{waiting:?}");
    rename("api_keys_away", "api_keys").await;
    let sent = client.send(login, "team@example.com", &to, MESSAGE).await;
    assert_eq!(sent.recipients[0].verdict, Verdict::Accepted, "{sent:?}");
    server.stop().await;
}

#[tokio::test]
async fn api_keys_are_only_accepted_over_tls_when_it_is_available() {
    let certificate = rcgen::generate_simple_self_signed(["localhost".to_owned()]).unwrap();
    let directory = std::env::temp_dir().join(format!("flare-tls-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let path = |name: &str| directory.join(name).display().to_string();
    std::fs::write(path("cert.pem"), certificate.cert.pem()).unwrap();
    std::fs::write(path("key.pem"), certificate.signing_key.serialize_pem()).unwrap();
    let server = Running::start(&[
        ("SUBMISSION_SMTP_PORT", "0"),
        ("SMTP_TLS_CERT", &path("cert.pem")),
        ("SMTP_TLS_KEY", &path("key.pem")),
    ])
    .await;
    std::fs::remove_dir_all(&directory).unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(certificate.cert.der().clone()).unwrap();
    let mut client = Client {
        tls: TlsPolicy::Required,
        roots: Arc::new(roots),
        ..Client::plain(server.submission.unwrap())
    };
    let login = ("resend", server.test.key.as_str());
    let to = ["ann@example.org"];
    let sent = client.send(login, "team@example.com", &to, MESSAGE).await;
    assert_eq!(sent.recipients[0].verdict, Verdict::Accepted, "{sent:?}");
    client.tls = TlsPolicy::Never;
    let refused = client.send(login, "team@example.com", &to, MESSAGE).await;
    assert_ne!(refused.recipients[0].verdict, Verdict::Accepted);
    assert_eq!(messages(&server.test).await, 1);
    server.stop().await;
}

use crate::support::{Fixture, id, ids, letter};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flare_core::{Tenant, crypto::hmac_sha256};
use flare_delivery::{Submission, submit};
use flare_inbox::{jobs, receive};
use flare_mail::smtp_server::{ServerOptions, serve};
use serde_json::{Value, json};
use std::sync::Arc;
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const NEWSLETTER: &str =
    "Received: from mail.example.org by mx.flare.test for <support@example.com>;
 Mon, 4 May 2026 10:00:01 +0000
From: =?utf-8?Q?Ad=C3=A8le?= <Adele@Example.org>
To: Support <support@example.com>, ops@example.com
Cc: Bob <bob@example.net>
Reply-To: adele+replies@example.org
Subject: =?utf-8?B?RmFjdHVyZSDDqWNodWU=?=
Message-ID: <first@example.org>
X-Priority: 1
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary=outer

--outer
Content-Type: multipart/related; boundary=inner

--inner
Content-Type: multipart/alternative; boundary=bodies

--bodies
Content-Type: text/plain; charset=utf-8

The new part.

On Fri, 1 May 2026 at 09:00, Support <support@example.com> wrote:
> The old part.

--bodies
Content-Type: text/html; charset=utf-8

<p>The new part. <img src=\"cid:logo@example.org\"></p>
--bodies--
--inner
Content-Type: image/png; name=logo.png
Content-Disposition: inline; filename=logo.png
Content-ID: <logo@example.org>
Content-Transfer-Encoding: base64

iVBORw0KGgo=
--inner--
--outer
Content-Type: application/pdf; name=facture.pdf
Content-Disposition: attachment; filename=facture.pdf
Content-Transfer-Encoding: base64

JVBERi0xLjQ=
--outer--
";

#[tokio::test]
async fn the_server_accepts_our_domains_and_relays_nothing() {
    let fixture = Fixture::new().await;
    let app = &fixture.test.app;
    sqlx::query("insert into domains(org_id, environment_id, name, status, receiving, dkim_selector, dkim_public, dkim_private_cipher)
        select org_id, environment_id, 'pending.com', 'pending', true, 'a', 'b', 'c' from domains limit 1")
        .execute(&app.db)
        .await
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let stop = CancellationToken::new();
    let options = ServerOptions {
        hostname: "mx.flare.test".into(),
        tls: None,
        require_auth: false,
        require_tls_for_auth: true,
        max_message_bytes: receive::max_message_bytes(&app.config),
        max_recipients: 100,
        max_connections: 10,
        max_connections_per_ip: 10,
    };
    let handler = Arc::new(receive::handler(app.clone()));
    let server = tokio::spawn(serve(listener, options, handler, stop.clone()));

    let mut accepted = Vec::new();
    for _ in 0..2 {
        let (reader, mut writer) = TcpStream::connect(address).await.unwrap().into_split();
        let mut lines = BufReader::new(reader).lines();
        assert!(
            lines
                .next_line()
                .await
                .unwrap()
                .unwrap()
                .starts_with("220 ")
        );
        for (command, expected) in [
            ("HELO mail.example.org", "250"),
            ("MAIL FROM:<ada@example.org>", "250"),
            ("RCPT TO:<victim@gmail.com>", "550 5.7.1"),
            ("RCPT TO:<someone@pending.com>", "550 5.7.1"),
            ("RCPT TO:<support@example.com>", "250"),
            ("DATA", "354"),
            (
                "Message-ID: <a@example.org>\r\nSubject: Hi\r\n\r\nHello\r\n.",
                "250 2.0.0 Accepted ",
            ),
            ("QUIT", "221"),
        ] {
            writer
                .write_all(format!("{command}\r\n").as_bytes())
                .await
                .unwrap();
            let reply = lines.next_line().await.unwrap().unwrap();
            assert!(reply.starts_with(expected), "{command}: {reply}");
            accepted.extend(reply.strip_prefix("250 2.0.0 Accepted ").map(str::to_owned));
        }
    }
    stop.cancel();
    server.await.unwrap().unwrap();
    assert_eq!(accepted.len(), 2);
    assert_eq!(accepted[0], accepted[1]);
    fixture.run_jobs().await;
    let received = fixture.get("/emails/receiving").await;
    assert_eq!(ids(&received), [accepted[0].as_str()]);
    assert_eq!(fixture.events("email.received").await.len(), 1);
}

#[tokio::test]
async fn one_address_in_two_environments_reaches_both() {
    let fixture = Fixture::new().await;
    let production = Tenant {
        org_id: fixture.test.org_id,
        environment_id: fixture.test.production,
    };
    fixture.test.create_domain(production, "example.com").await;
    let (_, key) = fixture
        .test
        .create_key(production, "full_access", None)
        .await;
    let raw = letter("ada@example.org", "Hi", "a@example.org", "", "Hello");
    fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let development = fixture.get("/emails/receiving").await;
    let production = fixture
        .call_as(&key, "GET", "/emails/receiving", None)
        .await
        .expect(200);
    assert_eq!(ids(&development).len(), 1);
    assert_eq!(ids(&production).len(), 1);
    assert_ne!(ids(&development), ids(&production));
}

#[tokio::test]
async fn a_multipart_email_is_fully_described() {
    let fixture = Fixture::new().await;
    fixture
        .test
        .dns
        .set_txt("example.org", &["v=spf1 ip4:203.0.113.9 -all"]);
    let id = fixture
        .receive("adele@example.org", "support@example.com", NEWSLETTER)
        .await;
    let email = fixture.get(&format!("/emails/receiving/{id}")).await;
    assert_eq!(email["object"], "email");
    assert_eq!(email["from"], "adele@example.org");
    assert_eq!(email["to"], json!(["support@example.com"]));
    assert_eq!(email["cc"], json!(["bob@example.net"]));
    assert_eq!(email["reply_to"], json!(["adele+replies@example.org"]));
    assert_eq!(email["subject"], "Facture échue");
    assert_eq!(email["message_id"], "<first@example.org>");
    assert_eq!(email["received_for"], json!(["support@example.com"]));
    assert_eq!(email["reply_text"], "The new part.");
    assert_eq!(email["authentication"]["spf"], "pass");
    assert_eq!(email["headers"]["x-priority"], "1");
    let html = email["html"].as_str().unwrap();
    assert!(
        html.contains("data:image/png;base64,iVBORw0KGgo="),
        "{html}"
    );
    let cid = fixture
        .get(&format!("/emails/receiving/{id}?html_format=cid"))
        .await;
    assert!(
        cid["html"]
            .as_str()
            .unwrap()
            .contains("cid:logo@example.org")
    );

    let events = fixture.events("email.received").await;
    let [event] = &events[..] else {
        panic!("expected one event");
    };
    assert_eq!(event["email_id"], id.as_str());
    assert_eq!(event["to"], json!(["support@example.com"]));
    assert_eq!(event["attachments"].as_array().unwrap().len(), 2);

    let files = fixture
        .get(&format!("/emails/receiving/{id}/attachments"))
        .await;
    assert_eq!(files["data"][1]["filename"], "facture.pdf");
    assert_eq!(files["data"][0]["content_id"], "logo@example.org");
    let file_id = ids(&files)[1];
    let file = fixture
        .get(&format!("/emails/receiving/{id}/attachments/{file_id}"))
        .await;
    let public = flare_inbox::public_router().with_state(fixture.test.app.clone());
    let path = |url: &Value| {
        let url = url.as_str().unwrap();
        url[url.find("/inbound/files/").unwrap()..].to_owned()
    };
    let download = fixture
        .test
        .call(&public, "GET", &path(&file["download_url"]), None)
        .await;
    assert_eq!(download.status, 200);
    assert_eq!(&download.bytes[..], b"%PDF-1.4");
    assert_eq!(download.headers["content-type"], "application/pdf");
    let raw = fixture
        .test
        .call(&public, "GET", &path(&email["raw"]["download_url"]), None)
        .await;
    assert_eq!(raw.bytes, NEWSLETTER.replace('\n', "\r\n").as_bytes());
}

#[tokio::test]
async fn download_links_cannot_be_changed_or_reused_later() {
    let fixture = Fixture::new().await;
    let raw = letter("ada@example.org", "Hi", "a@example.org", "", "Hello");
    let id = fixture
        .receive("ada@example.org", "support@example.com", &raw)
        .await;
    let public = flare_inbox::public_router().with_state(fixture.test.app.clone());
    let secret = fixture.test.app.config.jwt_secret.clone();
    let token = |scope: &[u8], environment: Uuid, age: i64| {
        let link = json!({
            "org": fixture.test.org_id,
            "env": environment,
            "file": {"raw": id},
            "exp": chrono::Utc::now().timestamp() + age,
        });
        let body = URL_SAFE_NO_PAD.encode(link.to_string());
        let signature = hmac_sha256(secret.as_bytes(), &[scope, body.as_bytes()]);
        format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature))
    };
    let scope = b"flare-received-file-v1.";
    let own = fixture.test.development;
    let valid = token(scope, own, 60);
    for (token, status) in [
        (valid.clone(), 200),
        (token(scope, own, -1), 404),
        (token(scope, fixture.test.production, 60), 404),
        (token(b"flare-other-v1.", own, 60), 404),
        (format!("{valid}A"), 404),
        (valid.replace('.', ""), 404),
    ] {
        let path = format!("/inbound/files/{token}");
        let response = fixture.test.call(&public, "GET", &path, None).await;
        assert_eq!(response.status, status, "{path}");
    }
}

#[tokio::test]
async fn damaged_mail_is_still_readable() {
    let fixture = Fixture::new().await;
    let headerless = fixture
        .smtp("ada@example.org", "support@example.com", b"just text\r\n")
        .await
        .unwrap();
    let mut latin = b"From: Ada <ada@example.org>\r\nSubject: Caf\xe9\r\nContent-Type: text/plain; charset=no-such-charset\r\n\r\nD\xe9j\xe0 vu \xff\r\n".to_vec();
    let charset = fixture
        .smtp("ada@example.org", "support@example.com", &latin)
        .await
        .unwrap();
    latin.splice(
        0..0,
        [b"X-Big: ".as_slice(), &vec![b'a'; 200_000], b"\r\n"].concat(),
    );
    let huge = fixture
        .smtp("ada@example.org", "support@example.com", &latin)
        .await
        .unwrap();
    fixture.run_jobs().await;
    let headerless = fixture
        .get(&format!("/emails/receiving/{headerless}"))
        .await;
    assert_eq!(headerless["status"], "parsed");
    assert_eq!(headerless["from"], "ada@example.org");
    let charset = fixture.get(&format!("/emails/receiving/{charset}")).await;
    assert_eq!(charset["status"], "parsed");
    assert!(charset["text"].as_str().unwrap().contains("vu"));
    let huge = fixture.get(&format!("/emails/receiving/{huge}")).await;
    assert_eq!(huge["status"], "failed");
    assert_eq!(
        huge["error"],
        "The message headers are larger than the limit"
    );
    assert!(huge["raw"]["download_url"].is_string());
}

async fn store_like_typescript(fixture: &Fixture, stored: bool) -> Uuid {
    let app = &fixture.test.app;
    let tenant = fixture.test.tenant();
    let id = Uuid::new_v4();
    let key = format!(
        "{}/{}/inbound/{id}.eml",
        tenant.org_id, tenant.environment_id
    );
    let raw = letter(
        "ada@example.org",
        "Hi",
        &format!("{id}@example.org"),
        "",
        "Hello",
    );
    let size = raw.len() as i32;
    if stored {
        app.store
            .upload(&app.db, tenant, &key, raw, "message/rfc822")
            .await
            .unwrap();
    }
    sqlx::query(
        "insert into inbound_messages(id, org_id, environment_id, domain_id, postal_id, content_hash,
            mail_from, rcpt_to, raw_key, size)
         values ($1, $2, $3, $4, $5, 'hash', 'ada@example.org', 'support@example.com', $6, $7)",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(fixture.test.domain_id)
    .bind(id.to_string())
    .bind(key)
    .bind(size)
    .execute(&app.db)
    .await
    .unwrap();
    id
}

#[tokio::test]
async fn rows_stored_by_typescript_are_parsed_once_by_competing_workers() {
    let fixture = Fixture::new().await;
    for _ in 0..12 {
        store_like_typescript(&fixture, true).await;
    }
    let workers: Vec<_> = (0..3)
        .map(|_| {
            let app = fixture.test.app.clone();
            tokio::spawn(async move {
                let job = jobs(&app).remove(0);
                while job.run_once(&app).await.unwrap() > 0 {}
            })
        })
        .collect();
    for worker in workers {
        worker.await.unwrap();
    }
    assert_eq!(
        fixture
            .count("select count(*) from inbound_messages where status = 'parsed' and attempts = 1")
            .await,
        12
    );
    assert_eq!(fixture.events("email.received").await.len(), 12);
    assert_eq!(
        fixture.count("select count(*) from inbound_attempts").await,
        12
    );
}

#[tokio::test]
async fn storage_failures_are_retried_a_limited_number_of_times() {
    let fixture = Fixture::new().await;
    let id = store_like_typescript(&fixture, false).await;
    for attempt in 1..=6 {
        fixture.run_jobs().await;
        let (status, attempts, waiting): (String, i32, bool) = sqlx::query_as(
            "select status, attempts, coalesce(parse_at > now(), false) from inbound_messages where id = $1",
        )
        .bind(id)
        .fetch_one(&fixture.test.app.db)
        .await
        .unwrap();
        assert_eq!(attempts, attempt.min(5));
        assert_eq!(status, if attempt < 5 { "pending" } else { "failed" });
        assert_eq!(waiting, attempt < 5);
        sqlx::query("update inbound_messages set parse_at = now() where status = 'pending'")
            .execute(&fixture.test.app.db)
            .await
            .unwrap();
    }
    assert_eq!(
        fixture.count("select count(*) from inbound_attempts").await,
        5
    );
    assert!(fixture.events("email.received").await.is_empty());
}

#[tokio::test]
async fn bounces_and_complaints_do_not_become_mail() {
    let fixture = Fixture::new().await;
    let app = &fixture.test.app;
    let address = flare_delivery::feedback::return_path(app, Uuid::new_v4(), "bounces.flare.test");
    fixture
        .smtp(
            "",
            &address,
            b"Subject: Undelivered\r\n\r\nNo such user\r\n",
        )
        .await
        .unwrap();
    let forged = address.replacen('.', ".00", 1);
    assert_eq!(
        fixture.smtp("", &forged, b"x\r\n").await.unwrap_err().code,
        550
    );
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        0
    );
}

#[tokio::test]
async fn only_a_signed_report_updates_the_sent_email() {
    let fixture = Fixture::new().await;
    let app = &fixture.test.app;
    let request = json!({
        "from": "support@example.com", "to": "gone@example.org", "subject": "Hi", "text": "Hello",
    });
    let sent = submit(
        app,
        &fixture.test.principal(),
        vec![request],
        Submission::default(),
    )
    .await
    .unwrap()
    .data[0]
        .id;
    sqlx::query("update messages set sandbox = false, delivery_started_at = now()")
        .execute(&app.db)
        .await
        .unwrap();
    let report = |kind: &str, fields: &str| {
        format!(
            "From: postmaster@example.org\nTo: support@example.com\nSubject: Report\nMIME-Version: 1.0\nContent-Type: multipart/report;\n report-type={kind}; boundary=b\n\n--b\nContent-Type: text/plain\n\nReport\n--b\nContent-Type: message/{kind}\n\n{fields}\n--b\nContent-Type: message/rfc822\n\nMessage-ID: <{sent}@example.com>\nTo: gone@example.org\nSubject: Hi\n\nHello\n--b--\n"
        )
    };
    let failed = "Reporting-MTA: dns; mx.example.org\n\nFinal-Recipient: rfc822; gone@example.org\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 No such user\n";
    let abuse = "Feedback-Type: abuse\nUser-Agent: Loop/1.0\nVersion: 1\nOriginal-Rcpt-To: gone@example.org\n";
    for unsigned in [
        report("delivery-status", failed),
        report("feedback-report", abuse),
    ] {
        fixture.receive("", "support@example.com", &unsigned).await;
    }
    let stored = "select count(*) from inbound_messages";
    assert_eq!(fixture.count(stored).await, 2);
    assert!(fixture.events("email.bounced").await.is_empty());
    assert!(fixture.events("email.complained").await.is_empty());
    let signed = flare_delivery::feedback::return_path(app, sent, "send.example.com");
    let complaint = report(
        "feedback-report",
        &format!("{abuse}Original-Mail-From: <{signed}>\n"),
    );
    fixture
        .receive("fbl@example.org", "support@example.com", &complaint)
        .await;
    assert_eq!(fixture.count(stored).await, 2);
    assert_eq!(fixture.events("email.complained").await.len(), 1);
}

#[tokio::test]
async fn a_simulated_email_needs_no_dns() {
    let fixture = Fixture::new().await;
    sqlx::query("update domains set status = 'pending', receiving = false")
        .execute(&fixture.test.app.db)
        .await
        .unwrap();
    let simulation = json!({
        "from": "Ada <ada@example.org>",
        "to": "support+7@example.com",
        "subject": "Refund",
        "text": "Please refund me",
        "attachments": [{"filename": "a.txt", "content": "aGk="}],
    });
    let email = fixture
        .call(
            "POST",
            "/emails/receiving/simulate",
            Some(simulation.clone()),
        )
        .await
        .expect(201);
    assert_eq!(email["status"], "parsed");
    assert_eq!(email["simulated"], true);
    assert_eq!(email["text"].as_str().unwrap().trim(), "Please refund me");
    assert_eq!(email["attachments"][0]["filename"], "a.txt");
    assert_eq!(fixture.events("email.received").await.len(), 1);
    let raw = json!({
        "from": "ada@example.org", "to": "support@example.com",
        "raw": "From: Eve <eve@example.org>\r\nSubject: Raw\r\n\r\nHello",
    });
    let email = fixture
        .call("POST", "/emails/receiving/simulate", Some(raw))
        .await
        .expect(201);
    assert_eq!(email["from"], "eve@example.org");
    let mut elsewhere = simulation;
    elsewhere["to"] = "a@other.com".into();
    let refused = fixture
        .call("POST", "/emails/receiving/simulate", Some(elsewhere))
        .await
        .expect(422);
    assert!(refused["hint"].is_string());
    let listing = fixture.get("/emails/receiving?limit=1").await;
    assert_eq!(listing["has_more"], true);
    let first = id(&listing["data"][0]);
    let next = fixture
        .get(&format!("/emails/receiving?limit=1&after={first}"))
        .await;
    assert_eq!(next["has_more"], false);
}

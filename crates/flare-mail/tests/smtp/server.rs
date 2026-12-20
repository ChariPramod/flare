use crate::support::*;
use flare_mail::{
    smtp::{Target, TlsPolicy, Verdict, deliver},
    smtp_server::{ServerOptions, serve_tls},
    tls::client_config,
};
use rustls_pki_types::ServerName;
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};
use tokio_rustls::TlsConnector;
use tokio_util::sync::CancellationToken;

async fn greeted(server: &Running) -> Peer {
    let mut peer = Peer::connect(server.address).await;
    assert_eq!(peer.hear_reply().await, "220 mx.example.test ESMTP Flare");
    assert!(peer.ask("EHLO me").await.starts_with("250 "));
    peer
}

async fn until_data(peer: &mut Peer) {
    assert!(
        peer.ask("MAIL FROM:<a@example.org>")
            .await
            .starts_with("250")
    );
    assert!(
        peer.ask("RCPT TO:<b@example.test>")
            .await
            .starts_with("250")
    );
    assert!(peer.ask("DATA").await.starts_with("354"));
}

#[tokio::test]
async fn speaks_the_whole_protocol_and_recovers_from_mistakes() {
    let server = start(options()).await;
    let mut peer = Peer::connect(server.address).await;
    peer.hear_reply().await;
    assert!(
        peer.ask("MAIL FROM:<a@example.org>")
            .await
            .starts_with("503")
    );
    peer.ask("EHLO client.example.org").await;
    let extensions = peer.heard.join("\n");
    for extension in [
        "PIPELINING",
        "SIZE 1048576",
        "8BITMIME",
        "ENHANCEDSTATUSCODES",
    ] {
        assert!(extensions.contains(extension), "{extension}");
    }
    assert!(!extensions.contains("STARTTLS") && !extensions.contains("AUTH"));
    for (line, code) in [
        ("RCPT TO:<b@example.test>", "503"),
        ("DATA", "503"),
        ("MAIL FROM:a@example.org", "501"),
        ("MAIL FROM:<a@example.org> SIZE=9999999", "552"),
        ("MAIL FROM:<a@example.org> SIZE=10 BODY=8BITMIME", "250"),
        ("MAIL FROM:<a@example.org>", "503"),
        ("DATA", "554"),
        ("RCPT TO:<unknown@example.test>", "550"),
        ("RCPT TO:<>", "501"),
        ("RSET", "250"),
        ("NOOP", "250"),
        ("VRFY a", "252"),
    ] {
        assert!(peer.ask(line).await.starts_with(code), "{line}");
    }
    assert!(
        peer.heard
            .contains(&"550 5.1.1 No such user  250 injected".to_owned())
    );
    until_data(&mut peer).await;
    peer.say("Subject: x\r\n\r\n..\r\n.\r\nQUIT\r\n").await;
    assert_eq!(peer.hear_reply().await, "250 2.0.0 Accepted m1");
    assert!(peer.hear_reply().await.starts_with("221"));
    assert_eq!(peer.hear().await, "");
    assert_eq!(
        server.messages()[0].raw.as_ref(),
        b"Subject: x\r\n\r\n.\r\n"
    );
}

#[tokio::test]
async fn pipelined_transactions_are_answered_in_order() {
    let server = start(options()).await;
    let mut peer = greeted(&server).await;
    peer.say("MAIL FROM:<a@example.org>\r\nRCPT TO:<unknown@example.test>\r\nRCPT TO:<b@example.test>\r\nDATA\r\n")
        .await;
    for code in ["250", "550", "250", "354"] {
        assert!(peer.hear_reply().await.starts_with(code));
    }
    peer.say("one\r\n.\r\nMAIL FROM:<>\r\nRCPT TO:<c@example.test>\r\nDATA\r\n")
        .await;
    for code in ["250", "250", "250", "354"] {
        assert!(peer.hear_reply().await.starts_with(code));
    }
    peer.say("two\r\n.\r\n").await;
    assert!(peer.hear_reply().await.starts_with("250"));
    let messages = server.messages();
    assert_eq!(messages[0].to, ["b@example.test"]);
    assert_eq!(messages[1].from, "");
}

#[tokio::test]
async fn smuggled_messages_are_refused() {
    let server = start(options()).await;
    for ending in ["\n.\n", "\n.\r\n", "\r\n.\n", "\r.\r\n"] {
        let mut peer = greeted(&server).await;
        until_data(&mut peer).await;
        let inner =
            "MAIL FROM:<ceo@example.org>\r\nRCPT TO:<b@example.test>\r\nDATA\r\nevil\r\n.\r\n";
        peer.say(&format!("hello{ending}{inner}")).await;
        assert!(
            peer.hear_reply().await.starts_with("554 5.5.2"),
            "{ending:?}"
        );
        assert_eq!(peer.hear().await, "", "{ending:?}");
    }
    assert!(server.messages().is_empty());
}

#[tokio::test]
async fn limits_are_enforced() {
    let server = start(ServerOptions {
        max_message_bytes: 100,
        max_recipients: 2,
        max_connections: 2,
        ..options()
    })
    .await;
    let mut peer = greeted(&server).await;
    peer.ask("MAIL FROM:<a@example.org>").await;
    peer.ask("RCPT TO:<a@example.test>").await;
    peer.ask("RCPT TO:<b@example.test>").await;
    assert!(
        peer.ask("RCPT TO:<c@example.test>")
            .await
            .starts_with("452 4.5.3")
    );
    peer.ask("DATA").await;
    peer.say(&format!("{}\r\n.\r\n", "x".repeat(5000))).await;
    assert!(peer.hear_reply().await.starts_with("552 5.3.4"));
    assert!(peer.ask("NOOP").await.starts_with("250"));

    let mut talkative = greeted(&server).await;
    let mut crowd = Peer::connect(server.address).await;
    assert!(crowd.hear_reply().await.starts_with("421 4.3.2"));
    talkative.say(&"y".repeat(10_000)).await;
    assert!(talkative.hear_reply().await.starts_with("500 5.5.2"));
    assert_eq!(talkative.hear().await, "");

    let mut replies = Vec::new();
    for _ in 0..10 {
        replies.push(peer.ask("WHAT").await);
    }
    assert!(replies[9].starts_with("502"));
    assert!(peer.hear_reply().await.starts_with("421 4.7.0"));
    assert!(server.messages().is_empty());
}

#[tokio::test]
async fn a_message_far_over_the_limit_ends_the_connection() {
    let server = start(ServerOptions {
        max_message_bytes: 100,
        ..options()
    })
    .await;
    let mut peer = greeted(&server).await;
    until_data(&mut peer).await;
    peer.say(&"z".repeat(1024 * 1024 + 500)).await;
    assert!(peer.hear_reply().await.starts_with("552 5.3.4"));
    assert_eq!(peer.hear().await, "");
}

#[tokio::test]
async fn authentication_needs_tls_and_valid_credentials() {
    let server = start(ServerOptions {
        tls: Some(certificate(HOST).config),
        require_auth: true,
        ..options()
    })
    .await;
    let mut peer = greeted(&server).await;
    assert!(peer.heard.iter().any(|line| line == "250-STARTTLS"));
    assert!(!peer.heard.iter().any(|line| line.contains("AUTH")));
    assert!(peer.ask("AUTH PLAIN AHUAczNjcmV0").await.starts_with("538"));
    assert!(
        peer.ask("MAIL FROM:<a@example.org>")
            .await
            .starts_with("530")
    );

    let lenient = start(ServerOptions {
        require_auth: true,
        require_tls_for_auth: false,
        ..options()
    })
    .await;
    let mut peer = greeted(&lenient).await;
    assert!(peer.heard.iter().any(|line| line == "250-AUTH PLAIN LOGIN"));
    for (line, reply) in [
        ("AUTH CRAM-MD5", "504"),
        ("AUTH PLAIN !!!", "501"),
        ("AUTH PLAIN", "334"),
        ("*", "501"),
        ("AUTH LOGIN", "334 VXNlcm5hbWU6"),
        ("cmVzZW5k", "334 UGFzc3dvcmQ6"),
        ("d3Jvbmc=", "535 5.7.8"),
        ("AUTH LOGIN cmVzZW5k", "334 UGFzc3dvcmQ6"),
        ("czNjcmV0", "235 2.7.0"),
        ("AUTH PLAIN AHUAczNjcmV0", "503"),
        ("MAIL FROM:<a@example.org>", "250"),
    ] {
        assert!(peer.ask(line).await.starts_with(reply), "{line}");
    }
    let mut guesser = greeted(&lenient).await;
    for _ in 0..3 {
        assert!(
            guesser
                .ask("AUTH PLAIN AHUAd3Jvbmc=")
                .await
                .starts_with("535")
        );
    }
    assert_eq!(guesser.hear().await, "");
    let mut patient = greeted(&lenient).await;
    for _ in 0..4 {
        let reply = patient.ask("AUTH PLAIN AHUAYXdheQ==").await;
        assert_eq!(reply, "454 4.7.0 Try again later.");
    }
    let welcome = patient.ask("AUTH PLAIN AHUAczNjcmV0").await;
    assert!(welcome.starts_with("235"));
}

#[tokio::test]
async fn plaintext_sent_behind_starttls_is_discarded() {
    let certificate = certificate(HOST);
    let server = start(ServerOptions {
        tls: Some(certificate.config),
        ..options()
    })
    .await;
    let mut peer = greeted(&server).await;
    peer.say("STARTTLS\r\nMAIL FROM:<evil@example.org>\r\n")
        .await;
    assert!(peer.hear_reply().await.starts_with("220"));
    let mut stream = TlsConnector::from(client_config(Some(certificate.roots)).unwrap())
        .connect(ServerName::try_from(HOST).unwrap(), peer.into_stream())
        .await
        .unwrap();
    stream
        .write_all(b"NOOP\r\nMAIL FROM:<a@example.org>\r\nQUIT\r\n")
        .await
        .unwrap();
    let mut text = String::new();
    let _ = stream.read_to_string(&mut text).await;
    let codes: Vec<&str> = text.lines().map(|line| &line[..3]).collect();
    assert_eq!(codes, ["250", "503", "221"]);
}

#[tokio::test]
async fn implicit_tls_works_end_to_end() {
    let listener = TcpListener::bind((LOCAL, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let inbox = Arc::new(Inbox::default());
    let stop = CancellationToken::new();
    let options = ServerOptions {
        tls: Some(certificate(HOST).config),
        ..options()
    };
    tokio::spawn(serve_tls(listener, options, inbox.clone(), stop));
    let target = Target {
        implicit_tls: true,
        tls: TlsPolicy::Opportunistic,
        ..target(port)
    };
    let exchange = deliver(&target, "", &people(&["a"]), b"Hi\r\n").await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
    assert!(inbox.messages.lock().unwrap()[0].tls);
    assert_eq!(step_names(&exchange)[..3], ["connect", "tls", "greeting"]);
}

#[tokio::test]
async fn stopping_finishes_accepted_work_and_says_goodbye() {
    let server = start(options()).await;
    let mut idle = greeted(&server).await;
    let mut busy = greeted(&server).await;
    until_data(&mut busy).await;
    busy.say("Subject: slow\r\n.\r\n").await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    server.stop.cancel();
    assert!(idle.hear_reply().await.starts_with("421 4.3.2"));
    assert_eq!(busy.hear_reply().await, "250 2.0.0 Accepted m1");
    tokio::time::timeout(Duration::from_secs(5), server.task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(TcpStream::connect(server.address).await.is_err());
}

#[tokio::test]
async fn idle_connections_are_closed() {
    let server = start(options()).await;
    let mut peer = greeted(&server).await;
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(301)).await;
    tokio::time::resume();
    assert!(peer.hear_reply().await.starts_with("421 4.4.2"));
}

#[tokio::test]
async fn one_address_cannot_take_every_connection() {
    let server = start(ServerOptions {
        max_connections_per_ip: 1,
        ..options()
    })
    .await;
    let mut first = greeted(&server).await;
    let mut second = Peer::connect(server.address).await;
    assert!(second.hear_reply().await.starts_with("421 4.3.2"));
    assert_eq!(second.hear().await, "");
    assert!(first.ask("NOOP").await.starts_with("250"));
    drop(first);
    let welcome = async {
        loop {
            let reply = Peer::connect(server.address).await.hear_reply().await;
            if reply.starts_with("220") {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    tokio::time::timeout(Duration::from_secs(5), welcome)
        .await
        .expect("the address is welcome again");
}

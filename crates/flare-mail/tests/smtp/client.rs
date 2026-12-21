use crate::support::*;
use flare_mail::{
    smtp::{Target, TlsPolicy, Verdict, deliver, deliver_trusting, deliver_until},
    smtp_server::ServerOptions,
    tls::public_roots,
};
use std::{net::IpAddr, time::Duration};
use tokio::{io::AsyncWriteExt, sync::mpsc};
use tokio_util::sync::CancellationToken;

const FROM: &str = "bounce@example.org";
const RAW: &[u8] = b"Subject: Hi\r\n\r\n.hidden dot\r\nBye\r\n";

#[tokio::test]
async fn delivers_over_verified_tls_with_authentication() {
    let certificate = certificate(HOST);
    let server = start(ServerOptions {
        tls: Some(certificate.config),
        require_auth: true,
        ..options()
    })
    .await;
    let target = Target {
        tls: TlsPolicy::Required,
        credentials: Some(("resend".into(), "s3cret".into())),
        ..target(server.address.port())
    };
    let to = people(&["a", "unknown", "b"]);
    let exchange = deliver_trusting(&target, FROM, &to, RAW, certificate.roots).await;
    assert_eq!(
        verdicts(&exchange),
        [Verdict::Accepted, Verdict::Permanent, Verdict::Accepted]
    );
    assert_eq!(exchange.recipients[0].reply, "2.0.0 Accepted m1");
    assert_eq!(exchange.recipients[1].code, Some(550));
    assert_eq!(
        exchange.recipients[1].enhanced_code.as_deref(),
        Some("5.1.1")
    );
    assert_eq!(exchange.tls_version.as_deref(), Some("TLSv1.3"));
    assert!(exchange.tls_cipher.as_deref().unwrap().contains("AES"));
    assert_eq!(
        step_names(&exchange),
        [
            "connect",
            "greeting",
            "ehlo",
            "starttls",
            "tls",
            "ehlo",
            "auth",
            "mail_from",
            "rcpt_to",
            "rcpt_to",
            "rcpt_to",
            "data",
            "message",
            "quit"
        ]
    );
    let timeline = format!("{exchange:?} {target:?}");
    assert!(!timeline.contains("s3cret"));
    let messages = server.messages();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].raw, RAW);
    assert_eq!(messages[0].to, people(&["a", "b"]));
    assert_eq!(messages[0].from, FROM);
    assert_eq!(messages[0].account.as_deref(), Some("resend"));
    assert!(messages[0].tls);
    assert_eq!(messages[0].helo, "sender.example.test");
}

#[tokio::test]
async fn required_tls_never_accepts_an_unknown_certificate_or_plaintext() {
    let certificate = certificate(HOST);
    let encrypted = start(ServerOptions {
        tls: Some(certificate.config),
        ..options()
    })
    .await;
    let plain = start(options()).await;
    let strict = |port| Target {
        tls: TlsPolicy::Required,
        ..target(port)
    };
    let to = people(&["a"]);
    let untrusted = deliver(&strict(encrypted.address.port()), FROM, &to, RAW).await;
    assert_eq!(verdicts(&untrusted), [Verdict::Transient]);
    assert!(untrusted.recipients[0].reply.contains("UnknownIssuer"));
    assert_eq!(step_names(&untrusted).last(), Some(&"tls"));
    let wrong_name = Target {
        host: "other.example.test".into(),
        ..strict(encrypted.address.port())
    };
    let exchange = deliver_trusting(&wrong_name, FROM, &to, RAW, certificate.roots).await;
    assert_eq!(verdicts(&exchange), [Verdict::Transient]);
    let missing = deliver(&strict(plain.address.port()), FROM, &to, RAW).await;
    assert!(missing.recipients[0].reply.contains("does not offer"));
    assert!(missing.failed_before_envelope());
    assert!(encrypted.messages().is_empty() && plain.messages().is_empty());
}

#[tokio::test]
async fn opportunistic_tls_accepts_any_certificate() {
    let server = start(ServerOptions {
        tls: Some(certificate("unrelated.test").config),
        ..options()
    })
    .await;
    let exchange = deliver(&target(server.address.port()), FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
    assert!(exchange.tls_version.is_some());
    assert!(server.messages()[0].tls);
}

#[tokio::test]
async fn stopping_cuts_only_conversations_without_the_final_dot() {
    for (last_command, verdict, code) in [
        ("DATA", Verdict::Transient, Some("4.3.2")),
        ("message", Verdict::Accepted, Some("2.0.0")),
    ] {
        let stop = CancellationToken::new();
        let stopper = stop.clone();
        let (heard, mut rest) = mpsc::unbounded_channel();
        let port = fake(move |_, mut peer| {
            let (stopper, heard) = (stopper.clone(), heard.clone());
            async move {
                peer.say("220 fake\r\n").await;
                peer.answer(&[
                    ("EHLO", "250 fake\r\n"),
                    ("MAIL", "250 ok\r\n"),
                    ("RCPT", "250 ok\r\n"),
                ])
                .await;
                assert_eq!(peer.hear().await, "DATA");
                if last_command == "message" {
                    peer.say("354 go\r\n").await;
                    peer.hear_message().await;
                }
                stopper.cancel();
                tokio::time::sleep(Duration::from_millis(50)).await;
                peer.say("250 2.0.0 taken\r\n").await;
                heard.send(peer.hear().await).unwrap();
            }
        })
        .await;
        let to = people(&["a"]);
        let roots = public_roots();
        let exchange = deliver_until(&target(port), FROM, &to, RAW, roots, &stop).await;
        assert_eq!(verdicts(&exchange), [verdict]);
        assert_eq!(exchange.recipients[0].enhanced_code.as_deref(), code);
        let farewell = if verdict == Verdict::Accepted {
            "QUIT"
        } else {
            ""
        };
        assert_eq!(rest.recv().await.unwrap(), farewell);
    }
}

async fn accept_everything(mut peer: Peer, greeting: &str) {
    peer.say(greeting).await;
    peer.answer(&[
        ("EHLO", "250 fake\r\n"),
        ("MAIL", "250 ok\r\n"),
        ("RCPT", "250 ok\r\n"),
        ("DATA", "354 go\r\n"),
    ])
    .await;
    peer.hear_message().await;
    peer.say("250 2.0.0 taken\r\n").await;
    peer.answer(&[("QUIT", "221 bye\r\n")]).await;
}

#[tokio::test]
async fn broken_starttls_falls_back_to_plaintext_once() {
    let port = fake(|attempt, mut peer| async move {
        if attempt > 0 {
            return accept_everything(peer, "220 fake\r\n").await;
        }
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250-fake\r\n250 STARTTLS\r\n"),
            ("STARTTLS", "220 go\r\n"),
        ])
        .await;
        let mut stream = peer.into_stream();
        let _ = stream.write_all(b"this is not TLS at all\r\n").await;
    })
    .await;
    let to = people(&["a"]);
    let exchange = deliver(&target(port), FROM, &to, RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
    assert_eq!(exchange.tls_version, None);
    let names = step_names(&exchange);
    assert_eq!(names.iter().filter(|name| **name == "connect").count(), 2);
    assert!(
        step(&exchange, "tls")
            .reply
            .as_deref()
            .unwrap()
            .contains("failed")
    );
}

#[tokio::test]
async fn a_reply_smuggled_before_the_handshake_is_not_trusted() {
    let port = fake(|attempt, mut peer| async move {
        if attempt > 0 {
            return accept_everything(peer, "220 fake\r\n").await;
        }
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250-fake\r\n250 STARTTLS\r\n"),
            ("STARTTLS", "220 go\r\n250 injected\r\n"),
        ])
        .await;
    })
    .await;
    let strict = Target {
        tls: TlsPolicy::Required,
        ..target(port)
    };
    let exchange = deliver(&strict, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Transient]);
    assert_eq!(exchange.tls_version, None);
}

#[tokio::test]
async fn silence_after_the_final_dot_is_ambiguous_but_before_it_is_transient() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "250 ok\r\n"),
            ("RCPT", "250 ok\r\n"),
            ("RCPT", "550 5.1.1 unknown\r\n"),
            ("DATA", "354 go\r\n"),
        ])
        .await;
        peer.hear_message().await;
    })
    .await;
    let to = people(&["a", "b"]);
    let exchange = deliver(&target(port), FROM, &to, RAW).await;
    assert_eq!(
        verdicts(&exchange),
        [Verdict::Ambiguous, Verdict::Permanent]
    );
    assert_eq!(step(&exchange, "message").code, None);

    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "250 ok\r\n"),
            ("RCPT", "250 ok\r\n"),
        ])
        .await;
        peer.hear().await;
    })
    .await;
    let exchange = deliver(&target(port), FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Transient]);
}

#[tokio::test]
async fn an_early_refusal_while_the_body_is_uploading_is_reported() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "250 ok\r\n"),
            ("RCPT", "250 ok\r\n"),
            ("DATA", "354 go\r\n"),
        ])
        .await;
        peer.hear().await;
        peer.say("552 5.3.4 too big\r\n").await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    })
    .await;
    let large = b"0123456789\r\n".repeat(2 * 1024 * 1024);
    let exchange = deliver(&target(port), FROM, &people(&["a"]), &large).await;
    assert_eq!(verdicts(&exchange), [Verdict::Permanent]);
    assert_eq!(exchange.recipients[0].code, Some(552));
}

#[tokio::test]
async fn every_recipient_gets_its_own_verdict_with_pipelining() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[("EHLO", "250-fake\r\n250 PIPELINING\r\n")])
            .await;
        for command in ["MAIL", "RCPT", "RCPT", "RCPT"] {
            assert!(peer.hear().await.starts_with(command));
        }
        peer.say("250 ok\r\n250 ok\r\n450-4.2.1 busy\r\n450 4.2.1 later\r\n553 no\r\n")
            .await;
        peer.answer(&[("DATA", "354 go\r\n")]).await;
        assert_eq!(
            peer.hear_message().await,
            ["Subject: Hi", "", "..hidden dot", "Bye"]
        );
        peer.say("250 ok\r\n").await;
    })
    .await;
    let exchange = deliver(&target(port), FROM, &people(&["a", "b", "c"]), RAW).await;
    assert_eq!(
        verdicts(&exchange),
        [Verdict::Accepted, Verdict::Transient, Verdict::Permanent]
    );
    assert_eq!(exchange.recipients[1].reply, "4.2.1 busy later");
}

#[tokio::test]
async fn old_servers_are_greeted_with_helo() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 old\r\n").await;
        peer.answer(&[
            ("EHLO", "502 what\r\n"),
            ("HELO", "250 hi\r\n"),
            ("MAIL FROM:<>", "250 ok\r\n"),
            ("RCPT", "250 ok\r\n"),
            ("DATA", "354 go\r\n"),
        ])
        .await;
        peer.hear_message().await;
        peer.say("250 ok\r\n").await;
    })
    .await;
    let exchange = deliver(&target(port), "", &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
}

#[tokio::test]
async fn slow_servers_time_out_and_sender_refusals_reach_everyone() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.hear().await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    })
    .await;
    let slow = Target {
        timeout: Duration::from_millis(100),
        ..target(port)
    };
    let exchange = deliver(&slow, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Transient]);
    assert!(step(&exchange, "ehlo").ms >= 100);
    assert!(exchange.recipients[0].reply.contains("100ms"));

    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "250 ok\r\n"),
            ("RCPT", "250 ok\r\n"),
            ("DATA", "354 go\r\n"),
        ])
        .await;
        peer.hear_message().await;
        tokio::time::sleep(Duration::from_secs(5)).await;
    })
    .await;
    let exchange = deliver(&Target { port, ..slow }, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Ambiguous]);

    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250 fake\r\n"),
            ("MAIL", "550 5.7.1 sender blocked\r\n"),
            ("QUIT", "221 bye\r\n"),
        ])
        .await;
    })
    .await;
    let exchange = deliver(&target(port), FROM, &people(&["a", "b"]), RAW).await;
    assert_eq!(
        verdicts(&exchange),
        [Verdict::Permanent, Verdict::Permanent]
    );
}

#[tokio::test]
async fn the_next_address_is_tried_when_the_first_is_unreachable() {
    let server = start(options()).await;
    let dead: IpAddr = "::1".parse().unwrap();
    let several = Target {
        ips: vec![dead, LOCAL],
        ..target(server.address.port())
    };
    let exchange = deliver(&several, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
    assert_eq!(exchange.remote_ip, Some(LOCAL));
    let bound = Target {
        source_ip: Some(LOCAL),
        ..several.clone()
    };
    let exchange = deliver(&bound, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Accepted]);
    let connects = step_names(&exchange)
        .iter()
        .filter(|name| **name == "connect")
        .count();
    assert_eq!(connects, 1);
    let nowhere = Target {
        ips: Vec::new(),
        ..several
    };
    let exchange = deliver(&nowhere, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Transient]);
}

#[tokio::test]
async fn login_authentication_redacts_what_the_server_echoes() {
    let port = fake(|_, mut peer| async move {
        peer.say("220 fake\r\n").await;
        peer.answer(&[
            ("EHLO", "250-fake\r\n250 AUTH=LOGIN\r\n"),
            ("AUTH LOGIN", "334 VXNlcm5hbWU6\r\n"),
            ("dXNlcg==", "334 UGFzc3dvcmQ6\r\n"),
            ("czNjcmV0", "535 5.7.8 s3cret or czNjcmV0 is wrong\r\n"),
        ])
        .await;
    })
    .await;
    let with_login = Target {
        credentials: Some(("user".into(), "s3cret".into())),
        ..target(port)
    };
    let exchange = deliver(&with_login, FROM, &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Permanent]);
    assert!(exchange.failed_before_envelope());
    assert_eq!(
        step(&exchange, "auth").reply.as_deref(),
        Some("5.7.8 [redacted] or [redacted] is wrong")
    );
}

#[tokio::test]
async fn messages_over_the_advertised_size_and_unsafe_addresses_never_leave() {
    let server = start(ServerOptions {
        max_message_bytes: 1000,
        ..options()
    })
    .await;
    let target = target(server.address.port());
    let exchange = deliver(&target, FROM, &people(&["a"]), &[b'a'; 2000]).await;
    assert_eq!(verdicts(&exchange), [Verdict::Permanent]);
    assert_eq!(
        exchange.recipients[0].enhanced_code.as_deref(),
        Some("5.3.4")
    );
    let injected = vec![
        "a@example.test>\r\nRCPT TO:<b@example.test".to_owned(),
        "ok@example.test".to_owned(),
    ];
    let exchange = deliver(&target, FROM, &injected, RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Permanent, Verdict::Accepted]);
    let exchange = deliver(&target, "a b@example.org", &people(&["a"]), RAW).await;
    assert_eq!(verdicts(&exchange), [Verdict::Permanent]);
    assert_eq!(server.messages().len(), 1);
    assert_eq!(server.messages()[0].to, ["ok@example.test"]);
}

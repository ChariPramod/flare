use flare_mail::bounce::{Action, Kind, Report, SubType, parse};

fn read(text: &str) -> Option<Report> {
    parse(text.replace('\n', "\r\n").as_bytes())
}

fn summary(report: &Report) -> Vec<(&str, Action, Option<&str>)> {
    report
        .recipients
        .iter()
        .map(|recipient| {
            (
                recipient.address.as_str(),
                recipient.action,
                recipient.status.as_deref(),
            )
        })
        .collect()
}

const POSTFIX: &str = r#"Return-Path: <>
From: MAILER-DAEMON@mx.example.net (Mail Delivery System)
To: bounce@example.com
Subject: Undelivered Mail Returned to Sender
Auto-Submitted: auto-replied
MIME-Version: 1.0
Content-Type: multipart/report; report-type=delivery-status; boundary="b1"

--b1
Content-Type: text/plain; charset=us-ascii

This is the mail system at host mx.example.net.

--b1
Content-Type: message/delivery-status

Reporting-MTA: dns; mx.example.net
X-Postfix-Queue-ID: 4ABC
Arrival-Date: Sat, 19 Dec 2026 10:00:00 +0000 (UTC)

Final-Recipient: rfc822; forwarded@example.org
Original-Recipient: rfc822;Ada@Example.org
Action: failed
Status: 5.1.1
Remote-MTA: dns; mail.example.org
Diagnostic-Code: smtp; 550 5.1.1 <ada@example.org>: Recipient address
    rejected: User unknown

Final-Recipient: rfc822; bob@example.org
Action: delayed
Status: 4.2.2
Diagnostic-Code: smtp; 452 4.2.2 The recipient's inbox is out of storage space

--b1
Content-Type: ORIGINAL_TYPE

Message-ID: <original-1@example.com>
From: team@example.com
To: ada@example.org
Subject: Hello

Body

--b1--
"#;

#[test]
fn standard_reports_list_every_recipient() {
    for kind in ["message/rfc822", "text/rfc822-headers"] {
        let report = read(&POSTFIX.replace("ORIGINAL_TYPE", kind)).unwrap();
        assert_eq!(report.kind, Kind::Delivery);
        assert_eq!(
            report.original_message_id.as_deref(),
            Some("original-1@example.com")
        );
        assert_eq!(
            summary(&report),
            [
                ("ada@example.org", Action::Failed, Some("5.1.1")),
                ("bob@example.org", Action::Delayed, Some("4.2.2")),
            ]
        );
        assert_eq!(
            report.recipients[0].diagnostic.as_deref(),
            Some("smtp; 550 5.1.1 <ada@example.org>: Recipient address rejected: User unknown")
        );
        assert_eq!(report.recipients[0].classify().sub_type, SubType::NoEmail);
        assert_eq!(
            report.recipients[1].classify().sub_type,
            SubType::MailboxFull
        );
    }
}

#[test]
fn qmail_and_exim_notices_are_understood() {
    let qmail = r#"From: MAILER-DAEMON@example.net
To: bounce@example.com
Subject: failure notice

Hi. This is the qmail-send program at example.net.
I'm afraid I wasn't able to deliver your message to the following addresses.
This is a permanent error; I've given up. Sorry it didn't work out.

<ada@example.org>:
192.0.2.1 does not like recipient.
Remote host said: 550 5.1.1 User unknown
Giving up on 192.0.2.1.

<bob@example.org>:
Sorry, no mailbox here by that name. (#5.1.1)

--- Below this line is a copy of the message.

Return-Path: <bounce@example.com>
From: Team <team@example.com>
Message-ID: <original-2@example.com>
Subject: Hello
"#;
    let report = read(qmail).unwrap();
    assert_eq!(
        report.original_message_id.as_deref(),
        Some("original-2@example.com")
    );
    assert_eq!(
        summary(&report),
        [
            ("ada@example.org", Action::Failed, Some("5.1.1")),
            ("bob@example.org", Action::Failed, Some("5.1.1")),
        ]
    );
    assert_eq!(report.recipients[1].classify().sub_type, SubType::NoEmail);

    let exim = r#"From: Mail Delivery System <Mailer-Daemon@mx.example.net>
To: bounce@example.com
X-Failed-Recipients: ada@example.org
Subject: Mail delivery failed: returning message to sender
In-Reply-To: <original-3@example.com>

This message was created automatically by mail delivery software.

A message that you sent could not be delivered to one or more of its
recipients. This is a permanent error. The following address(es) failed:

  ada@example.org
    host mx.example.org [192.0.2.1]
    SMTP error from remote mail server after RCPT TO:<ada@example.org>:
    552 mailbox is full
"#;
    let report = read(exim).unwrap();
    assert_eq!(
        report.original_message_id.as_deref(),
        Some("original-3@example.com")
    );
    assert_eq!(
        summary(&report),
        [("ada@example.org", Action::Failed, None)]
    );
    assert_eq!(
        report.recipients[0].classify().sub_type,
        SubType::MailboxFull
    );
    let warning = exim
        .replace(
            "Mail delivery failed: returning message to sender",
            "Warning: message delayed 24 hours",
        )
        .replace("552 mailbox is full", "451 try later");
    assert_eq!(
        read(&warning).unwrap().recipients[0].action,
        Action::Delayed
    );
}

const COMPLAINT: &str = r#"From: feedback@isp.example
To: fbl@example.com
Subject: FW: Hello
MIME-Version: 1.0
Content-Type: multipart/report; report-type=feedback-report; boundary="b2"

--b2
Content-Type: text/plain

This is an email abuse report.

--b2
Content-Type: message/feedback-report

Feedback-Type: abuse
User-Agent: SomeGenerator/1.0
Version: 1
Original-Rcpt-To: <ada@example.org>

--b2
Content-Type: message/rfc822

From: team@example.com
To: ada@example.org, bob@example.org
Message-ID: <original-4@example.com>
Subject: Hello

Body

--b2--
"#;

#[test]
fn complaints_name_the_recipient_and_other_feedback_is_ignored() {
    let report = read(COMPLAINT).unwrap();
    assert_eq!(report.kind, Kind::Complaint);
    assert_eq!(
        report.original_message_id.as_deref(),
        Some("original-4@example.com")
    );
    assert_eq!(
        summary(&report),
        [("ada@example.org", Action::Complained, None)]
    );
    let anonymous = COMPLAINT.replace("Original-Rcpt-To: <ada@example.org>\n", "");
    assert_eq!(read(&anonymous).unwrap().recipients.len(), 2);
    assert_eq!(read(&COMPLAINT.replace("abuse\n", "not-spam\n")), None);
}

#[test]
fn ordinary_mail_is_never_a_bounce() {
    for text in [
        "From: ada@example.org\nTo: team@example.com\nSubject: Undeliverable parcel\n\nCall 550 5.1.1 me@example.org\n",
        "From: ada@example.org\nTo: team@example.com\nSubject: Out of office\nAuto-Submitted: auto-replied\n\nBack on Monday. Write to bob@example.org\n",
        "From: postmaster@example.org\nTo: team@example.com\nSubject: Welcome\n\nHello\n",
        "",
        "\x00\x01garbage",
    ] {
        assert_eq!(read(text), None, "{text}");
    }
}

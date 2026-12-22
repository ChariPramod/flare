use crate::support::Fixture;
use base64::{Engine, engine::general_purpose::STANDARD};

const TO: &str = "dmarc@send.example.com";

fn letter(report: &str) -> String {
    format!(
        "From: noreply@google.com\r\nTo: {TO}\r\nSubject: Report domain: example.com\r\nMIME-Version: 1.0\r\n\
         Content-Type: application/octet-stream; name=\"report.xml\"\r\nContent-Transfer-Encoding: base64\r\n\r\n{}\r\n",
        STANDARD.encode(report)
    )
}

fn report(domain: &str) -> String {
    let end = chrono::Utc::now().timestamp() - 60;
    format!(
        "<feedback><report_metadata><org_name>google.com</org_name><report_id>7</report_id><date_range>\
         <begin>{}</begin><end>{end}</end></date_range></report_metadata><policy_published><domain>{domain}</domain>\
         <p>none</p></policy_published><record><row><source_ip>192.0.2.1</source_ip><count>4</count><policy_evaluated>\
         <disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row><identifiers>\
         <header_from>{domain}</header_from></identifiers></record></feedback>",
        end - 86_400
    )
}

#[tokio::test]
async fn reports_sent_to_the_intake_address_are_stored_once() {
    let fixture = Fixture::new().await;
    let mail = letter(&report("example.com"));
    for _ in 0..2 {
        fixture
            .smtp("noreply@google.com", TO, mail.as_bytes())
            .await
            .unwrap();
    }
    assert_eq!(fixture.count("select count(*) from dmarc_reports").await, 1);
    let messages =
        "select sum(messages)::bigint from dmarc_sources where dkim_pass and not spf_pass";
    assert_eq!(fixture.count(messages).await, 4);
    assert_eq!(
        fixture.count("select count(*) from inbound_messages").await,
        0
    );
}

#[tokio::test]
async fn other_mail_to_the_intake_address_is_dropped() {
    let fixture = Fixture::new().await;
    for body in [report("other.com"), "hello".into()] {
        fixture
            .smtp("a@example.org", TO, letter(&body).as_bytes())
            .await
            .unwrap();
    }
    assert_eq!(fixture.count("select count(*) from dmarc_reports").await, 0);
    for unknown in ["dmarc@send.unknown.com", "dmarc@other.example.com"] {
        let refused = fixture
            .smtp("a@example.org", unknown, letter("x").as_bytes())
            .await;
        assert_eq!(refused.unwrap_err().code, 550);
    }
}

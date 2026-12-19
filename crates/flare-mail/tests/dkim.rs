use flare_core::testing::dkim_pair;
use flare_mail::dkim::{SigningKey, sign};

#[test]
fn signature_covers_sender_headers_but_not_message_id_or_date() {
    let pair = dkim_pair();
    let raw = b"From: a@example.com\r\nTo: b@example.org\r\nSubject: Hi\r\nDate: Sat, 19 Dec 2026 10:00:00 +0000\r\nMessage-ID: <x@example.com>\r\n\r\nHello\r\n";
    let signed = sign(
        raw,
        &SigningKey {
            domain: "example.com",
            selector: "flaretest",
            private_pem: &pair.private_pem,
        },
    )
    .unwrap();
    let text = String::from_utf8(signed).unwrap();
    assert!(text.starts_with("DKIM-Signature: "));
    assert!(text.ends_with("Hello\r\n"));
    let header = text
        .split("\r\nFrom:")
        .next()
        .unwrap()
        .replace("\r\n\t", "");
    assert!(header.contains("s=flaretest"));
    let signed_names = header
        .split("h=")
        .nth(1)
        .unwrap()
        .split(';')
        .next()
        .unwrap();
    let mut names: Vec<&str> = signed_names.split(':').collect();
    names.sort_unstable();
    assert_eq!(names, ["From", "Subject", "To"]);
}

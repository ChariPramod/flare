use flare_core::dns::FakeDns;
use flare_core::testing::dkim_pair;
use flare_mail::lint::{Input, Report, Severity, authentication, authentication_via, check};
use std::{collections::BTreeMap, net::IpAddr};

const HTML: &str = r#"<html><head><style>.a{color:red}</style></head><body>
<div style="display:none">Your order is on its way</div>
<p>Hello Ada, your order left our warehouse this morning and arrives tomorrow.</p>
<a href="https://shop.example.com/orders/1">Follow your order</a>
<img src="https://cdn.example.com/box.png" alt="A box">
</body></html>"#;

fn ids(report: &Report) -> Vec<&str> {
    report.findings.iter().map(|finding| finding.id).collect()
}

fn review(change: impl FnOnce(&mut Input<'_>)) -> Report {
    let headers = BTreeMap::new();
    let mut input = Input {
        from: "Example <orders@example.com>",
        subject: "Your order is on its way",
        html: Some(HTML),
        text: Some("Hello Ada, your order is on its way."),
        headers: &headers,
        marketing: false,
        tracking_domain: Some("links.example.com"),
    };
    change(&mut input);
    check(&input)
}

fn body(html: &str) -> Vec<String> {
    let html = HTML.replace("</body>", &format!("{html}</body>"));
    let report = review(|input| input.html = Some(Box::leak(html.into_boxed_str())));
    ids(&report).into_iter().map(ToOwned::to_owned).collect()
}

#[test]
fn a_good_email_has_a_perfect_score() {
    let report = review(|_| {});
    assert_eq!(ids(&report), Vec::<&str>::new());
    assert_eq!(report.score, 100);
}

#[test]
fn each_problem_in_the_envelope_and_subject_is_named() {
    let found = |change: fn(&mut Input<'_>)| {
        let report = review(change);
        assert!(report.score < 100);
        ids(&report).join(",")
    };
    assert_eq!(
        found(|input| input.from = "no-reply@example.com"),
        "no_reply_sender"
    );
    assert_eq!(
        found(|input| input.from = "Shop <DoNotReply@example.com>"),
        "no_reply_sender"
    );
    assert_eq!(found(|input| input.text = None), "missing_plain_text");
    assert_eq!(found(|input| input.subject = " "), "missing_subject");
    assert_eq!(
        found(|input| input.subject = "YOUR ORDER SHIPPED"),
        "spammy_subject"
    );
    assert_eq!(
        found(|input| input.subject = "Act now and save!!!"),
        "spammy_subject"
    );
    assert_eq!(
        found(|input| input.subject = "Hi {{ first_name }}"),
        "unrendered_merge_tag"
    );
    assert_eq!(
        found(|input| input.text = Some("Dear *|FNAME|*,")),
        "unrendered_merge_tag"
    );
    assert_eq!(
        found(|input| input.tracking_domain = Some("t.flare.example.net")),
        "tracking_domain_mismatch"
    );
    assert_eq!(
        found(|input| {
            input.html = None;
            input.text = None;
        }),
        "empty_body"
    );
    assert_eq!(
        found(|input| {
            input.subject = "A quiet and perfectly reasonable subject line that simply never seems to come to an end";
        }),
        "long_subject"
    );
}

#[test]
fn marketing_mail_needs_one_click_unsubscribe() {
    let with = |pairs: &[(&str, &str)]| {
        let headers: BTreeMap<String, String> = pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect();
        let report = check(&Input {
            from: "news@example.com",
            subject: "What is new in December",
            html: Some(HTML),
            text: Some("Hello"),
            headers: &headers,
            marketing: true,
            tracking_domain: None,
        });
        ids(&report).join(",")
    };
    let link = ("list-unsubscribe", "<https://example.com/u/1>");
    let post = ("List-Unsubscribe-Post", "List-Unsubscribe=One-Click");
    assert_eq!(with(&[]), "missing_unsubscribe");
    assert_eq!(with(&[link]), "missing_one_click_unsubscribe");
    assert_eq!(
        with(&[("List-Unsubscribe", "<mailto:u@example.com>"), post]),
        "missing_one_click_unsubscribe"
    );
    assert_eq!(with(&[link, post]), "");
}

#[test]
fn risky_html_is_found() {
    for (html, expected) in [
        (
            r#"<a href="https://evil.example.net/login">https://www.example.com/login</a>"#,
            "misleading_link",
        ),
        (
            r#"<a href="https://evil.example.net"><b>example</b>.com</a>"#,
            "misleading_link",
        ),
        (
            r#"<a href="https://youtu.be/abc">Watch</a>"#,
            "link_shortener",
        ),
        (r#"<a href="http://example.com/">Read</a>"#, "insecure_link"),
        (
            r#"<img src="https://example.com/a.png">"#,
            "image_without_alt",
        ),
        (
            r#"<form action="https://example.com"><p>x</p></form>"#,
            "active_content",
        ),
        ("<script>alert(1)</script>", "active_content"),
        (
            r#"<img alt="" src="data:image/png;base64,AAAA">"#,
            "embedded_base64",
        ),
    ] {
        assert_eq!(body(html), [expected], "{html}");
    }
    assert_eq!(
        body(&format!("<p>{}</p>", "A1b2".repeat(300))),
        ["embedded_base64"]
    );
    assert_eq!(body(&"<p>word word</p>".repeat(8000)), ["gmail_clipping"]);
    for harmless in [
        r#"<a href="https://www.example.com/a">shop.example.com</a>"#,
        r#"<a href="https://links.example.com/t/1">example.org</a>"#,
        r#"<a href="https://docs.example.net/">Read the file report.final</a>"#,
        r#"<a href="mailto:help@example.com">help@example.com</a>"#,
    ] {
        assert_eq!(body(harmless), Vec::<String>::new(), "{harmless}");
    }
}

#[test]
fn image_only_mail_and_foreign_links_lower_the_score() {
    let html = r#"<a href="https://other.example.net"><img alt="Sale" src="https://example.com/sale.png"></a>"#;
    let report = review(|input| input.html = Some(html));
    assert_eq!(
        ids(&report),
        [
            "image_only",
            "missing_preheader",
            "links_leave_sender_domain"
        ]
    );
    assert_eq!(report.findings[0].severity, Severity::High);
    assert_eq!(report.score, 100 - 25 - 4 - 4);
}

const SHORT_KEY: &str = "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCpMVlMN0YAbdpUHdDSaZEDi8Dxa164kNcWyxG8uVJLa0RuIy8M8KjjYKPtKYN5wfZV6IBHDECJ50BpoLxXThf3+cFUgMf/HU+NOenPcYgvTAuzuiwfduVWitvTAssWzrt+OdFrbkzzzLThKw6gZ3PkZBtIwbvNfsn+hvzPJtwsfQIDAQAB";
const SENDER: &str = "192.0.2.10";

fn ready() -> FakeDns {
    let dns = FakeDns::default();
    dns.set_txt(
        "example.com",
        &["other=1", "v=spf1 include:spf.example.net ~all"],
    );
    dns.set_txt(
        "spf.example.net",
        &["v=spf1 ip4:192.0.2.0/24 ip6:2001:db8::/32 -all"],
    );
    let key = format!("v=DKIM1; k=rsa; p={}", dkim_pair().public_key);
    dns.set_txt("flare._domainkey.example.com", &[&key]);
    dns.set_txt(
        "_dmarc.example.com",
        &["v=DMARC1; p=reject; rua=mailto:d@example.com"],
    );
    dns.set_mx("example.com", &[(10, "mx.example.com")]);
    dns
}

async fn audit(dns: &FakeDns) -> Report {
    let ip: IpAddr = SENDER.parse().unwrap();
    authentication(dns, "example.com", &["flare"], &[ip]).await
}

#[tokio::test]
async fn a_well_configured_domain_passes() {
    let dns = ready();
    let report = audit(&dns).await;
    assert_eq!(ids(&report), Vec::<&str>::new());
    assert_eq!(report.score, 100);
    let empty = audit(&FakeDns::default()).await;
    assert_eq!(
        ids(&empty),
        ["spf_missing", "dkim_missing", "dmarc_missing", "mx_missing"]
    );
    assert!(
        empty.findings[0]
            .fix
            .ends_with("v=spf1 ip4:192.0.2.10 ~all")
    );
    assert_eq!(empty.score, 15);
}

#[tokio::test]
async fn spf_problems_are_told_apart() {
    for (records, expected) in [
        (&["v=spf1 -all", "v=spf1 ~all"][..], "spf_multiple"),
        (&["v=spf1 ip4:300.1.1.1 ~all"], "spf_invalid"),
        (&["v=spf1 inlcude:spf.example.net ~all"], "spf_invalid"),
        (&["v=spf1 ip4:192.0.2.0/33 ~all"], "spf_invalid"),
        (&["v=spf1 include:missing.example.net ~all"], "spf_invalid"),
        (&["v=spf1 ip4:198.51.100.1 -all"], "spf_sender_not_allowed"),
        (
            &["v=spf1 -ip4:192.0.2.10 include:spf.example.net ~all"],
            "spf_sender_not_allowed",
        ),
        (&["v=spf1 +all"], "spf_allows_everyone"),
        (&["v=spf1 ip4:192.0.2.10"], "spf_no_default"),
        (&["v=spf1 ip4:192.0.2.10 ptr ~all"], "spf_ptr"),
        (&["v=spf1 a:mail.example.com ~all"], ""),
        (&["v=spf1 mx/30 ~all"], ""),
        (&["v=spf1 redirect=spf.example.net"], ""),
        (&["v=spf1 exists:%{i}.spf.example.net ~all"], ""),
    ] {
        let dns = ready();
        dns.set_ips("mail.example.com", &[SENDER.parse().unwrap()]);
        dns.set_ips("mx.example.com", &["192.0.2.9".parse().unwrap()]);
        dns.set_txt("example.com", records);
        assert_eq!(ids(&audit(&dns).await).join(","), expected, "{records:?}");
    }
}

#[tokio::test]
async fn spf_lookups_are_counted_through_includes_and_loops_end() {
    let dns = ready();
    let includes: Vec<String> = (0..6)
        .map(|index| format!("include:n{index}.example.net"))
        .collect();
    dns.set_txt(
        "example.com",
        &[&format!("v=spf1 {} ~all", includes.join(" "))],
    );
    for index in 0..6 {
        dns.set_txt(
            &format!("n{index}.example.net"),
            &["v=spf1 a ip4:192.0.2.10 -all"],
        );
    }
    let report = audit(&dns).await;
    assert_eq!(ids(&report), ["spf_too_many_lookups"]);
    assert!(report.findings[0].detail.contains("12 lookups"));
    dns.set_txt("example.com", &["v=spf1 include:example.com ~all"]);
    assert!(ids(&audit(&dns).await).contains(&"spf_too_many_lookups"));
}

#[tokio::test]
async fn dkim_and_dmarc_problems_are_told_apart() {
    let key = &dkim_pair().public_key;
    for (record, expected) in [
        (String::new(), "dkim_missing"),
        ("v=DKIM1; p=".into(), "dkim_revoked"),
        (format!("v=DKIM1; k=rsa; p={}", &key[..100]), "dkim_invalid"),
        (format!("v=DKIM1; t=y; p={key}"), "dkim_testing"),
        (format!("v=DKIM1; p={SHORT_KEY}"), "dkim_weak_key"),
        (
            "v=DKIM1; k=ed25519; p=11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=".into(),
            "",
        ),
    ] {
        let dns = ready();
        dns.set_txt("flare._domainkey.example.com", &[&record]);
        assert_eq!(ids(&audit(&dns).await).join(","), expected, "{record}");
    }
    for (records, expected) in [
        (
            &["v=DMARC1; p=none; rua=mailto:d@example.com"][..],
            "dmarc_not_enforced",
        ),
        (&["v=DMARC1; p=quarantine"], "dmarc_no_reports"),
        (&["v=DMARC1; p=reject", "v=DMARC1; p=none"], "dmarc_invalid"),
        (&["v=DMARC1; p=whatever"], "dmarc_invalid"),
    ] {
        let dns = ready();
        dns.set_txt("_dmarc.example.com", records);
        assert_eq!(ids(&audit(&dns).await).join(","), expected, "{records:?}");
    }
}

#[tokio::test]
async fn subdomains_inherit_dmarc_and_the_return_path_must_align() {
    let dns = ready();
    dns.set_txt(
        "_dmarc.example.com",
        &["v=DMARC1; p=reject; sp=none; rua=mailto:d@example.com"],
    );
    dns.set_txt(
        "flare._domainkey.news.example.com",
        &[&format!("v=DKIM1; p={}", dkim_pair().public_key)],
    );
    dns.set_mx("news.example.com", &[(1, "mx.example.com")]);
    let via = async |return_path: &str| {
        let ip: IpAddr = SENDER.parse().unwrap();
        let report =
            authentication_via(&dns, "news.example.com", return_path, &["flare"], &[ip]).await;
        ids(&report).join(",")
    };
    assert_eq!(via("example.com").await, "dmarc_not_enforced");
    dns.set_txt("bounce.example.org", &["v=spf1 ip4:192.0.2.10 ~all"]);
    assert_eq!(
        via("bounce.example.org").await,
        "return_path_unreachable,return_path_not_aligned,dmarc_not_enforced"
    );
    dns.set_txt(
        "_dmarc.news.example.com",
        &["v=DMARC1; p=reject; aspf=s; rua=mailto:d@example.com"],
    );
    assert_eq!(via("example.com").await, "return_path_not_aligned");
}

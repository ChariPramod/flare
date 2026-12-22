use crate::shared::Api;
use serde_json::json;
use uuid::Uuid;

fn record(ip: &str, count: u32, dkim: &str, spf: &str, disposition: &str) -> String {
    format!(
        "<record><row><source_ip>{ip}</source_ip><count>{count}</count><policy_evaluated>\
         <disposition>{disposition}</disposition><dkim>{dkim}</dkim><spf>{spf}</spf></policy_evaluated></row>\
         <identifiers><header_from>example.com</header_from></identifiers>\
         <auth_results><dkim><domain>example.com</domain><result>{dkim}</result></dkim>\
         <spf><domain>mail.test</domain><result>pass</result></spf></auth_results></record>"
    )
}

fn report(id: &str, domain: &str, records: &[String]) -> String {
    let end = chrono::Utc::now().timestamp() - 3600;
    format!(
        "<?xml version=\"1.0\"?><feedback><report_metadata><org_name>google.com</org_name><report_id>{id}</report_id>\
         <date_range><begin>{}</begin><end>{end}</end></date_range></report_metadata>\
         <policy_published><domain>{domain}</domain><p>none</p></policy_published>{}</feedback>",
        end - 86_400,
        records.concat()
    )
}

#[tokio::test]
async fn reports_become_sources_with_pass_and_fail_counts() {
    let api = Api::new().await;
    let path = format!("/domains/{}/dmarc", api.test.domain_id);
    let empty = api.get(&path).await;
    assert_eq!(empty["sources"], json!([]));
    assert_eq!(empty["summary"]["messages"], 0);
    assert_eq!(empty["intake"]["address"], "dmarc@send.example.com");
    assert_eq!(
        empty["intake"]["record"]["value"],
        "v=DMARC1; p=none; rua=mailto:dmarc@send.example.com"
    );
    api.execute(r#"update domains set dmarc_evidence = '{"inherited": true, "policy": "reject"}'"#)
        .await;
    assert_eq!(
        api.get(&path).await["intake"]["record"]["value"],
        "v=DMARC1; p=reject; rua=mailto:dmarc@send.example.com"
    );

    let first = report(
        "1",
        "example.com",
        &[
            record("192.0.2.1", 10, "pass", "fail", "none"),
            record("192.0.2.1", 2, "fail", "fail", "none"),
            record("198.51.100.7", 30, "fail", "fail", "quarantine"),
        ],
    );
    let reports = format!("{path}/reports");
    let stored = api.upload(None, &reports, first.as_bytes()).await;
    assert_eq!(stored.status, 201, "{}", stored.json);
    assert_eq!(stored.json["sources"], 3);
    let again = api.upload(None, &reports, first.as_bytes()).await;
    assert_eq!(again.expect(200)["duplicate"], true);
    let second = report(
        "2",
        "example.com",
        &[record("192.0.2.1", 5, "pass", "pass", "none")],
    );
    api.upload(None, &reports, second.as_bytes())
        .await
        .expect(201);

    let shown = api.get(&path).await;
    assert_eq!(
        shown["summary"],
        json!({"reports": 2, "messages": 47, "pass": 15, "fail": 32, "dkim_pass": 15, "spf_pass": 5})
    );
    let [unknown, ours] = &shown["sources"].as_array().unwrap()[..] else {
        panic!("{shown}");
    };
    assert_eq!(
        (&unknown["ip"], &unknown["fail"]),
        (&json!("198.51.100.7"), &json!(30))
    );
    assert_eq!(unknown["quarantined"], 30);
    assert_eq!((&ours["pass"], &ours["fail"]), (&json!(15), &json!(2)));
    assert_eq!(ours["dkim_domains"], json!(["example.com"]));
    assert_eq!(ours["reporters"], json!(["google.com"]));

    api.execute("update dmarc_reports set ends_at = now() - interval '60 days', begins_at = now() - interval '61 days'")
        .await;
    assert_eq!(api.get(&path).await["summary"]["reports"], 0);
    assert_eq!(
        api.get(&format!("{path}?days=90")).await["summary"]["reports"],
        2
    );
}

#[tokio::test]
async fn unsafe_and_foreign_reports_are_refused() {
    let api = Api::new().await;
    let reports = format!("/domains/{}/dmarc/reports", api.test.domain_id);
    let row = record("192.0.2.1", 1, "pass", "pass", "none");
    let good = report("1", "example.com", std::slice::from_ref(&row));
    let bomb = good.replace(
        "<feedback>",
        "<!DOCTYPE feedback [<!ENTITY a SYSTEM \"file:///etc/passwd\">]><feedback>",
    );
    for file in [
        Vec::new(),
        b"hello".to_vec(),
        bomb.into_bytes(),
        report("1", "other.com", &[row]).into_bytes(),
    ] {
        assert_eq!(api.upload(None, &reports, &file).await.status, 422);
    }
    for query in ["days=0", "days=91", "days=x"] {
        let path = format!("/domains/{}/dmarc?{query}", api.test.domain_id);
        assert_eq!(api.call("GET", &path, None).await.status, 422);
    }
    let viewer = api.viewer().await;
    let refused = api.upload(Some(&viewer), &reports, good.as_bytes()).await;
    assert_eq!(refused.status, 403);
    let stranger = api.stranger_key().await;
    let foreign = api.upload(Some(&stranger), &reports, good.as_bytes()).await;
    assert_eq!(foreign.status, 404);
    let path = format!("/domains/{}/dmarc", api.test.domain_id);
    assert_eq!(api.call_as(&stranger, "GET", &path, None).await.status, 404);
    let unknown = format!("/domains/{}/dmarc", Uuid::new_v4());
    assert_eq!(api.call("GET", &unknown, None).await.status, 404);
    api.execute(
        "insert into dmarc_reports(org_id, environment_id, domain_id, reporter, report_id, policy, begins_at, ends_at)
         select org_id, environment_id, id, 'x', n::text, 'none', now(), now() from domains, generate_series(1, 1000) as n",
    )
    .await;
    let full = api.upload(None, &reports, good.as_bytes()).await;
    assert_eq!(full.status, 429);
}

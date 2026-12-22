use crate::shared::{Api, NONE};
use serde_json::{Value, json};

const LIST: &str = "/v1/operator/organizations";

fn names(found: &Value) -> Vec<&str> {
    let rows = found["data"].as_array().unwrap();
    rows.iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn counts_are_not_mixed_between_organizations() {
    let api = Api::new().await;
    let (own, other) = (api.test.tenant(), api.stranger().await);
    let mut sent = Vec::new();
    for ago in ["1 hour", "2 days", "3 days", "4 days"] {
        sent.push(api.sent(own, ago).await);
    }
    api.sent(own, "31 days").await;
    for _ in 0..2 {
        api.event(own, sent[0], "bounced", "hard_bounce", "smtp")
            .await;
    }
    api.event(own, sent[1], "complained", "complaint", "smtp")
        .await;
    let captured = api.sent(other, "1 hour").await;
    api.execute(&format!(
        "update messages set sandbox = true where id = '{captured}'"
    ))
    .await;
    api.event(other, captured, "bounced", "hard_bounce", "smtp")
        .await;
    api.execute(&format!(
        "update sending_policies set route_bindings = '{{\"marketing\": {{\"id\": \"x\", \"revision\": 1}}}}'
         where org_id = '{}'",
        api.org()
    ))
    .await;
    let found = api.get(LIST).await.expect(200);
    assert_eq!(
        (&found["total"], &found["page"], &found["limit"]),
        (&json!(2), &json!(1), &json!(25))
    );
    assert_eq!(names(&found), ["Acme", "Globex"]);
    let acme = &found["data"][0];
    for (field, value) in [
        ("state", json!("approved")),
        ("transactional_approved", json!(false)),
        ("marketing_approved", json!(true)),
        ("recipients_24h", json!(1)),
        ("recipients_30d", json!(4)),
        ("bounced_30d", json!(1)),
        ("complained_30d", json!(1)),
        ("bounce_rate", json!(0.25)),
        ("complaint_rate", json!(0.25)),
        ("verified_domains", json!(1)),
        ("members", json!(1)),
    ] {
        assert_eq!(acme[field], value, "{field}");
    }
    assert_eq!(found["data"][1]["bounced_30d"], 0);
    let detail = api
        .get(&format!("{LIST}/{}", other.org_id))
        .await
        .expect(200);
    assert_eq!(detail["name"], "Globex");
    assert_eq!(detail["member_list"], json!([]));
    assert_eq!(detail["failures"], json!([]));
    assert_eq!(detail["domains"][0]["name"], "globex.com");
}

#[tokio::test]
async fn test_addresses_are_not_bounces() {
    let api = Api::new().await;
    let own = api.test.tenant();
    let sent = api.sent(own, "1 hour").await;
    api.event(own, sent, "bounced", "hard_bounce", "smtp").await;
    let domain = api.test.app.config.test_domains.first().unwrap().clone();
    api.execute(&format!(
        "update delivery_events set recipient = 'bounced@{domain}'"
    ))
    .await;
    let found = api.get(LIST).await.expect(200);
    assert_eq!(found["data"][0]["bounced_30d"], 0);
}

#[tokio::test]
async fn organizations_are_paged_and_searched_by_name() {
    let api = Api::new().await;
    for name in ["Cedar", "acorn", "Birch_1"] {
        let body = json!({"name": name, "owner_email": "a@a.example"});
        api.post(LIST, body).await.expect(201);
    }
    let read = async |query: &str| {
        let found = api.get(&format!("{LIST}?{query}")).await.expect(200);
        (found["total"].as_i64().unwrap(), names(&found).join(","))
    };
    assert_eq!(read("limit=2").await, (4, "Acme,acorn".into()));
    assert_eq!(read("limit=2&page=2").await, (4, "Birch_1,Cedar".into()));
    assert_eq!(read("q=h_").await, (1, "Birch_1".into()));
    assert_eq!(read("q=nobody").await, (0, String::new()));
    let long = format!("q={}", "x".repeat(121));
    for wrong in ["limit=0", "page=0", "limit=x", "q=%00", &long] {
        let answer = api.get(&format!("{LIST}?{wrong}")).await;
        assert_eq!(answer.status, 400, "{wrong}");
    }
}

#[tokio::test]
async fn a_slow_count_does_not_hide_an_organization() {
    let api = Api::new().await;
    api.execute(
        "alter table sending_quota rename to sending_quota_kept;
         create function too_slow() returns setof sending_quota_kept language plpgsql as $$
            begin raise exception using errcode = '57014'; end $$;
         create view sending_quota as select * from too_slow()",
    )
    .await;
    let found = api.get(LIST).await.expect(200);
    let row = &found["data"][0];
    assert_eq!(row["recipients_30d"], Value::Null);
    assert_eq!(row["bounced_30d"], 0);
    assert_eq!(row["bounce_rate"], Value::Null);
    let detail = api.get(&format!("{LIST}/{}", api.org())).await.expect(200);
    assert_eq!(detail["recipients_24h"], Value::Null);
    assert_eq!(detail["state"], "approved");
}

#[tokio::test]
async fn the_detail_shows_people_domains_and_failures_without_secrets() {
    let api = Api::new().await;
    let own = api.test.tenant();
    let failed = api.message(own, "failed", None).await;
    api.execute(&format!(
        "update messages set error = 'Refused by the receiver' where id = '{failed}'"
    ))
    .await;
    api.execute(&format!(
        "insert into invites(org_id, email, role, token_hash, expires_at)
         values ('{}', 'late@example.org', 'viewer', 'private-hash', now() - interval '1 day')",
        api.org()
    ))
    .await;
    let detail = api.get(&format!("{LIST}/{}", api.org())).await.expect(200);
    assert_eq!(detail["member_list"][0]["email"], "owner@example.com");
    assert_eq!(detail["member_list"][0]["mfa_enabled"], false);
    assert_eq!(detail["invites"][0]["expired"], true);
    assert_eq!(detail["environments"][0]["delivery_mode"], "capture");
    assert_eq!(detail["domains"][0]["environment"], "Development");
    assert_eq!(detail["campaigns"], json!([]));
    assert_eq!(detail["failures"][0]["error"], "Refused by the receiver");
    assert_eq!(detail["failures"][0]["subject"], "Hello");
    let text = detail.to_string();
    for private in ["private-hash", "token", "dkim_private", "mfa_secret"] {
        assert!(!text.contains(private), "{private}");
    }
    assert_eq!(api.get(&format!("{LIST}/{NONE}")).await.status, 404);
}

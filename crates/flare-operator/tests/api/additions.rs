use crate::shared::{Api, NONE, REASON};
use serde_json::{Value, json};

const LIST: &str = "/operator/organizations";

fn names(found: &Value) -> String {
    let rows = found["data"].as_array().unwrap();
    let names: Vec<&str> = rows
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    names.join(",")
}

async fn three(api: &Api) {
    let (own, other) = (api.test.tenant(), api.stranger().await);
    api.sent(own, "1 day").await;
    for _ in 0..2 {
        let sent = api.sent(own, "2 days").await;
        api.event(own, sent, "bounced", "hard_bounce", "smtp").await;
    }
    api.sent(own, "2 days").await;
    let sent = api.sent(other, "2 days").await;
    api.event(other, sent, "bounced", "hard_bounce", "smtp")
        .await;
    api.sent(other, "2 days").await;
    api.sent(other, "2 days").await;
    let sent = api.sent(other, "2 days").await;
    api.event(other, sent, "complained", "complaint", "smtp")
        .await;
    api.sent(other, "2 days").await;
    api.execute(
        "insert into organizations(name, slug, created_at) values ('initech', 'initech', now() - interval '9 days')",
    )
    .await;
}

#[tokio::test]
async fn organizations_are_sorted_on_the_server() {
    let api = Api::new().await;
    three(&api).await;
    for (query, expected) in [
        ("", "Acme,Globex,initech"),
        ("?sort=name&order=desc", "initech,Globex,Acme"),
        ("?sort=created_at", "Globex,Acme,initech"),
        ("?sort=created_at&order=asc", "initech,Acme,Globex"),
        ("?sort=recipients_30d", "Globex,Acme,initech"),
        ("?sort=recipients_30d&order=asc", "initech,Acme,Globex"),
        ("?sort=bounce_rate", "Acme,Globex,initech"),
        ("?sort=complaint_rate", "Globex,Acme,initech"),
        ("?search=E&sort=created_at", "Globex,Acme,initech"),
        ("?search=lob", "Globex"),
        ("?search=%25", ""),
    ] {
        let found = api.get(&format!("{LIST}{query}")).await.expect(200);
        assert_eq!(names(&found), expected, "{query}");
        assert_eq!(found["object"], "list");
        assert_eq!(found["has_more"], false);
        let total = expected.split(',').filter(|name| !name.is_empty()).count();
        assert_eq!(found["total"], total, "{query}");
    }
    let found = api.get(LIST).await.expect(200);
    let acme = &found["data"][0];
    assert_eq!(acme["object"], "organization");
    assert_eq!(acme["recipients_30d"], 4);
    assert_eq!(acme["bounce_rate"], 0.5);
    let old = api.get("/v1/operator/organizations").await.expect(200);
    let mut same = acme.clone();
    same.as_object_mut().unwrap().remove("object");
    assert_eq!(old["data"][0], same);
}

#[tokio::test]
async fn sorted_organizations_are_paged_in_both_directions() {
    let api = Api::new().await;
    three(&api).await;
    let read = async |query: String| {
        let found = api
            .get(&format!("{LIST}?sort=bounce_rate&{query}"))
            .await
            .expect(200);
        assert_eq!(found["total"], 3);
        let more = found["has_more"].as_bool().unwrap();
        (names(&found), more, found["data"].clone())
    };
    let (first, more, data) = read("limit=2".into()).await;
    assert_eq!((first.as_str(), more), ("Acme,Globex", true));
    let last = data[1]["id"].as_str().unwrap();
    let (next, more, data) = read(format!("limit=2&after={last}")).await;
    assert_eq!((next.as_str(), more), ("initech", false));
    let cursor = data[0]["id"].as_str().unwrap();
    let (back, more, _) = read(format!("limit=1&before={cursor}")).await;
    assert_eq!((back.as_str(), more), ("Globex", true));
    for wrong in [
        "sort=other".to_owned(),
        "order=up".into(),
        "limit=0".into(),
        "limit=101".into(),
        "after=x".into(),
        format!("after={NONE}"),
        format!("after={cursor}&before={cursor}"),
        format!("search={}", "x".repeat(121)),
    ] {
        let answer = api.get(&format!("{LIST}?{wrong}")).await;
        assert!(
            [400, 422].contains(&answer.status.as_u16()),
            "{wrong} {}",
            answer.status
        );
    }
}

#[tokio::test]
async fn a_sort_that_cannot_count_says_so() {
    let api = Api::new().await;
    api.execute(
        "alter table sending_quota rename to sending_quota_kept;
         create function too_slow() returns setof sending_quota_kept language plpgsql as $$
            begin raise exception using errcode = '57014'; end $$;
         create view sending_quota as select * from too_slow()",
    )
    .await;
    let answer = api.get(&format!("{LIST}?sort=bounce_rate")).await;
    assert_eq!(answer.status, 503);
    assert_eq!(answer.json["name"], "sort_unavailable");
    assert!(answer.json["hint"].is_string());
    let found = api.get(LIST).await.expect(200);
    assert_eq!(found["data"][0]["recipients_30d"], Value::Null);
}

#[tokio::test]
async fn keys_are_listed_without_their_secret() {
    let api = Api::new().await;
    let other = api.stranger().await;
    let (foreign, _) = api.test.create_key(other, "full_access", None).await;
    let domain = Some(api.test.domain_id);
    let (second, _) = api
        .test
        .create_key(api.test.tenant(), "sending_access", domain)
        .await;
    api.execute(&format!(
        "update api_keys set revoked_at = now(), mail_traffic_class = 'marketing',
            created_at = now() + interval '1 second' where id = '{second}'"
    ))
    .await;
    let path = format!("{LIST}/{}/api-keys", api.org());
    let found = api.get(&path).await.expect(200);
    let keys = found["data"].as_array().unwrap();
    assert_eq!(keys.len(), 2);
    assert_eq!(keys[0]["id"], json!(second));
    assert_eq!(keys[0]["domain"], "example.com");
    assert_eq!(keys[0]["traffic_class"], "marketing");
    assert!(keys[0]["revoked_at"].is_string());
    let fields: Vec<&str> = keys[1]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        fields,
        [
            "created_at",
            "critical_sending",
            "domain",
            "environment",
            "expires_at",
            "id",
            "last_used_at",
            "name",
            "object",
            "permission",
            "prefix",
            "revoked_at",
            "traffic_class"
        ]
    );
    assert_eq!(keys[1]["object"], "api_key");
    assert_eq!(keys[1]["environment"], "Development");
    let text = found.to_string();
    let hash: String = api
        .value(&format!(
            "select token_hash from api_keys where id = '{}'",
            api.test.key_id
        ))
        .await;
    for private in [&api.test.key, &hash, &foreign.to_string()] {
        assert!(!text.contains(private.as_str()));
    }
    let first = api.get(&format!("{path}?limit=1")).await.expect(200);
    assert_eq!(first["has_more"], true);
    let next = api
        .get(&format!("{path}?limit=1&after={second}"))
        .await
        .expect(200);
    assert_eq!(next["data"][0]["id"], json!(api.test.key_id));
    let unknown = format!("{LIST}/{NONE}/api-keys");
    assert_eq!(api.get(&unknown).await.status, 404);
    let wrong = format!("{LIST}/nope/api-keys");
    assert_eq!(api.get(&wrong).await.status, 422);
}

#[tokio::test]
async fn a_route_names_the_organizations_that_use_it() {
    let api = Api::new().await;
    let other = api.stranger().await;
    let route = api.route("transactional", "relay", "8.8.8.8").await;
    let id = route["id"].as_str().unwrap();
    let path = format!("/operator/mail-routes/{id}/1/organizations");
    let nobody = api.get(&path).await.expect(200);
    assert_eq!(
        nobody,
        json!({"object": "list", "has_more": false, "data": [], "total": 0})
    );
    let body = json!({"reason": REASON, "expected_revision": 0,
        "route_bindings": {"transactional": {"id": id, "revision": 1}}});
    let policy = format!("/v1/operator/sending-policies/{}", api.org());
    api.patch(&policy, body).await.expect(200);
    let waiting = api.message(other, "held", None).await;
    let finished = api.message(other, "sent", None).await;
    api.execute(&format!(
        "update messages set route_id = '{id}', route_revision = 1 where id in ('{waiting}', '{finished}');
         update messages set delivery_finished_at = now() where id = '{finished}'"
    ))
    .await;
    let used = api.get(&path).await.expect(200);
    assert_eq!(
        used["data"],
        json!([
            {"object": "organization", "id": api.org(), "name": "Acme", "state": "approved",
             "purposes": ["transactional"], "waiting_emails": 0},
            {"object": "organization", "id": other.org_id, "name": "Globex", "state": "pending_review",
             "purposes": [], "waiting_emails": 1},
        ])
    );
    assert_eq!(used["total"], 2);
    let first = api.get(&format!("{path}?limit=1")).await.expect(200);
    assert_eq!(
        (names(&first).as_str(), &first["has_more"]),
        ("Acme", &json!(true))
    );
    let revision = path.replace("/1/", "/2/");
    let unknown = api.get(&revision).await;
    assert_eq!(unknown.status, 404);
    assert_eq!(unknown.json["code"], "route_not_found");
    for wrong in [path.replace("/1/", "/x/"), path.replace(id, "nope")] {
        assert_eq!(api.get(&wrong).await.status, 422);
    }
}

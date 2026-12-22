use crate::shared::{Api, ids};
use chrono::{Duration, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

async fn scheduled(api: &Api, subject: &str) -> Uuid {
    let at = Utc::now() + Duration::days(1);
    api.send(json!({"subject": subject, "scheduled_at": at}))
        .await
}

#[tokio::test]
async fn many_emails_are_canceled_by_filter_or_id() {
    let api = Api::new().await;
    let first = scheduled(&api, "Launch A").await;
    let second = scheduled(&api, "Launch B").await;
    let other = scheduled(&api, "Invoice").await;
    let launch = json!({"subject": "launch"});
    let count = api
        .post(
            "/emails/cancel",
            json!({"filter": launch, "dry_run": true}),
            200,
        )
        .await;
    assert_eq!(
        count,
        json!({"object": "email_bulk_cancel", "dry_run": true, "matched": 2})
    );
    assert_eq!(
        api.get(&format!("/emails/{first}")).await["status"],
        "scheduled"
    );

    let page = api
        .post("/emails/cancel", json!({"filter": launch, "limit": 1}), 200)
        .await;
    assert_eq!(page["has_more"], true);
    assert_eq!(ids(&page), [second.to_string()]);
    let rest = api
        .post("/emails/cancel", json!({"filter": launch}), 200)
        .await;
    assert_eq!(
        (ids(&rest), &rest["has_more"]),
        (vec![first.to_string()], &json!(false))
    );
    assert_eq!(
        api.get(&format!("/emails/{first}")).await["status"],
        "canceled"
    );

    let missing = Uuid::new_v4();
    let named = api
        .post(
            "/emails/cancel",
            json!({"ids": [first, other, other, missing]}),
            200,
        )
        .await;
    assert_eq!(ids(&named).len(), 3);
    assert_eq!(named["data"][0]["error"]["name"], "validation_error");
    assert_eq!(named["data"][1]["status"], "canceled");
    assert_eq!(named["data"][2]["error"]["name"], "not_found");
}

#[tokio::test]
async fn many_emails_are_sent_again_once_per_key() {
    let api = Api::new().await;
    let file = json!([{"filename": "a.txt", "content": "aGk="}]);
    let first = api
        .send(json!({"subject": "Receipt 1", "attachments": file}))
        .await;
    let second = api.send(json!({"subject": "Receipt 2"})).await;
    let purged = api.send(json!({"subject": "Old"})).await;
    sqlx::query("update messages set content_purged_at = now() where id = $1")
        .bind(purged)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let body = json!({"filter": {"subject": "receipt"}});
    let resend = async || {
        api.test
            .call_with(
                &api.router,
                "POST",
                "/emails/resend",
                Some(body.clone()),
                &[("idempotency-key", "again")],
            )
            .await
    };
    let sent = resend().await.expect(200);
    assert_eq!(ids(&sent), [second.to_string(), first.to_string()]);
    let copy = sent["data"][1]["new_id"].as_str().unwrap();
    let copy = api.get(&format!("/emails/{copy}")).await;
    assert_eq!(copy["subject"], "Receipt 1");
    assert_eq!(copy["attachments"][0]["filename"], "a.txt");
    let replayed = resend().await;
    assert_eq!(replayed.headers["idempotent-replayed"], "true");
    assert_eq!(replayed.json, sent);
    assert_eq!(ids(&api.get("/emails?subject=receipt").await).len(), 4);

    let named = api
        .post("/emails/resend", json!({"ids": [purged, first]}), 200)
        .await;
    assert_eq!(named["data"][0]["id"], json!(purged));
    assert!(named["data"][0]["error"]["message"].is_string());
    assert!(named["data"][1]["new_id"].is_string());
    let count = api
        .post(
            "/emails/resend",
            json!({"ids": [purged, first], "dry_run": true}),
            200,
        )
        .await;
    assert_eq!(count["matched"], 1);
}

#[tokio::test]
async fn bulk_requests_are_checked_and_stay_in_their_tenant() {
    let api = Api::new().await;
    let id = scheduled(&api, "Mine").await;
    for path in ["/emails/cancel", "/emails/resend"] {
        for body in [
            json!({}),
            json!({"ids": []}),
            json!({"ids": ["nope"]}),
            json!({"ids": [id], "filter": {"subject": "a"}}),
            json!({"ids": [id], "limit": 1}),
            json!({"filter": {}}),
            json!({"filter": {"subject": null}}),
            json!({"filter": {"subjct": "a"}}),
            json!({"filter": {"subject": "a"}, "limit": 0}),
            json!({"filter": {"subject": "a"}, "limit": 1001}),
            json!({"filter": {"to": "nobody"}}),
            json!({"filter": {"subject": "a"}, "dryrun": true}),
        ] {
            let answer = api.call("POST", path, Some(body.clone())).await;
            assert_eq!(answer.status, 422, "{path} {body}");
        }
        let body = json!({"ids": [id]});
        let viewer = api.viewer().await;
        let refused = api.call_as(&viewer, "POST", path, Some(body.clone())).await;
        assert_eq!(refused.status, 403);
        let stranger = api.stranger_key().await;
        let foreign = api.call_as(&stranger, "POST", path, Some(body)).await;
        assert_eq!(foreign.expect(200)["data"][0]["error"]["name"], "not_found");
        let filter = json!({"filter": {"subject": "Mine"}, "dry_run": true});
        let foreign = api.call_as(&stranger, "POST", path, Some(filter)).await;
        assert_eq!(foreign.expect(200)["matched"], 0);
    }
    assert_eq!(
        api.get(&format!("/emails/{id}")).await["status"],
        "scheduled"
    );
}

#[tokio::test]
async fn emails_are_exported_with_the_filters_of_the_list() {
    let api = Api::new().await;
    let id = api
        .send(json!({"subject": "=Sum, \"quoted\"", "tags": [{"name": "kind", "value": "sum"}]}))
        .await;
    api.send(json!({"subject": "Other"})).await;
    let csv = api.call("GET", "/emails/export?tag=kind:sum", None).await;
    assert_eq!(csv.status, 200);
    assert_eq!(csv.headers["content-type"], "text/csv; charset=utf-8");
    assert_eq!(
        csv.headers["content-disposition"],
        "attachment; filename=\"emails.csv\""
    );
    let text = String::from_utf8(csv.bytes.to_vec()).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 2, "{text}");
    assert!(lines[0].starts_with("id,message_id,from,to,"));
    assert!(lines[1].starts_with(&id.to_string()));
    assert!(lines[1].contains("\"'=Sum, \"\"quoted\"\"\"") && lines[1].contains("kind:sum"));

    let lines = api.call("GET", "/emails/export?format=jsonl", None).await;
    let text = String::from_utf8(lines.bytes.to_vec()).unwrap();
    let emails: Vec<Value> = text
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(emails.len(), 2);
    assert_eq!(emails[1]["id"], json!(id));

    for query in ["format=xml", "subjct=a", "to=nobody", "domain_id=x"] {
        let refused = api
            .call("GET", &format!("/emails/export?{query}"), None)
            .await;
        assert_eq!(refused.status, 422, "{query}");
    }
    let stranger = api.stranger_key().await;
    let empty = api.call_as(&stranger, "GET", "/emails/export", None).await;
    assert_eq!(empty.bytes.iter().filter(|byte| **byte == b'\n').count(), 1);
}

#[tokio::test]
async fn an_export_reads_page_after_page() {
    let api = Api::new().await;
    let id = api.send(json!({"subject": "Many"})).await;
    sqlx::query(
        "insert into messages(id, org_id, environment_id, domain_id, request, envelope_from, status, created_at)
         select gen_random_uuid(), org_id, environment_id, domain_id, request, envelope_from, 'delivered', now() - n * interval '1 second'
         from messages, generate_series(1, 1200) as n where id = $1",
    )
    .bind(id)
    .execute(&api.test.app.db)
    .await
    .unwrap();
    let all = api.call("GET", "/emails/export", None).await;
    let text = String::from_utf8(all.bytes.to_vec()).unwrap();
    let mut rows: Vec<&str> = text.lines().skip(1).map(|line| &line[..36]).collect();
    rows.sort_unstable();
    rows.dedup();
    assert_eq!(rows.len(), 1201);
}

use crate::shared::{Api, ids};
use serde_json::json;

#[tokio::test]
async fn suppressions_follow_resend() {
    let api = Api::new().await;
    let body = json!({"email": "Ada@Example.org"});
    let (first, second) = tokio::join!(
        api.call("POST", "/suppressions", Some(body.clone())),
        api.call("POST", "/suppressions", Some(body))
    );
    let added = first.expect(201);
    assert_eq!(added, second.expect(201));
    assert_eq!(added["object"], "suppression");
    let id = added["id"].as_str().unwrap();
    let found = api.get("/suppressions/ada@example.org").await;
    assert_eq!(found, api.get(&format!("/suppressions/{id}")).await);
    assert_eq!(found["email"], "ada@example.org");
    assert_eq!(found["origin"], "manual");
    let sent = api.send(json!({})).await;
    assert_eq!(
        api.get(&format!("/emails/{sent}")).await["last_event"],
        "suppressed"
    );
    let removed = api
        .call("DELETE", "/suppressions/ada@example.org", None)
        .await
        .expect(200);
    assert_eq!(
        removed,
        json!({"object": "suppression", "id": id, "deleted": true})
    );
    api.call("GET", &format!("/suppressions/{id}"), None)
        .await
        .expect(404);
    let events: Vec<String> = sqlx::query_scalar(
        "select type from event_outbox where type like 'suppression.%' order by created_at",
    )
    .fetch_all(&api.test.app.db)
    .await
    .unwrap();
    assert_eq!(events, ["suppression.added", "suppression.removed"]);
}

#[tokio::test]
async fn bounces_and_complaints_cannot_be_removed() {
    let api = Api::new().await;
    sqlx::query("insert into suppressions(org_id, address, reason, protected) values ($1, 'gone@example.org', 'hard_bounce', true)")
        .bind(api.test.org_id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let refused = api
        .call("DELETE", "/suppressions/gone@example.org", None)
        .await
        .expect(409);
    assert_eq!(refused["name"], "suppression_protected");
    assert!(refused["hint"].is_string());
    let added = api
        .post(
            "/suppressions/batch/add",
            json!({"emails": ["a@example.org", "b@example.org", "A@example.org"]}),
            201,
        )
        .await;
    let added_ids = ids(&added);
    assert_eq!(added_ids[0], added_ids[2]);
    let bounced = api.get("/suppressions?origin=bounce").await;
    assert_eq!(bounced["data"][0]["email"], "gone@example.org");
    assert_eq!(
        ids(&api.get("/suppressions?origin=manual&limit=1").await).len(),
        1
    );
    let removed = api
        .post(
            "/suppressions/batch/remove",
            json!({"emails": ["a@example.org", "gone@example.org", "b@example.org"]}),
            200,
        )
        .await;
    assert_eq!(ids(&removed), added_ids[..2]);
    assert_eq!(removed["errors"][0]["index"], 1);
    assert_eq!(ids(&api.get("/suppressions").await).len(), 1);
    for invalid in [
        json!({}),
        json!({"emails": []}),
        json!({"emails": ["x"], "ids": ["y"]}),
    ] {
        api.post("/suppressions/batch/remove", invalid, 422).await;
    }
}

#[tokio::test]
async fn another_organization_has_its_own_list() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let added = api
        .post("/suppressions", json!({"email": "ada@example.org"}), 201)
        .await;
    let path = format!("/suppressions/{}", added["id"].as_str().unwrap());
    for path in [path.as_str(), "/suppressions/ada@example.org"] {
        api.call_as(&stranger.key, "GET", path, None)
            .await
            .expect(404);
        api.call_as(&stranger.key, "DELETE", path, None)
            .await
            .expect(404);
    }
    let listed = api
        .call_as(&stranger.key, "GET", "/suppressions", None)
        .await
        .expect(200);
    assert!(ids(&listed).is_empty());
    api.get(&path).await;
}

#[tokio::test]
async fn an_emailed_bounce_names_its_email_and_can_be_removed() {
    let api = Api::new().await;
    let sent = api
        .send(json!({"to": "gone@example.org"}))
        .await
        .to_string();
    for statement in [
        "insert into suppressions(org_id, address, reason, protected)
            select org_id, address, 'hard_bounce', false from message_recipients where message_id = $1::uuid",
        "update message_recipients set status = 'bounced' where message_id = $1::uuid",
    ] {
        sqlx::query(statement)
            .bind(&sent)
            .execute(&api.test.app.db)
            .await
            .unwrap();
    }
    let found = api.get("/suppressions/gone@example.org").await;
    assert_eq!(found["origin"], "bounce");
    assert_eq!(found["source_id"], sent.as_str());
    api.call("DELETE", "/suppressions/gone@example.org", None)
        .await
        .expect(200);
}

#[tokio::test]
async fn suppressions_move_between_files_and_the_list() {
    let api = Api::new().await;
    let file = b"email,reason\r\nAda@example.org,bounce\r\n'+bob@example.org,\r\nada@example.org,manual\r\nnobody,manual\r\n";
    let imported = api.upload(None, "/suppressions/import", file).await;
    let imported = imported.expect(200);
    assert_eq!(
        (
            &imported["added"],
            &imported["already_suppressed"],
            &imported["refused"]
        ),
        (&json!(2), &json!(0), &json!(1))
    );
    assert_eq!(imported["errors"][0]["line"], 5);
    let ada = api.get("/suppressions/ada@example.org").await;
    assert_eq!(
        (&ada["reason"], &ada["protected"]),
        (&json!("hard_bounce"), &json!(false))
    );
    let events: i64 = sqlx::query_scalar(
        "select count(*) from event_outbox where type = 'suppression.added' and data->>'id' is not null",
    )
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    assert_eq!(events, 2);
    let audits: i64 = sqlx::query_scalar(
        "select count(*) from audit_logs where action = 'suppressions.imported' and metadata->>'added' = '2'",
    )
    .fetch_one(&api.test.app.db)
    .await
    .unwrap();
    assert_eq!(audits, 1);

    let export = api.call("GET", "/suppressions/export", None).await;
    assert_eq!(export.headers["content-type"], "text/csv; charset=utf-8");
    let text = String::from_utf8(export.bytes.to_vec()).unwrap();
    assert!(text.starts_with("email,reason,source_id,created_at,protected\r\n"));
    assert!(text.contains("ada@example.org,hard_bounce,,"));
    assert!(text.contains("'+bob@example.org,manual,,"));
    let back = api
        .upload(None, "/suppressions/import", text.as_bytes())
        .await;
    assert_eq!(back.expect(200)["already_suppressed"], 2);
    let bounces = api
        .call(
            "GET",
            "/suppressions/export?origin=bounce&format=jsonl",
            None,
        )
        .await;
    let lines = String::from_utf8(bounces.bytes.to_vec()).unwrap();
    assert_eq!(lines.lines().count(), 1);
    api.call("DELETE", "/suppressions/ada@example.org", None)
        .await
        .expect(200);
}

#[tokio::test]
async fn suppression_files_are_checked_and_private() {
    let api = Api::new().await;
    for file in ["", "name\nAda\n", "\u{0}"] {
        let refused = api
            .upload(None, "/suppressions/import", file.as_bytes())
            .await;
        assert_eq!(refused.status, 422, "{file:?}");
    }
    let refused = api
        .call("GET", "/suppressions/export?format=xml", None)
        .await;
    assert_eq!(refused.status, 422);
    let viewer = api.viewer().await;
    let refused = api
        .upload(Some(&viewer), "/suppressions/import", b"a@example.org")
        .await;
    assert_eq!(refused.status, 403);
    api.upload(None, "/suppressions/import", b"a@example.org")
        .await
        .expect(200);
    let stranger = api.stranger_key().await;
    let foreign = api
        .call_as(&stranger, "GET", "/suppressions/export", None)
        .await;
    assert!(!String::from_utf8_lossy(&foreign.bytes).contains("a@example.org"));
}

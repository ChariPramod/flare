use crate::support::{Audience, id};
use serde_json::{Value, json};
use uuid::Uuid;

fn row<'a>(listing: &'a Value, email: &str) -> &'a Value {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["email"] == email)
        .unwrap()
}

fn order(listing: &Value) -> String {
    let rows = listing["data"].as_array().unwrap().iter();
    rows.map(|row| row["email"].as_str().unwrap().split('@').next().unwrap())
        .collect::<Vec<_>>()
        .join(" ")
}

async fn engaged(app: &Audience) -> Uuid {
    let news = app.segment("News").await;
    app.people(news, 3).await;
    app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    let sent: Vec<(Uuid, String)> =
        sqlx::query_as("select message_id, address from message_recipients order by address")
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    for ((message, address), (opens, clicks)) in sent.iter().zip([(1, 0), (4, 2), (0, 0)]) {
        sqlx::query(
            "update message_recipients set open_count = $2, click_count = $3 where message_id = $1",
        )
        .bind(message)
        .bind(opens)
        .bind(clicks)
        .execute(&app.app.db)
        .await
        .unwrap();
        if opens > 0 {
            app.happened(*message, "opened", address, json!({})).await;
        }
        app.happened(*message, "opened", address, json!({"automated": true}))
            .await;
    }
    sqlx::query("update delivery_events set created_at = '2026-01-02T00:00:00Z' where recipient = 'p1@example.org' and data = '{}' and type = 'opened'")
        .execute(&app.app.db)
        .await
        .unwrap();
    news
}

#[tokio::test]
async fn every_row_says_how_the_contact_is_doing() {
    let app = Audience::new().await;
    let news = engaged(&app).await;
    let found = app.get("/contacts").await;
    let busy = row(&found, "p1@example.org");
    assert_eq!((&busy["opens"], &busy["clicks"]), (&json!(4), &json!(2)));
    assert_eq!(busy["last_activity_at"], "2026-01-02T00:00:00Z");
    assert_eq!(busy["segments"], json!([{"id": news, "name": "News"}]));
    assert_eq!(busy["consent_source"], "api");
    let quiet = row(&found, "p2@example.org");
    assert_eq!(
        (&quiet["opens"], &quiet["last_activity_at"]),
        (&json!(0), &Value::Null)
    );
    let one = app.get("/contacts/p1@example.org").await;
    assert_eq!(one["opens"], 4);
    let members = app.get(&format!("/segments/{news}/contacts")).await;
    assert_eq!(row(&members, "p1@example.org")["clicks"], 2);
    let stranger = app.stranger().await;
    let foreign = app.status_with(&stranger, "GET", "/contacts/p1@example.org", None);
    assert_eq!(foreign.await, 404);
}

#[tokio::test]
async fn contacts_are_sorted_by_what_a_row_shows() {
    let app = Audience::new().await;
    engaged(&app).await;
    app.contact("zoe@example.org", json!({"unsubscribed": true}))
        .await;
    sqlx::query("update contacts set consent_source = 'import' where email = 'p0@example.org'")
        .execute(&app.app.db)
        .await
        .unwrap();
    for (query, first) in [
        ("sort=opens", "p1 p0"),
        ("sort=clicks", "p1"),
        ("sort=last_activity_at", "p0 p1"),
        ("sort=segments&order=asc", "zoe"),
        ("sort=consent_source&order=desc", "p0"),
    ] {
        let found = order(&app.get(&format!("/contacts?{query}")).await);
        assert!(found.starts_with(first), "{query}: {found}");
        let mut walked = Vec::new();
        let mut path = format!("/contacts?{query}&limit=1");
        loop {
            let page = app.get(&path).await;
            walked.push(order(&page));
            if page["has_more"] == false {
                break;
            }
            path = format!("/contacts?{query}&limit=1&after={}", id(&page["data"][0]));
        }
        assert_eq!(walked.join(" "), found, "{query}");
    }
    app.request("GET", "/contacts?sort=mood", None, 422).await;
}

async fn source(app: &Audience, email: &str) -> Option<String> {
    sqlx::query_scalar("select consent_source from contacts where email = $1")
        .bind(email)
        .fetch_one(&app.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn the_consent_source_follows_the_last_choice() {
    let app = Audience::new().await;
    let (status, _) = app
        .upload(&[("file", "email\nann@example.org\nbob@example.org\n")])
        .await;
    assert_eq!(status, 201);
    app.settle("contact-imports").await;
    assert_eq!(source(&app, "ann@example.org").await.unwrap(), "import");
    let legacy = json!({"csv": "email\neve@example.org", "mapping": {"email": "email"}});
    app.post("/v1/contacts/import", legacy).await;
    assert_eq!(source(&app, "eve@example.org").await.unwrap(), "import");
    let name = json!({"first_name": "Ann"});
    app.request("PATCH", "/contacts/ann@example.org", Some(name), 200)
        .await;
    assert_eq!(source(&app, "ann@example.org").await.unwrap(), "import");
    let choice = json!({"unsubscribed": true});
    app.request("PATCH", "/contacts/ann@example.org", Some(choice), 200)
        .await;
    assert_eq!(source(&app, "ann@example.org").await.unwrap(), "api");
    let bob = id(&app.get("/contacts/bob@example.org").await);
    let link = app
        .post(&format!("/v1/contacts/{bob}/preference-link"), json!({}))
        .await;
    let url = link["url"].as_str().unwrap();
    let path = format!("/v1/preferences/{}", url.rsplit(['/', '=']).next().unwrap());
    let answer = app
        .call(
            &app.public,
            "PATCH",
            &path,
            Some(json!({"unsubscribed": true})),
        )
        .await;
    assert!(answer.status.is_success(), "{path}: {}", answer.status);
    assert_eq!(source(&app, "bob@example.org").await.unwrap(), "recipient");
}

#[tokio::test]
async fn a_filter_chooses_the_contacts_of_a_bulk_action() {
    let app = Audience::new().await;
    let (news, vip) = (app.segment("News").await, app.segment("VIP").await);
    app.people(news, 5).await;
    app.contact("other@example.org", json!({})).await;
    let filter = json!({"segment_id": news});
    let trial =
        json!({"action": "add_to_segment", "segment_id": vip, "filter": filter, "dry_run": true});
    let counted = app.post("/contacts/bulk", trial).await;
    assert_eq!(
        (&counted["dry_run"], &counted["matched"]),
        (&json!(true), &json!(5))
    );
    assert_eq!(
        app.get(&format!("/segments/{vip}/contacts")).await["data"],
        json!([])
    );
    let mut body =
        json!({"action": "add_to_segment", "segment_id": vip, "filter": filter, "limit": 2});
    let mut turns = 0;
    loop {
        let answer = app.post("/contacts/bulk", body.clone()).await;
        turns += 1;
        if answer["has_more"] == false {
            break;
        }
        body["after"] = answer["data"][1]["id"].clone();
    }
    assert_eq!(turns, 3);
    let members = app.get(&format!("/segments/{vip}/contacts")).await;
    assert_eq!(members["data"].as_array().unwrap().len(), 5);
    let again = json!({"action": "add_to_segment", "segment_id": vip, "filter": filter});
    assert_eq!(app.post("/contacts/bulk", again).await["changed"], 0);
    let leave = json!({"action": "unsubscribe", "filter": {"segment_id": vip}});
    assert_eq!(app.post("/contacts/bulk", leave).await["changed"], 5);
    assert_eq!(app.events("contact.updated").await.len(), 10);
    let remove = json!({"action": "delete", "filter": {"unsubscribed": true}});
    assert_eq!(app.post("/contacts/bulk", remove).await["changed"], 5);
    assert_eq!(order(&app.get("/contacts").await), "other");
    let deleted: i64 =
        sqlx::query_scalar("select count(*) from audit_logs where action = 'contact.deleted'")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(deleted, 5);
}

#[tokio::test]
async fn bulk_actions_name_their_contacts_and_keep_to_the_tenant() {
    let app = Audience::new().await;
    let ann = app.contact("ann@example.org", json!({})).await;
    let missing = Uuid::new_v4();
    let body = json!({"action": "unsubscribe", "ids": [ann, missing, ann]});
    let headers = [("idempotency-key", "once"), ("authorization", "")];
    let bearer = format!("Bearer {}", app.key);
    let headers = [headers[0], (headers[1].0, bearer.as_str())];
    let mut answers = Vec::new();
    for _ in 0..2 {
        let answer = app
            .call_with(
                &app.router,
                "POST",
                "/contacts/bulk",
                Some(body.clone()),
                &headers,
            )
            .await;
        answers.push(answer.json);
    }
    assert_eq!(answers[0], answers[1]);
    assert_eq!(answers[0]["data"][0]["changed"], true);
    assert_eq!(answers[0]["data"][1]["error"]["name"], "not_found");
    assert_eq!(answers[0]["data"].as_array().unwrap().len(), 2);
    let smart = json!({"name": "Smart", "filter": {"mode": "all", "rules": [{"field": "email", "op": "contains", "value": "a"}]}});
    let smart = id(&app.post("/segments", smart).await);
    for (bad, status) in [
        (json!({"action": "delete"}), 422),
        (json!({"action": "delete", "ids": []}), 422),
        (json!({"action": "delete", "filter": {}}), 422),
        (json!({"action": "delete", "filter": {"search": " "}}), 422),
        (json!({"action": "delete", "filter": {"mood": "good"}}), 422),
        (
            json!({"action": "delete", "filter": {"sort": "email"}}),
            422,
        ),
        (json!({"action": "delete", "filter": {"email": ["a"]}}), 422),
        (
            json!({"action": "delete", "ids": [ann], "filter": {"email": "a"}}),
            422,
        ),
        (json!({"action": "delete", "ids": [ann], "limit": 3}), 422),
        (
            json!({"action": "delete", "filter": {"email": "a"}, "limit": 1001}),
            422,
        ),
        (
            json!({"action": "delete", "ids": [ann], "segment_id": smart}),
            422,
        ),
        (json!({"action": "resubscribe", "ids": [ann]}), 422),
        (json!({"action": "add_to_segment", "ids": [ann]}), 422),
        (
            json!({"action": "add_to_segment", "ids": [ann], "segment_id": missing}),
            404,
        ),
        (
            json!({"action": "add_to_segment", "ids": [ann], "segment_id": smart}),
            422,
        ),
    ] {
        app.request("POST", "/contacts/bulk", Some(bad), status)
            .await;
    }
    let remove = json!({"action": "delete", "ids": [ann]});
    let viewer = app.viewer().await;
    let refused = app.status_with(&viewer, "POST", "/contacts/bulk", Some(remove.clone()));
    assert_eq!(refused.await, 403);
    let stranger = app.stranger().await;
    app.status_with(&stranger, "POST", "/contacts/bulk", Some(remove))
        .await;
    app.get("/contacts/ann@example.org").await;
}

#[tokio::test]
async fn growth_counts_each_day_and_the_period_before() {
    let app = Audience::new().await;
    app.define("plan", "string").await;
    for email in ["a", "b", "c", "d"] {
        app.contact(&format!("{email}@example.org"), json!({}))
            .await;
    }
    app.contact("never@example.org", json!({"unsubscribed": true}))
        .await;
    for (sql, day) in [
        ("update contacts set created_at = $1::timestamptz where email in ('a@example.org', 'b@example.org')", "2026-03-10T23:30:00Z"),
        ("update contacts set created_at = $1::timestamptz where email = 'c@example.org'", "2026-03-11T00:10:00Z"),
        ("update contacts set created_at = $1::timestamptz where email = 'd@example.org'", "2026-03-05T12:00:00Z"),
        ("with seen as (update contacts set created_at = $1::timestamptz where email = 'never@example.org' returning id)
          update contact_events set created_at = $1::timestamptz where contact_id = (select id from seen)", "2026-03-11T08:00:00Z"),
        ("insert into contact_events(org_id, environment_id, contact_id, type, created_at)
          select org_id, environment_id, id, 'unsubscribed', $1::timestamptz from contacts where email = 'a@example.org'", "2026-03-12T09:00:00Z"),
    ] {
        sqlx::query(sql).bind(day).execute(&app.app.db).await.unwrap();
    }
    let growth = app
        .get("/contacts/growth?from=2026-03-10&to=2026-03-12")
        .await;
    assert_eq!(
        growth["data"],
        json!([
            {"date": "2026-03-10", "subscribed": 2, "unsubscribed": 0},
            {"date": "2026-03-11", "subscribed": 1, "unsubscribed": 0},
            {"date": "2026-03-12", "subscribed": 0, "unsubscribed": 1},
        ])
    );
    assert_eq!(
        growth["totals"],
        json!({"subscribed": 3, "unsubscribed": 1, "net": 2})
    );
    let before = json!({"from": "2026-03-07", "to": "2026-03-09", "subscribed": 0, "unsubscribed": 0, "net": 0});
    assert_eq!(growth["previous"], before);
    let wider = app
        .get("/contacts/growth?from=2026-03-07&to=2026-03-12")
        .await;
    assert_eq!(wider["previous"]["subscribed"], 1);
    assert_eq!(
        app.get("/contacts/growth").await["data"]
            .as_array()
            .unwrap()
            .len(),
        30
    );
    for query in [
        "from=soon",
        "from=2020-01-01&to=2026-01-01",
        "from=2026-03-12&to=2026-03-10",
    ] {
        app.request("GET", &format!("/contacts/growth?{query}"), None, 422)
            .await;
    }
    let stranger = app.stranger().await;
    let path = "/contacts/growth?from=2026-03-10&to=2026-03-12";
    let bearer = format!("Bearer {stranger}");
    let foreign = app
        .call_with(
            &app.router,
            "GET",
            path,
            None,
            &[("authorization", &bearer)],
        )
        .await;
    assert_eq!(foreign.json["totals"]["subscribed"], 0);
}

#[tokio::test]
async fn an_import_can_be_stopped() {
    let app = Audience::new().await;
    let mut file = String::from("email,first_name\n");
    for n in 0..60_000 {
        file.push_str(&format!("person-{n}@example.org,{}\n", "x".repeat(30)));
    }
    let (_, import) = app.upload(&[("file", &file)]).await;
    let import = id(&import);
    assert!(app.run("contact-imports").await > 0);
    let path = format!("/contacts/imports/{import}");
    let stop = format!("{path}/cancel");
    let viewer = app.viewer().await;
    assert_eq!(app.status_with(&viewer, "POST", &stop, None).await, 403);
    let stranger = app.stranger().await;
    assert_eq!(app.status_with(&stranger, "POST", &stop, None).await, 404);
    let running = app.get(&path).await;
    assert_eq!(running["status"], "in_progress");
    let stopped = app.request("POST", &stop, None, 200).await;
    assert_eq!(stopped["status"], "canceled");
    assert_eq!(stopped["counts"], running["counts"]);
    assert!(stopped["completed_at"].is_string());
    assert_eq!(app.run("contact-imports").await, 0);
    assert_eq!(app.request("POST", &stop, None, 200).await, stopped);
    let listed = app.get("/contacts/imports?status=canceled").await;
    assert_eq!(id(&listed["data"][0]), import);
    let saved: i64 = sqlx::query_scalar("select count(*) from contacts")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(json!(saved), stopped["counts"]["created"]);
    let (_, small) = app.upload(&[("file", "email\nann@example.org\n")]).await;
    app.settle("contact-imports").await;
    let late = format!("/contacts/imports/{}/cancel", id(&small));
    app.request("POST", &late, None, 409).await;
}

#[tokio::test]
async fn the_list_says_why_someone_gets_no_mail_and_more_on_request() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.define("plan", "string").await;
    app.contact("ada@example.org", json!({"properties": {"plan": "pro"}}))
        .await;
    app.contact(
        "bob@example.org",
        json!({"unsubscribed": true, "segments": [{"id": news}]}),
    )
    .await;
    app.contact("cyd@example.org", json!({"segments": [{"id": news}]}))
        .await;
    sqlx::query(
        "with blocked as (insert into suppressions(org_id, address, reason, protected, created_at)
            values ($1, 'cyd@example.org', 'hard_bounce', true, '2026-01-02T00:00:00Z'))
         insert into suppressions(org_id, address, reason)
            select id, 'ada@example.org', 'manual' from organizations where id <> $1",
    )
    .bind(app.org_id)
    .execute(&app.app.db)
    .await
    .unwrap();
    let found = app.get("/contacts").await;
    assert!(found.get("total").is_none());
    let ada = row(&found, "ada@example.org");
    assert_eq!(
        (&ada["unsubscribed_at"], &ada["suppression"]),
        (&Value::Null, &Value::Null)
    );
    assert!(ada.get("properties").is_none());
    assert!(row(&found, "bob@example.org")["unsubscribed_at"].is_string());
    let blocked = json!({"reason": "hard_bounce", "created_at": "2026-01-02T00:00:00Z"});
    for path in [
        "/contacts".to_owned(),
        format!("/segments/{news}/contacts"),
        format!("/audiences/{news}/contacts"),
    ] {
        let found = app.get(&path).await;
        assert_eq!(
            row(&found, "cyd@example.org")["suppression"],
            blocked,
            "{path}"
        );
    }
    let one = app.get("/contacts/cyd@example.org").await;
    assert_eq!(one["suppression"], blocked);

    let first = app
        .get("/contacts?include=total,%20properties&limit=1&sort=email&order=asc")
        .await;
    assert_eq!(
        (&first["total"], &first["has_more"]),
        (&json!(3), &json!(true))
    );
    let ada = &first["data"][0];
    let one = app.get("/contacts/ada@example.org").await;
    assert_eq!(ada["properties"], one["properties"]);
    assert_eq!(ada["properties"]["plan"]["value"], "pro");
    let next = format!(
        "/contacts?include=total&limit=1&sort=email&order=asc&after={}",
        id(ada)
    );
    let next = app.get(&next).await;
    assert_eq!(next["total"], 3);
    assert_eq!(next["data"][0]["email"], "bob@example.org");
    assert!(next["data"][0].get("properties").is_none());
    let filtered = format!("/contacts?include=total&segment_id={news}&unsubscribed=true");
    assert_eq!(app.get(&filtered).await["total"], 1);
    assert_eq!(
        app.get("/contacts?include=total&search=nobody").await["total"],
        0
    );

    let refused = app
        .request("GET", "/contacts?include=total,opens", None, 422)
        .await;
    let message = refused["message"].as_str().unwrap();
    assert!(message.contains("opens") && message.contains("total, properties"));
    let bearer = format!("Bearer {}", app.stranger().await);
    let headers = [("authorization", bearer.as_str())];
    let foreign = app
        .call_with(
            &app.router,
            "GET",
            "/contacts?include=total,properties",
            None,
            &headers,
        )
        .await;
    assert_eq!(
        (&foreign.json["total"], &foreign.json["data"]),
        (&json!(0), &json!([]))
    );
    let viewer = app.viewer().await;
    let allowed = app.status_with(&viewer, "GET", "/contacts?include=total", None);
    assert_eq!(allowed.await, 200);
}

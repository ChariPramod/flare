use crate::support::{Audience, id};
use serde_json::{Value, json};
use uuid::Uuid;

async fn message(app: &Audience, broadcast: Uuid, email: &str) -> Uuid {
    sqlx::query_scalar(
        "select m.id from messages m join message_recipients r on r.message_id = m.id
         where m.broadcast_id = $1 and r.address = $2",
    )
    .bind(broadcast)
    .bind(email)
    .fetch_one(&app.app.db)
    .await
    .unwrap()
}

async fn mark(app: &Audience, broadcast: Uuid, email: &str, column: &str) {
    let message = message(app, broadcast, email).await;
    let update = format!("update message_recipients set {column} = now() where message_id = $1");
    sqlx::query(sqlx::AssertSqlSafe(update))
        .bind(message)
        .execute(&app.app.db)
        .await
        .unwrap();
}

async fn delivered(app: &Audience, broadcast: Uuid) {
    sqlx::query(
        "update message_recipients r set sent_at = now(), delivered_at = now(), status = 'sent'
         from messages m where m.id = r.message_id and m.broadcast_id = $1",
    )
    .bind(broadcast)
    .execute(&app.app.db)
    .await
    .unwrap();
}

async fn reached(app: &Audience, broadcast: Uuid) -> Vec<String> {
    sqlx::query_scalar(
        "select r.address from messages m join message_recipients r on r.message_id = m.id
         where m.broadcast_id = $1 order by 1",
    )
    .bind(broadcast)
    .fetch_all(&app.app.db)
    .await
    .unwrap()
}

async fn sent_to(app: &Audience, count: usize, extra: Value) -> (Uuid, Uuid) {
    let news = app.segment("News").await;
    app.people(news, count).await;
    let broadcast = app.broadcast(news, extra).await;
    app.post(&format!("/broadcasts/{broadcast}/send"), json!({}))
        .await;
    app.drain().await;
    delivered(app, broadcast).await;
    (news, broadcast)
}

fn names(listing: &Value) -> Vec<&str> {
    let mut names: Vec<&str> = listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    names
}

#[tokio::test]
async fn a_follow_up_reaches_only_those_who_did_not_open() {
    let app = Audience::new().await;
    let (_, first) = sent_to(&app, 7, json!({"name": "First"})).await;
    mark(&app, first, "p0@example.org", "opened_at").await;
    mark(&app, first, "p1@example.org", "clicked_at").await;
    mark(&app, first, "p2@example.org", "bounced_at").await;
    app.contact("new@example.org", json!({})).await;
    let path = format!("/broadcasts/{first}/follow-up");
    let follow_up = id(&app
        .request("POST", &path, Some(json!({"subject": "Again"})), 201)
        .await);
    let draft = app.get(&format!("/broadcasts/{follow_up}")).await;
    assert_eq!(
        (&draft["status"], &draft["name"], &draft["subject"]),
        (
            &json!("draft"),
            &json!("First (follow-up)"),
            &json!("Again")
        )
    );
    assert_eq!(
        draft["follow_up"],
        json!({"broadcast_id": first, "when": "not_opened"})
    );
    let audience = app.get(&format!("/broadcasts/{follow_up}/preflight")).await["audience"].clone();
    assert_eq!(audience["eligible"], 4);

    app.request(
        "PATCH",
        "/contacts/p3@example.org",
        Some(json!({"unsubscribed": true})),
        200,
    )
    .await;
    sqlx::query(
        "insert into suppressions(org_id, address, reason) values ($1, 'p4@example.org', 'manual')",
    )
    .bind(app.org_id)
    .execute(&app.app.db)
    .await
    .unwrap();
    let copy = id(&app
        .request(
            "POST",
            &format!("/broadcasts/{follow_up}/duplicate"),
            None,
            201,
        )
        .await);
    app.post(&format!("/broadcasts/{follow_up}/send"), json!({}))
        .await;
    mark(&app, first, "p5@example.org", "opened_at").await;
    app.drain().await;
    assert_eq!(reached(&app, follow_up).await, ["p6@example.org"]);

    mark(&app, first, "p6@example.org", "opened_at").await;
    let refused = app
        .request(
            "POST",
            &format!("/broadcasts/{copy}/send"),
            Some(json!({})),
            409,
        )
        .await;
    assert_eq!(refused["checks"][0]["id"], "empty_audience");
}

#[tokio::test]
async fn the_dashboard_reads_what_a_campaign_follows() {
    let app = Audience::new().await;
    let (_, first) = sent_to(&app, 2, json!({"name": "First"})).await;
    let made = app
        .post(
            &format!("/broadcasts/{first}/follow-up"),
            json!({"when": "not_clicked"}),
        )
        .await;
    let (path, first_path) = (
        format!("/v1/broadcasts/{}", id(&made)),
        format!("/v1/broadcasts/{first}"),
    );
    let expected = json!({"broadcast_id": first, "when": "not_clicked"});
    let found = app.get(&path).await;
    assert_eq!(found["follow_up"], expected);
    let root = app.get(&path.replace("/v1", "")).await;
    assert_eq!(root["follow_up"], expected);
    let original = app.get(&first_path).await;
    assert_eq!(original.get("follow_up"), Some(&Value::Null));
    assert!(found.get("follow_up_of").is_none() && found.get("follow_up_when").is_none());
    let listed = app.get("/v1/broadcasts").await;
    assert_eq!(listed[0]["follow_up"], expected);
    assert_eq!(listed[1]["follow_up"], Value::Null);
    let edit = json!({"name": "Again", "sender": "News <news@example.com>",
        "template_id": original["template_id"], "template_version": 1, "follow_up": null});
    app.request("PATCH", &path, Some(edit), 400).await;
    let stranger = app.outsider().await;
    assert_eq!(app.status_with(&stranger, "GET", &path, None).await, 404);
}

#[tokio::test]
async fn a_follow_up_scheduled_through_v1_drops_people_who_opened_meanwhile() {
    let app = Audience::new().await;
    let (_, first) = sent_to(&app, 3, json!({})).await;
    let path = format!("/broadcasts/{first}/follow-up");
    let follow_up = id(&app.post(&path, json!({"when": "not_opened"})).await);
    sqlx::query(
        "update template_versions set html = '<a href=\"{{{FLARE_UNSUBSCRIBE_URL}}}\">Leave</a>'",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    let schedule = format!("/v1/broadcasts/{follow_up}/schedule");
    app.post(&schedule, json!({"scheduled_at": "in 1 hour"}))
        .await;
    mark(&app, first, "p1@example.org", "opened_at").await;
    sqlx::query(
        "update broadcasts set scheduled_at = now(), next_dispatch_at = now() where id = $1",
    )
    .bind(follow_up)
    .execute(&app.app.db)
    .await
    .unwrap();
    app.drain().await;
    assert_eq!(
        reached(&app, follow_up).await,
        ["p0@example.org", "p2@example.org"]
    );
}

#[tokio::test]
async fn a_follow_up_uses_the_winning_version_and_is_made_once() {
    let app = Audience::new().await;
    let (_, first) = sent_to(
        &app,
        4,
        json!({"variants": [{"name": "A", "subject": "Subject A"}, {"name": "B", "subject": "Subject B", "html": "<p>B</p>"}]}),
    )
    .await;
    sqlx::query("update broadcasts set winner = 1")
        .execute(&app.app.db)
        .await
        .unwrap();
    let path = format!("/broadcasts/{first}/follow-up");
    let body = json!({"when": "not_clicked", "name": "Second"});
    let key = [("idempotency-key", "again")];
    let mut made = Vec::new();
    for _ in 0..2 {
        let response = app
            .call_with(
                &app.router,
                "POST",
                &path,
                Some(body.clone()),
                &authorized(&app, &key),
            )
            .await;
        assert_eq!(response.status.as_u16(), 201);
        made.push(id(&response.json));
    }
    assert_eq!(made[0], made[1]);
    let draft = app.get(&format!("/broadcasts/{}", made[0])).await;
    assert_eq!(
        (&draft["name"], &draft["subject"], &draft["html"]),
        (&json!("Second"), &json!("Subject B"), &json!("<p>B</p>"))
    );
    assert_eq!(draft["variants"], json!([]));

    let news = app.segment("Other").await;
    let unsent = app.broadcast(news, json!({})).await;
    for (path, body, status) in [
        (format!("/broadcasts/{unsent}/follow-up"), json!({}), 422),
        (
            format!("/broadcasts/{}/follow-up", Uuid::new_v4()),
            json!({}),
            404,
        ),
        (path.clone(), json!({"when": "asleep"}), 422),
        (path.clone(), json!({"segment_id": news}), 422),
        (path.clone(), json!({"name": " "}), 422),
    ] {
        app.request("POST", &path, Some(body), status).await;
    }
    let viewer = app.viewer().await;
    assert_eq!(
        app.status_with(&viewer, "POST", &path, Some(json!({})))
            .await,
        403
    );
    let stranger = app.stranger().await;
    assert_eq!(
        app.status_with(&stranger, "POST", &path, Some(json!({})))
            .await,
        404
    );
}

fn authorized<'a>(app: &'a Audience, headers: &[(&'a str, &'a str)]) -> Vec<(&'a str, &'a str)> {
    let mut all = headers.to_vec();
    all.push((
        "authorization",
        Box::leak(format!("Bearer {}", app.key).into_boxed_str()),
    ));
    all
}

#[tokio::test]
async fn links_carry_the_utm_parameters_but_never_the_unsubscribe_link() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let utm = json!({"source": "flare", "campaign": "spring sale"});
    let html = "<a href=\"https://acme.com/sale?id=1&amp;utm_source=own\">Sale</a> <a href=\"{{{RESEND_UNSUBSCRIBE_URL}}}\">Leave</a>";
    let broadcast = app
        .broadcast(news, json!({"utm": utm, "html": html, "text": "https://acme.com/sale\n{{{RESEND_UNSUBSCRIBE_URL}}}"}))
        .await;
    let path = format!("/broadcasts/{broadcast}");
    assert_eq!(app.get(&path).await["utm"], utm);
    app.post(&format!("{path}/send"), json!({})).await;
    app.drain().await;
    let request: Value = sqlx::query_scalar("select request from messages")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    let url = request["headers"]["List-Unsubscribe"]
        .as_str()
        .unwrap()
        .trim_matches(['<', '>']);
    assert_eq!(
        request["html"],
        format!(
            "<a href=\"https://acme.com/sale?id=1&amp;utm_source=own&amp;utm_campaign=spring+sale\">Sale</a> <a href=\"{url}\">Leave</a>"
        )
    );
    assert_eq!(
        request["text"],
        format!("https://acme.com/sale?utm_source=flare&utm_campaign=spring+sale\n{url}")
    );
    let draft = app.broadcast(news, json!({"utm": utm})).await;
    let path = format!("/broadcasts/{draft}");
    app.request("PATCH", &path, Some(json!({"utm": {}})), 422)
        .await;
    app.request("PATCH", &path, Some(json!({"utm": {"other": "x"}})), 422)
        .await;
    app.request("PATCH", &path, Some(json!({"name": "Kept"})), 200)
        .await;
    assert_eq!(app.get(&path).await["utm"], utm);
    app.request("PATCH", &path, Some(json!({"utm": null})), 200)
        .await;
    assert_eq!(app.get(&path).await["utm"], Value::Null);
}

#[tokio::test]
async fn the_list_can_be_filtered_and_shows_authors_and_audiences() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 3).await;
    app.contact(
        "left@example.org",
        json!({"segments": [{"id": news}], "unsubscribed": true}),
    )
    .await;
    let rule = app
        .post(
            "/segments",
            json!({"name": "First names", "filter": {"mode": "all", "rules": [{"field": "first_name", "op": "eq", "value": "P1"}]}}),
        )
        .await;
    let later = json!({"send": true, "scheduled_at": "in 2 hours"});
    for (name, segment) in [("Static", news), ("Dynamic", id(&rule))] {
        let mut body = later.clone();
        body["name"] = name.into();
        app.broadcast(segment, body).await;
    }
    app.broadcast(news, json!({"name": "50% off", "subject": "Deals"}))
        .await;
    for (query, expected) in [
        ("status=scheduled", vec!["Dynamic", "Static"]),
        ("status=draft", vec!["50% off"]),
        ("status=sent", vec![]),
        ("q=50%25", vec!["50% off"]),
        ("q=deal", vec!["50% off"]),
        (
            "created_after=2020-01-01T00:00:00Z&q=static",
            vec!["Static"],
        ),
        ("created_before=2020-01-01T00:00:00Z", vec![]),
        (&format!("created_by={}", Uuid::new_v4()), vec![]),
    ] {
        assert_eq!(
            names(&app.get(&format!("/broadcasts?{query}")).await),
            expected,
            "{query}"
        );
    }
    let listing = app.get("/broadcasts?status=scheduled").await;
    let row = |name: &str| {
        let rows = listing["data"].as_array().unwrap();
        rows.iter().find(|row| row["name"] == name).unwrap().clone()
    };
    assert_eq!(
        row("Static")["audience"],
        json!({"segment": {"id": news, "name": "News"}, "topic": null, "size": 3})
    );
    assert_eq!(row("Dynamic")["audience"]["size"], 1);
    let author = &row("Static")["created_by"];
    assert_eq!(author["type"], "api_key");
    assert!(author["name"].is_string());
    let own = format!("/broadcasts?created_by={}", author["id"].as_str().unwrap());
    assert_eq!(app.get(&own).await["data"].as_array().unwrap().len(), 3);
    for query in [
        "status=paused",
        "created_after=yesterday",
        "created_by=me",
        "created_after=2026-02-01T00:00:00Z&created_before=2026-01-01T00:00:00Z",
    ] {
        app.request("GET", &format!("/broadcasts?{query}"), None, 422)
            .await;
    }
}

#[tokio::test]
async fn a_campaign_that_is_held_back_says_why() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    let path = format!("/broadcasts/{broadcast}");
    for (error, reason, message) in [
        (
            "daily_quota_exceeded: You have reached it.",
            "limit",
            "You have reached it.",
        ),
        (
            "sending_not_approved: Sending is paused for this organization.",
            "pause",
            "Sending is paused for this organization.",
        ),
        (
            "marketing_not_approved: Marketing sending requires operator approval.",
            "approval",
            "Marketing sending requires operator approval.",
        ),
        (
            "An unexpected error: paused it.",
            "problem",
            "An unexpected error: paused it.",
        ),
    ] {
        sqlx::query("update broadcasts set status = 'sending', error = $1")
            .bind(error)
            .execute(&app.app.db)
            .await
            .unwrap();
        let found = app.get(&path).await;
        assert_eq!(found["status"], "waiting");
        assert_eq!(
            (&found["waiting"]["reason"], &found["waiting"]["message"]),
            (&json!(reason), &json!(message))
        );
        assert!(found["waiting"]["retry_at"].is_string());
        let listed = app.get("/broadcasts?status=waiting").await;
        assert_eq!(listed["data"][0]["waiting"], found["waiting"]);
        assert_eq!(
            app.get("/broadcasts?status=queued").await["data"],
            json!([])
        );
    }
}

#[tokio::test]
async fn many_broadcasts_change_in_one_request() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 1).await;
    let draft = app.broadcast(news, json!({"name": "Draft"})).await;
    let planned = app
        .broadcast(
            news,
            json!({"name": "Planned", "send": true, "scheduled_at": "in 1 hour"}),
        )
        .await;
    let gone = Uuid::new_v4();
    let run = async |action: &str, ids: Vec<Uuid>| {
        app.request(
            "POST",
            "/broadcasts/bulk",
            Some(json!({"action": action, "ids": ids})),
            200,
        )
        .await["data"]
            .clone()
    };
    let copies = run("duplicate", vec![draft, gone]).await;
    let copy: Uuid = copies[0]["new_id"].as_str().unwrap().parse().unwrap();
    assert_eq!(copies[1]["error"]["name"], "not_found");
    let canceled = run("cancel", vec![planned, draft]).await;
    assert_eq!(
        canceled[0],
        json!({"object": "broadcast", "id": planned, "canceled": true})
    );
    assert_eq!(canceled[1]["error"]["name"], "validation_error");
    let sending = app
        .broadcast(news, json!({"name": "Running", "send": true}))
        .await;
    let deleted = run("delete", vec![sending, copy, planned]).await;
    assert_eq!(deleted[0]["error"]["name"], "validation_error");
    assert_eq!(deleted[1]["deleted"], true);
    assert_eq!(names(&app.get("/broadcasts").await), ["Draft", "Running"]);
    let audited: i64 =
        sqlx::query_scalar("select count(*) from audit_logs where action = 'broadcast.deleted'")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(audited, 2);
    let many: Vec<Uuid> = (0..101).map(|_| Uuid::new_v4()).collect();
    for body in [
        json!({"action": "send", "ids": [draft]}),
        json!({"action": "delete", "ids": []}),
        json!({"action": "delete", "ids": many}),
        json!({"action": "delete", "ids": [draft, draft]}),
        json!({"action": "delete"}),
    ] {
        app.request("POST", "/broadcasts/bulk", Some(body), 422)
            .await;
    }
    let body = json!({"action": "delete", "ids": [draft]});
    let viewer = app.viewer().await;
    assert_eq!(
        app.status_with(&viewer, "POST", "/broadcasts/bulk", Some(body.clone()))
            .await,
        403
    );
    let stranger = app.stranger().await;
    app.status_with(&stranger, "POST", "/broadcasts/bulk", Some(body))
        .await;
    app.get(&format!("/broadcasts/{draft}")).await;
}

#[tokio::test]
async fn a_blocked_campaign_is_only_sent_on_purpose() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let broadcast = app.broadcast(news, json!({})).await;
    let send = format!("/broadcasts/{broadcast}/send");
    let refused = app.request("POST", &send, Some(json!({})), 409).await;
    assert_eq!(refused["name"], "campaign_not_ready");
    assert_eq!(refused["checks"].as_array().unwrap().len(), 1);
    assert_eq!(refused["checks"][0]["id"], "empty_audience");
    let found = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(found["status"], "draft");
    let body = json!({"segment_id": news, "from": "a@example.com", "subject": "x", "html": "{{ a|times('b') }}", "send": true});
    let refused = app.request("POST", "/broadcasts", Some(body), 409).await;
    let found: Vec<&str> = refused["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|check| check["id"].as_str().unwrap())
        .collect();
    assert_eq!(found, ["empty_audience", "rendering_failed"]);
    assert_eq!(
        app.get("/broadcasts").await["data"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    app.post(&send, json!({"allow_blocked": true})).await;
    app.drain().await;
    assert!(reached(&app, broadcast).await.is_empty());
}

#[tokio::test]
async fn recipients_show_what_each_person_did() {
    let app = Audience::new().await;
    let (_, broadcast) = sent_to(&app, 3, json!({})).await;
    let first = message(&app, broadcast, "p0@example.org").await;
    app.happened(first, "delivered", "p0@example.org", json!({}))
        .await;
    app.happened(first, "opened", "p0@example.org", json!({"open": {}}))
        .await;
    mark(&app, broadcast, "p0@example.org", "opened_at").await;
    sqlx::query("update message_recipients set open_count = 2 where message_id = $1")
        .bind(first)
        .execute(&app.app.db)
        .await
        .unwrap();
    let second = message(&app, broadcast, "p1@example.org").await;
    app.happened(second, "delivered", "p1@example.org", json!({}))
        .await;
    app.happened(
        second,
        "opened",
        "p1@example.org",
        json!({"open": {}, "automated": true}),
    )
    .await;
    let path = format!("/broadcasts/{broadcast}/recipients");
    let row = app.get(&format!("{path}?email=p0")).await["data"][0].clone();
    assert_eq!(
        (
            &row["first_name"],
            &row["opens"],
            &row["clicks"],
            &row["last_event"]
        ),
        (&json!("P0"), &json!(2), &json!(0), &json!("opened"))
    );
    assert!(row["last_event_at"].is_string());
    let row = app.get(&format!("{path}?email=p1")).await["data"][0].clone();
    assert_eq!(row["last_event"], "delivered");
    let quiet = app.get(&format!("{path}?type=not_opened")).await;
    assert_eq!(
        crate::support::emails(&quiet),
        ["p1@example.org", "p2@example.org"]
    );
    mark(&app, broadcast, "p1@example.org", "clicked_at").await;
    let quiet = app.get(&format!("{path}?type=not_clicked")).await;
    assert_eq!(
        crate::support::emails(&quiet),
        ["p0@example.org", "p2@example.org"]
    );
    let csv = app
        .call(
            &app.router,
            "GET",
            &format!("{path}?format=csv&type=opened"),
            None,
        )
        .await;
    let csv = String::from_utf8(csv.bytes.to_vec()).unwrap();
    let mut lines = csv.lines();
    assert!(
        lines
            .next()
            .unwrap()
            .ends_with("opens,clicks,first_name,last_name,last_event,last_event_at")
    );
    assert!(lines.next().unwrap().contains(",2,0,\"P0\",\"\",opened,"));
    assert_eq!(lines.next(), None);
}

#[tokio::test]
async fn results_over_time_by_device_and_against_the_average() {
    let app = Audience::new().await;
    let (news, first) = sent_to(&app, 4, json!({})).await;
    mark(&app, first, "p3@example.org", "opened_at").await;
    let second = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    delivered(&app, second).await;
    let phone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    for (email, kind, data) in [
        (
            "p0@example.org",
            "opened",
            json!({"open": {"userAgent": phone}}),
        ),
        (
            "p0@example.org",
            "opened",
            json!({"open": {"userAgent": "Thunderbird Windows"}}),
        ),
        (
            "p0@example.org",
            "clicked",
            json!({"click": {"userAgent": phone, "link": "https://a.test"}}),
        ),
        (
            "p1@example.org",
            "opened",
            json!({"open": {"userAgent": "Mozilla/5.0"}, "automated": true}),
        ),
        (
            "p2@example.org",
            "opened",
            json!({"open": {"userAgent": "Mozilla/5.0"}, "automated": true}),
        ),
        ("p2@example.org", "opened", json!({"open": {}})),
    ] {
        let message = message(&app, second, email).await;
        app.happened(message, kind, email, data).await;
    }
    for email in ["p0@example.org", "p2@example.org"] {
        mark(&app, second, email, "opened_at").await;
    }
    mark(&app, second, "p0@example.org", "clicked_at").await;
    sqlx::query("update message_recipients set delivered_at = now() - interval '3 hours', sent_at = now() - interval '3 hours' where message_id = $1")
        .bind(message(&app, second, "p1@example.org").await)
        .execute(&app.app.db)
        .await
        .unwrap();

    let path = format!("/broadcasts/{second}");
    let hours = app.get(&format!("{path}/timeseries")).await;
    assert_eq!(hours["interval"], "hour");
    let rows = hours["data"].as_array().unwrap();
    assert!((4..=5).contains(&rows.len()), "{hours}");
    let sum = |field: &str| -> i64 { rows.iter().map(|row| row[field].as_i64().unwrap()).sum() };
    assert_eq!(rows[0]["delivered"], 1);
    for (field, expected) in [
        ("delivered", 4),
        ("opens", 3),
        ("unique_opens", 2),
        ("machine_opens", 2),
        ("clicks", 1),
        ("unique_clicks", 1),
        ("machine_clicks", 0),
        ("unsubscribed", 0),
    ] {
        assert_eq!(sum(field), expected, "{field}");
    }
    let days = app.get(&format!("{path}/timeseries?interval=day")).await;
    assert!(days["data"].as_array().unwrap().len() <= 2);
    app.request(
        "GET",
        &format!("{path}/timeseries?interval=week"),
        None,
        422,
    )
    .await;

    let devices = app.get(&format!("{path}/devices")).await;
    assert_eq!(
        (
            &devices["opened"],
            &devices["machine_opened"],
            &devices["clicked"]
        ),
        (&json!(2), &json!(1), &json!(1))
    );
    assert_eq!(
        devices["devices"],
        json!([{"device": "mobile", "opened": 1, "clicked": 1}, {"device": "unknown", "opened": 1, "clicked": 0}])
    );
    assert_eq!(devices["clients"][0]["client"], "Apple Mail");

    let comparison = app.get(&format!("{path}/comparison")).await;
    assert_eq!(comparison["compared_with"], 1);
    assert_eq!(
        comparison["open_rate"],
        json!({"value": 0.5, "average": 0.25, "difference": 0.25})
    );
    let statistics = app.get(&format!("{path}/statistics")).await;
    let time = |field: &str| statistics[field].as_str().unwrap().to_owned();
    assert!(time("first_delivered_at") < time("last_delivered_at"));

    let empty = app.broadcast(news, json!({})).await;
    let hours = app.get(&format!("/broadcasts/{empty}/timeseries")).await;
    assert_eq!(hours["data"], json!([]));
    let stranger = app.stranger().await;
    for report in ["timeseries", "devices", "comparison"] {
        let path = format!("{path}/{report}");
        assert_eq!(app.status_with(&stranger, "GET", &path, None).await, 404);
    }
}

#[tokio::test]
async fn templates_can_be_compared_described_and_rendered() {
    let app = Audience::new().await;
    let template = app
        .post(
            "/templates",
            json!({"name": "Order", "alias": "order", "subject": "Hi {{ name }}", "html": "<p>{{ name }}</p>\n<p>{{ total|currency }}</p>",
                "variables": [{"key": "total", "type": "number", "fallback_value": 5}]}),
        )
        .await;
    app.post("/templates/order/publish", json!({})).await;
    let changed = json!({"html": "<p>{{ name }}</p>\n<b>{{ total|currency }}</b>"});
    app.request("PATCH", "/templates/order", Some(changed), 200)
        .await;
    app.post("/templates/order/publish", json!({})).await;
    let diff = app.get("/templates/order/versions/1/diff/2").await;
    assert_eq!(diff["subject"]["changed"], false);
    assert_eq!(
        (&diff["html"]["additions"], &diff["html"]["deletions"]),
        (&json!(1), &json!(1))
    );
    app.request("GET", "/templates/order/versions/1/diff/9", None, 404)
        .await;

    let described = app.get("/templates/order/variables").await;
    assert_eq!(
        described["data"][0],
        json!({"key": "name", "type": "string", "fallback_value": null, "required": true, "provided": false, "used_in": ["html", "subject"]})
    );
    assert_eq!(described["example"], json!({"name": "name", "total": 5}));

    let render = "/templates/order/render";
    let rendered = app.post(render, json!({"version": 1})).await;
    assert_eq!(rendered["html"], "<p></p>\n<p>$5.00</p>");
    assert_eq!(
        rendered["missing_variables"],
        json!([{"name": "name", "part": "html", "line": 1}, {"name": "name", "part": "subject", "line": 1}])
    );
    let example = json!({"variables": described["example"]});
    let rendered = app.post(render, example).await;
    assert_eq!(rendered["missing_variables"], json!([]));
    for (body, status) in [
        (json!({"version": 9}), 404),
        (json!({"variables": []}), 422),
    ] {
        app.request("POST", render, Some(body), status).await;
    }
    let stranger = app.stranger().await;
    let path = format!("/templates/{}", id(&template));
    for (method, end) in [
        ("GET", "variables"),
        ("GET", "versions/1/diff/2"),
        ("POST", "render"),
    ] {
        let body = (method == "POST").then(|| json!({}));
        let status = app
            .status_with(&stranger, method, &format!("{path}/{end}"), body)
            .await;
        assert_eq!(status, 404, "{end}");
    }
}

#[tokio::test]
async fn the_list_brings_the_numbers_of_each_report() {
    let app = Audience::new().await;
    let (news, first) = sent_to(&app, 4, json!({"name": "First"})).await;
    mark(&app, first, "p0@example.org", "opened_at").await;
    mark(&app, first, "p0@example.org", "clicked_at").await;
    mark(&app, first, "p1@example.org", "opened_at").await;
    mark(&app, first, "p2@example.org", "bounced_at").await;
    mark(&app, first, "p3@example.org", "complained_at").await;
    sqlx::query(
        "update broadcast_recipients set unsubscribed_at = now()
         where contact_id = (select id from contacts where email = 'p1@example.org')",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    let planned = json!({"name": "Planned", "send": true, "scheduled_at": "in 2 hours",
        "variants": [{"name": "A", "subject": "One", "html": "<p>secret</p>"}, {"name": "B", "subject": "Two"}]});
    let planned = app.broadcast(news, planned).await;
    let draft = app.broadcast(news, json!({"name": "Draft"})).await;
    let plain = app.get("/broadcasts").await;
    let rows = plain["data"].as_array().unwrap();
    assert!(rows.iter().all(|row| row.get("results").is_none()));
    let listed = app.get("/broadcasts?include=results").await;
    let row = |id: Uuid| {
        let rows = listed["data"].as_array().unwrap();
        rows.iter().find(|row| row["id"] == json!(id)).unwrap()
    };
    let results = &row(first)["results"];
    for (name, count) in [
        ("recipients", 4),
        ("sent", 4),
        ("opened", 2),
        ("clicked", 1),
        ("bounced", 1),
        ("complained", 1),
        ("unsubscribed", 1),
        ("failed", 0),
    ] {
        assert_eq!(results[name], count, "{name}");
    }
    for (id, name) in [(first, "First"), (planned, "Planned")] {
        let report = app.get(&format!("/broadcasts/{id}/statistics")).await;
        for (key, value) in row(id)["results"].as_object().unwrap() {
            assert_eq!(&report[key], value, "{name}: {key}");
        }
    }
    assert_eq!(row(draft)["results"], Value::Null);
    let shown = row(planned);
    assert_eq!(
        (&shown["started_at"], &shown["template_version"]),
        (&Value::Null, &json!(1))
    );
    assert!(shown["updated_at"].is_string() && shown["template_id"].is_string());
    assert_eq!(
        shown["variants"],
        json!([{"name": "A", "subject": "One", "weight": 1}, {"name": "B", "subject": "Two", "weight": 1}])
    );
    assert!(row(first)["started_at"].is_string());
    assert_eq!(row(first)["variants"], json!([]));
    app.request("GET", "/broadcasts?include=opens", None, 422)
        .await;
    let viewer = app.viewer().await;
    let path = "/broadcasts?include=results";
    assert_eq!(app.status_with(&viewer, "GET", path, None).await, 200);
    let bearer = format!("Bearer {}", app.stranger().await);
    let headers = [("authorization", bearer.as_str())];
    let foreign = app
        .call_with(&app.router, "GET", path, None, &headers)
        .await;
    assert_eq!(foreign.json["data"], json!([]));
}

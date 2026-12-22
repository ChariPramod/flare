use crate::support::{Audience, emails, id, job};
use axum::Router;
use chrono::{DateTime, Utc};
use flare_core::{config::StorageConfig, store::Store};
use serde_json::{Value, json};
use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::{net::TcpListener, sync::Barrier};
use uuid::Uuid;

async fn sent(app: &Audience, broadcast: Uuid) -> Vec<(String, Value)> {
    sqlx::query_as(
        "select r.address, m.request from messages m join message_recipients r on r.message_id = m.id
         where m.broadcast_id = $1 order by r.address",
    )
    .bind(broadcast)
    .fetch_all(&app.app.db)
    .await
    .unwrap()
}

async fn outcomes(app: &Audience, broadcast: Uuid) -> Vec<(String, String, Option<String>)> {
    sqlx::query_as(
        "select c.email, r.status, r.error from broadcast_recipients r join contacts c on c.id = r.contact_id
         where r.broadcast_id = $1 order by c.email",
    )
    .bind(broadcast)
    .fetch_all(&app.app.db)
    .await
    .unwrap()
}

async fn due(app: &Audience) {
    sqlx::query("update broadcasts set next_dispatch_at = now()")
        .execute(&app.app.db)
        .await
        .unwrap();
}

async fn started(app: &Audience) {
    sqlx::query("update messages set delivery_started_at = now()")
        .execute(&app.app.db)
        .await
        .unwrap();
}

async fn decision(app: &Audience) -> (Option<DateTime<Utc>>, Option<i16>) {
    sqlx::query_as("select decide_at, winner from broadcasts")
        .fetch_one(&app.app.db)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_broadcast_reaches_everyone_who_still_wants_it() {
    let app = Audience::new().await;
    app.post(
        "/contact-properties",
        json!({"key": "plan", "type": "string", "fallback_value": "free"}),
    )
    .await;
    let news = app.segment("News").await;
    let topic = id(&app
        .post(
            "/topics",
            json!({"name": "Offers", "default_subscription": "opt_in"}),
        )
        .await);
    let member = json!([{"id": news}]);
    app.contact(
        "ada@example.org",
        json!({"first_name": "Ada <3", "properties": {"plan": "pro"}, "segments": member}),
    )
    .await;
    app.contact("bob@example.org", json!({"segments": member}))
        .await;
    app.contact("gone@example.org", json!({"segments": member}))
        .await;
    app.contact(
        "left@example.org",
        json!({"segments": member, "unsubscribed": true}),
    )
    .await;
    app.contact(
        "picky@example.org",
        json!({"segments": member, "topics": [{"id": topic, "subscription": "opt_out"}]}),
    )
    .await;
    app.contact("stopped@example.org", json!({"segments": member}))
        .await;
    app.contact("outside@example.org", json!({})).await;
    sqlx::query("insert into suppressions(org_id, address, reason) values ($1, 'stopped@example.org', 'manual')").bind(app.org_id).execute(&app.app.db).await.unwrap();

    let broadcast = app
        .broadcast(news, json!({
            "topic_id": topic, "reply_to": "help@example.com", "preview_text": "For {{ contact.plan }} & more",
            "html": "<html><body class=\"x\"><p>{{{FIRST_NAME|there}}}, {{{contact.plan}}} {{ plan }}</p><a href=\"{{{FLARE_UNSUBSCRIBE_URL}}}\">Stop</a></body></html>",
        }))
        .await;
    let draft = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(draft["status"], "draft");
    assert_eq!(draft["name"], "Hello {{{FIRST_NAME|there}}}");
    assert_eq!(
        (&draft["segment_id"], &draft["audience_id"]),
        (&json!(news), &json!(news))
    );
    let preflight = app.get(&format!("/broadcasts/{broadcast}/preflight")).await;
    assert_eq!(preflight["ready"], true);
    assert_eq!(
        preflight["audience"],
        json!({"total": 6, "eligible": 3, "unsubscribed": 1, "opted_out": 1, "suppressed": 1})
    );
    assert!(
        preflight["findings"]
            .as_array()
            .unwrap()
            .iter()
            .all(|finding| finding["id"] != "missing_unsubscribe_link")
    );

    let scheduled = app
        .post(&format!("/broadcasts/{broadcast}/send"), json!({}))
        .await;
    assert_eq!(scheduled, json!({"object": "broadcast", "id": broadcast}));
    assert_eq!(app.get("/broadcasts").await["data"][0]["status"], "queued");
    app.request("DELETE", "/contacts/gone@example.org", None, 200)
        .await;
    app.drain().await;

    let messages = sent(&app, broadcast).await;
    let addresses: Vec<&str> = messages
        .iter()
        .map(|(address, _)| address.as_str())
        .collect();
    assert_eq!(addresses, ["ada@example.org", "bob@example.org"]);
    let request = &messages[0].1;
    assert_eq!(request["subject"], "Hello Ada <3");
    let html = request["html"].as_str().unwrap();
    assert!(html.contains("<p>Ada &lt;3, pro pro</p>"), "{html}");
    assert!(html.contains("<body class=\"x\"><div style=\"display:none;max-height:0;overflow:hidden;mso-hide:all\">For pro &amp; more</div>"));
    assert!(
        messages[1].1["html"]
            .as_str()
            .unwrap()
            .contains("<p>there, free free</p>")
    );
    assert_eq!(messages[1].1["subject"], "Hello there");
    let header = request["headers"]["List-Unsubscribe"].as_str().unwrap();
    assert!(html.contains(header.trim_matches(['<', '>'])));
    assert_eq!(
        request["headers"]["List-Unsubscribe-Post"],
        "List-Unsubscribe=One-Click"
    );
    assert_eq!(
        request["tags"],
        json!([{"name": "broadcast", "value": broadcast}])
    );
    assert_eq!(request["reply_to"], json!(["help@example.com"]));

    let left = "The%20contact%20unsubscribed.";
    let path = format!("/broadcasts/{broadcast}/recipients?reason={left}");
    assert_eq!(emails(&app.get(&path).await), ["left@example.org"]);
    let reasons: Vec<_> = outcomes(&app, broadcast)
        .await
        .into_iter()
        .filter(|(_, status, _)| status == "skipped")
        .map(|(email, _, reason)| (email, reason.unwrap()))
        .collect();
    assert_eq!(
        reasons,
        [
            (
                "left@example.org".to_owned(),
                "The contact unsubscribed.".to_owned()
            ),
            (
                "picky@example.org".to_owned(),
                "The contact opted out of the topic.".to_owned()
            ),
            (
                "stopped@example.org".to_owned(),
                "The address is suppressed.".to_owned()
            ),
        ]
    );
    let done = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(done["status"], "sent");
    assert!(done["sent_at"].is_string());
    let columns: (String, Uuid, Uuid) = sqlx::query_as("select traffic_class, audience_topic_id, contact_id from messages where broadcast_id = $1 limit 1").bind(broadcast).fetch_one(&app.app.db).await.unwrap();
    assert_eq!((columns.0.as_str(), columns.1), ("marketing", topic));
    for kind in [
        "broadcast.created",
        "broadcast.scheduled",
        "broadcast.started",
        "broadcast.sent",
    ] {
        assert_eq!(app.events(kind).await.len(), 1, "{kind}");
    }
    app.request(
        "POST",
        &format!("/broadcasts/{broadcast}/send"),
        Some(json!({})),
        422,
    )
    .await;
    app.request(
        "PATCH",
        &format!("/broadcasts/{broadcast}"),
        Some(json!({"name": "Late"})),
        422,
    )
    .await;
    app.request("DELETE", &format!("/broadcasts/{broadcast}"), None, 422)
        .await;
}

#[tokio::test]
async fn two_workers_and_a_crash_send_each_email_once() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 120).await;
    let broadcast = app
        .broadcast(news, json!({"rate_per_second": 40, "send": true}))
        .await;
    let crashing = job(&app, "broadcasts");
    let crash = tokio::time::timeout(Duration::from_millis(20), crashing.run_once(&app.app));
    assert!(crash.await.is_err());
    let finished = AtomicBool::new(false);
    let worker = async |crashing: bool| {
        let job = job(&app, "broadcasts");
        let mut patience = Duration::from_millis(5);
        while !finished.load(Ordering::Relaxed) {
            let limit = if crashing {
                patience
            } else {
                Duration::from_secs(30)
            };
            if let Ok(result) = tokio::time::timeout(limit, job.run_once(&app.app)).await {
                result.unwrap();
            }
            patience = (patience * 5 / 4).min(Duration::from_secs(30));
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    let expired_leases = async {
        while app.events("broadcast.sent").await.is_empty() {
            sqlx::query("update broadcasts set next_dispatch_at = now() where status in ('scheduled', 'sending')").execute(&app.app.db).await.unwrap();
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
        finished.store(true, Ordering::Relaxed);
    };
    tokio::join!(worker(true), worker(false), worker(false), expired_leases);
    let messages = sent(&app, broadcast).await;
    assert_eq!(messages.len(), 120);
    let mut addresses: Vec<_> = messages.into_iter().map(|(address, _)| address).collect();
    addresses.dedup();
    assert_eq!(addresses.len(), 120);
    assert!(
        outcomes(&app, broadcast)
            .await
            .iter()
            .all(|(_, status, _)| status == "queued")
    );
    assert_eq!(app.events("broadcast.started").await.len(), 1);
}

#[tokio::test]
async fn the_rate_limits_each_second() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 7).await;
    let broadcast = app
        .broadcast(news, json!({"rate_per_second": 3, "send": true}))
        .await;
    app.run("broadcasts").await;
    assert_eq!(sent(&app, broadcast).await.len(), 3);
    for _ in 0..200 {
        if sent(&app, broadcast).await.len() == 7 {
            break;
        }
        app.run("broadcasts").await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let waits: Vec<f64> = sqlx::query_scalar(
        "select extract(epoch from m.created_at - b.scheduled_at)::float8 from messages m
         join broadcasts b on b.id = m.broadcast_id where b.id = $1 order by m.created_at",
    )
    .bind(broadcast)
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(waits.len(), 7);
    assert!(waits[3] >= 1.0 && waits[6] >= 2.0, "{waits:?}");
}

#[tokio::test]
async fn schedules_can_be_canceled_before_and_during_sending() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 5).await;
    let later = app
        .broadcast(news, json!({"send": true, "scheduled_at": "in 1 hour"}))
        .await;
    let found = app.get(&format!("/broadcasts/{later}")).await;
    assert_eq!(found["status"], "scheduled");
    assert_eq!(app.run("broadcasts").await, 0);
    app.request("DELETE", &format!("/segments/{news}"), None, 409)
        .await;
    app.post(&format!("/broadcasts/{later}/cancel"), json!({}))
        .await;
    let found = app.get(&format!("/broadcasts/{later}")).await;
    assert_eq!(
        (found["status"].as_str(), &found["scheduled_at"]),
        (Some("draft"), &Value::Null)
    );
    app.request("DELETE", &format!("/broadcasts/{later}"), None, 200)
        .await;
    app.request("GET", &format!("/broadcasts/{later}"), None, 404)
        .await;
    app.request("POST", "/broadcasts", Some(json!({"segment_id": news, "from": "a@example.com", "subject": "x", "html": "x", "send": true, "scheduled_at": "yesterday"})), 422).await;

    let running = app
        .broadcast(news, json!({"rate_per_second": 2, "send": true}))
        .await;
    app.run("broadcasts").await;
    app.post(&format!("/broadcasts/{running}/cancel"), json!({}))
        .await;
    app.drain().await;
    assert_eq!(
        app.get(&format!("/broadcasts/{running}")).await["status"],
        "canceled"
    );
    let statuses: Vec<String> = sqlx::query_scalar("select m.status || '/' || r.status from messages m join message_recipients r on r.message_id = m.id").fetch_all(&app.app.db).await.unwrap();
    assert_eq!(statuses, ["canceled/canceled", "canceled/canceled"]);
    let canceled = outcomes(&app, running)
        .await
        .iter()
        .filter(|(_, status, _)| status == "canceled")
        .count();
    assert_eq!(canceled, 3);
    let copy = id(&app
        .request(
            "POST",
            &format!("/broadcasts/{running}/duplicate"),
            None,
            201,
        )
        .await);
    let copy = app.get(&format!("/broadcasts/{copy}")).await;
    assert_eq!(copy["name"], "Hello {{{FIRST_NAME|there}}} (copy)");
    assert_eq!(
        (copy["status"].as_str(), copy["rate_per_second"].as_i64()),
        (Some("draft"), Some(2))
    );
}

#[tokio::test]
async fn the_winning_variant_goes_to_the_rest() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 20).await;
    let broadcast = app
        .broadcast(news, json!({
            "variants": [{"name": "A", "subject": "Subject A"}, {"name": "B", "subject": "Subject B", "html": "<p>Short {{{UNSUBSCRIBE_URL}}}</p>"}],
            "test_percent": 40, "winner_metric": "click", "decide_after": "2 hours", "send": true,
        }))
        .await;
    for _ in 0..3 {
        app.run("broadcasts").await;
        due(&app).await;
    }
    assert_eq!(decision(&app).await, (None, None));
    started(&app).await;
    app.run("broadcasts").await;
    assert!(decision(&app).await.0.is_some());
    let subjects = |messages: Vec<(String, Value)>| {
        let count = |name: &str| {
            messages
                .iter()
                .filter(|(_, request)| request["subject"] == name)
                .count()
        };
        (count("Subject A"), count("Subject B"))
    };
    assert_eq!(subjects(sent(&app, broadcast).await), (4, 4));
    assert_eq!(app.run("broadcasts").await, 0);
    sqlx::query("update message_recipients r set clicked_at = now(), opened_at = now() from messages m where m.id = r.message_id and m.subject = 'Subject B'").execute(&app.app.db).await.unwrap();
    sqlx::query("update broadcasts set decide_at = now(), next_dispatch_at = now()")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.drain().await;
    assert_eq!(subjects(sent(&app, broadcast).await), (4, 16));
    let found = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(
        (found["status"].as_str(), found["winner"].as_str()),
        (Some("sent"), Some("B"))
    );
    let statistics = app
        .get(&format!("/broadcasts/{broadcast}/statistics"))
        .await;
    assert_eq!(statistics["recipients"], 20);
    let shares = |row: &Value| (row["recipients"].as_i64(), row["clicked"].as_i64());
    assert_eq!(shares(&statistics["variants"][0]), (Some(4), Some(0)));
    assert_eq!(shares(&statistics["variants"][1]), (Some(4), Some(4)));
    assert_eq!(statistics["variants"][1]["winner"], true);
    assert_eq!(shares(&statistics["rest"]), (Some(12), Some(0)));
}

#[tokio::test]
async fn without_a_result_the_first_variant_is_sent_after_a_longer_wait() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 10).await;
    let broadcast = app
        .broadcast(news, json!({
            "variants": [{"name": "A", "subject": "Subject A"}, {"name": "B", "subject": "Subject B"}],
            "test_percent": 40, "winner_metric": "open", "decide_after": "1 hour", "send": true,
        }))
        .await;
    app.run("broadcasts").await;
    started(&app).await;
    due(&app).await;
    app.run("broadcasts").await;
    sqlx::query("update messages set created_at = now() - interval '3 hours'")
        .execute(&app.app.db)
        .await
        .unwrap();
    let path = format!("/broadcasts/{broadcast}");
    for (passed, sent_then) in [("90 minutes", 4), ("121 minutes", 10)] {
        sqlx::query("update broadcasts set decide_at = now() + interval '1 hour' - $1::interval, next_dispatch_at = now()")
            .bind(passed)
            .execute(&app.app.db)
            .await
            .unwrap();
        for _ in 0..3 {
            app.run("broadcasts").await;
        }
        assert_eq!(sent(&app, broadcast).await.len(), sent_then, "{passed}");
    }
    app.drain().await;
    let found = app.get(&path).await;
    assert_eq!(
        (found["status"].as_str(), &found["winner"]),
        (Some("sent"), &Value::Null)
    );
    let events = app.events("broadcast.winner_chosen").await;
    assert_eq!(
        events,
        [json!({"id": broadcast, "name": found["name"], "winner": null, "sent": "A"})]
    );
    let statistics = app.get(&format!("{path}/statistics")).await;
    assert_eq!(statistics["variants"][0]["recipients"], 2);
    assert_eq!(statistics["rest"]["recipients"], 6);
}

#[tokio::test]
async fn a_large_new_audience_starts_quickly() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.crowd(news, 20_000).await;
    let broadcast = app.broadcast(news, json!({
        "variants": [{"name": "A", "subject": "a", "weight": 3}, {"name": "B", "subject": "b"}],
        "test_percent": 10, "winner_metric": "open", "decide_after": "1 hour", "rate_per_second": 1, "send": true,
    }))
    .await;
    let quickly = Duration::from_secs(15);
    let path = format!("/broadcasts/{broadcast}/preflight");
    let preflight = tokio::time::timeout(quickly, app.get(&path)).await.unwrap();
    assert_eq!(preflight["audience"]["eligible"], 20_000);
    assert_eq!(preflight["estimated_seconds"], 20_000 + 3600);
    let run = tokio::time::timeout(quickly, app.run("broadcasts"));
    assert_eq!(run.await.unwrap(), 1);
    let groups: Vec<(Option<i16>, i64)> = sqlx::query_as(
        "select variant, count(*) from broadcast_recipients group by 1 order by 1 nulls last",
    )
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(groups, [(Some(0), 1500), (Some(1), 500), (None, 18_000)]);
}

#[tokio::test]
async fn a_broadcast_can_be_canceled_while_its_audience_is_collected() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 3).await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    let mut blocker = app.app.db.begin().await.unwrap();
    sqlx::query("select 1 from contacts for update")
        .execute(&mut *blocker)
        .await
        .unwrap();
    let collect = app.run("broadcasts");
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let path = format!("/broadcasts/{broadcast}/cancel");
        let canceled = app.post(&path, json!({}));
        let canceled = tokio::time::timeout(Duration::from_secs(5), canceled).await;
        blocker.rollback().await.unwrap();
        canceled.unwrap();
    };
    tokio::join!(collect, cancel);
    assert_eq!(outcomes(&app, broadcast).await, []);
    let found = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(found["status"], "canceled");
    assert!(app.events("broadcast.started").await.is_empty());
}

#[tokio::test]
async fn emails_are_prepared_in_small_groups() {
    let mut app = Audience::new().await;
    let folder = std::env::temp_dir().join(format!("flare-audience-{}", Uuid::new_v4()));
    app.test.app.store = Store::new(&StorageConfig::Files(folder.clone())).unwrap();
    let news = app.segment("News").await;
    app.crowd(news, 60).await;
    app.live().await;
    sqlx::query("update sending_policies set marketing_enabled = false")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.broadcast(
        news,
        json!({"rate_per_second": 60, "send": true, "allow_blocked": true}),
    )
    .await;
    app.run("broadcasts").await;
    let prepared: i64 = sqlx::query_scalar("select count(*) from object_uploads")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    std::fs::remove_dir_all(folder).unwrap();
    assert_eq!(prepared, 25);
}

#[tokio::test]
async fn a_group_is_stored_all_at_once() {
    let mut app = Audience::new().await;
    let group = Arc::new(Barrier::new(25));
    let storage = Router::new().fallback(move || {
        let group = Arc::clone(&group);
        async move {
            group.wait().await;
            [("etag", "\"stored\"")]
        }
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, storage).await.unwrap() });
    app.test.app.store = Store::new(&StorageConfig::S3 {
        endpoint: Some(endpoint),
        region: "us-east-1".into(),
        bucket: "mail".into(),
        access_key: "key".into(),
        secret_key: "secret".into(),
    })
    .unwrap();
    let news = app.segment("News").await;
    app.crowd(news, 25).await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    let run = tokio::time::timeout(Duration::from_secs(10), app.run("broadcasts"));
    assert_eq!(run.await.unwrap(), 1);
    assert_eq!(sent(&app, broadcast).await.len(), 25);
}

#[tokio::test]
async fn a_slow_broadcast_ends_its_turn_early() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.crowd(news, 60).await;
    let turns = "{% for a in turns %}{% for b in turns %}{% if 0 in list %}{% endif %}{% endfor %}{% endfor %}";
    let broadcast = app
        .broadcast(
            news,
            json!({"html": turns, "text": turns, "rate_per_second": 60, "send": true}),
        )
        .await;
    sqlx::query("update template_versions set variables = $1")
        .bind(json!({"turns": vec![1; 45], "list": vec![1; 3500]}))
        .execute(&app.app.db)
        .await
        .unwrap();
    app.run("broadcasts").await;
    let first = sent(&app, broadcast).await.len();
    assert!((1..60).contains(&first), "{first}");
    let due: bool = sqlx::query_scalar("select next_dispatch_at <= now() from broadcasts")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert!(due);
}

#[tokio::test]
async fn a_draft_with_a_deleted_segment_or_topic_is_not_sent() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let other = app.segment("Other").await;
    app.people(news, 1).await;
    let topic = id(&app
        .post(
            "/topics",
            json!({"name": "Offers", "default_subscription": "opt_in"}),
        )
        .await);
    let without_segment = app.broadcast(other, json!({})).await;
    let without_topic = app.broadcast(news, json!({"topic_id": topic})).await;
    app.request("DELETE", &format!("/segments/{other}"), None, 200)
        .await;
    app.request("DELETE", &format!("/topics/{topic}"), None, 200)
        .await;
    for (broadcast, expected) in [
        (without_segment, "segment of this broadcast was deleted"),
        (without_topic, "topic of this broadcast was deleted"),
    ] {
        let path = format!("/broadcasts/{broadcast}");
        let error = app
            .request("POST", &format!("{path}/send"), Some(json!({})), 422)
            .await;
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "{error}"
        );
        let preflight = app.get(&format!("{path}/preflight")).await;
        assert_eq!(preflight["ready"], false);
        assert_eq!(preflight["findings"][0]["title"], error["message"]);
        assert_eq!(app.get(&path).await["status"], "draft");
    }
    app.request(
        "PATCH",
        &format!("/broadcasts/{without_topic}"),
        Some(json!({"topic_id": null})),
        200,
    )
    .await;
    app.post(&format!("/broadcasts/{without_topic}/send"), json!({}))
        .await;
}

#[tokio::test]
async fn broadcasts_made_by_the_dashboard_are_sent_too() {
    let app = Audience::new().await;
    app.contact("ada@example.org", json!({"first_name": "Ada"}))
        .await;
    app.contact("bob@example.org", json!({})).await;
    let template: Uuid = sqlx::query_scalar("insert into email_templates(org_id, environment_id, name, identifier) values ($1, $2, 'Campaign', 'campaign-x') returning id")
        .bind(app.org_id).bind(app.development).fetch_one(&app.app.db).await.unwrap();
    sqlx::query("insert into template_versions(org_id, environment_id, template_id, version, subject, html, text_body, variables) values ($1, $2, $3, 1, 'Hi {{ first_name }}', '<a href=\"{{ FLARE_UNSUBSCRIBE_URL }}\">{{ first_name }}</a>', 'Bye', '{\"first_name\":\"friend\"}')")
        .bind(app.org_id).bind(app.development).bind(template).execute(&app.app.db).await.unwrap();
    let broadcast: Uuid = sqlx::query_scalar("insert into broadcasts(org_id, environment_id, name, sender, template_id, template_version, status, scheduled_at, next_dispatch_at) values ($1, $2, 'TS', 'a@example.com', $3, 1, 'scheduled', now(), now()) returning id")
        .bind(app.org_id).bind(app.development).bind(template).fetch_one(&app.app.db).await.unwrap();
    sqlx::query("insert into broadcast_recipients(org_id, environment_id, broadcast_id, contact_id) select org_id, environment_id, $1, id from contacts").bind(broadcast).execute(&app.app.db).await.unwrap();
    app.drain().await;
    let messages = sent(&app, broadcast).await;
    assert_eq!(messages.len(), 2);
    assert_eq!(
        (&messages[0].1["subject"], &messages[1].1["subject"]),
        (&json!("Hi Ada"), &json!("Hi friend"))
    );
    let found = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(
        (found["status"].as_str(), &found["segment_id"]),
        (Some("sent"), &Value::Null)
    );
}

#[tokio::test]
async fn policy_problems_pause_and_content_problems_fail() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 2).await;
    app.live().await;
    sqlx::query("update sending_policies set marketing_enabled = false")
        .execute(&app.app.db)
        .await
        .unwrap();
    let error = app.request("POST", "/broadcasts", Some(json!({"segment_id": news, "from": "a@unknown.example", "subject": "x", "html": "x", "send": true})), 403).await;
    assert!(error["message"].as_str().unwrap().contains("not verified"));
    let broadcast = app.broadcast(news, json!({})).await;
    let send = format!("/broadcasts/{broadcast}/send");
    let refused = app.request("POST", &send, Some(json!({})), 409).await;
    assert_eq!(refused["checks"][0]["id"], "marketing_not_approved");
    app.post(&send, json!({"allow_blocked": true})).await;
    let preflight = app.get(&format!("/broadcasts/{broadcast}/preflight")).await;
    assert_eq!(
        (
            preflight["ready"].as_bool(),
            preflight["findings"][0]["id"].as_str()
        ),
        (Some(false), Some("marketing_not_approved"))
    );
    app.run("broadcasts").await;
    let found = app.get(&format!("/broadcasts/{broadcast}")).await;
    assert_eq!(found["status"], "waiting");
    assert_eq!(found["waiting"]["reason"], "approval");
    assert!(
        found["error"]
            .as_str()
            .unwrap()
            .starts_with("marketing_not_approved"),
        "{found}"
    );
    assert!(
        outcomes(&app, broadcast)
            .await
            .iter()
            .all(|(_, status, _)| status == "pending")
    );
    let wait: f64 = sqlx::query_scalar(
        "select extract(epoch from next_dispatch_at - now())::float8 from broadcasts",
    )
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    assert!((200.0..=300.0).contains(&wait), "{wait}");

    sqlx::query("update environment_settings set delivery_mode = 'capture'")
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("update broadcasts set next_dispatch_at = now(), error = null")
        .execute(&app.app.db)
        .await
        .unwrap();
    app.drain().await;
    assert_eq!(sent(&app, broadcast).await.len(), 2);

    app.post(
        "/contact-properties",
        json!({"key": "born", "type": "string"}),
    )
    .await;
    app.request(
        "PATCH",
        "/contacts/p0@example.org",
        Some(json!({"properties": {"born": "long ago"}})),
        200,
    )
    .await;
    let dated = app
        .broadcast(news, json!({"html": "{{ born|date }}", "send": true}))
        .await;
    app.drain().await;
    let outcomes = outcomes(&app, dated).await;
    assert_eq!(
        (outcomes[0].1.as_str(), outcomes[1].1.as_str()),
        ("failed", "queued")
    );
    assert!(outcomes[0].2.as_ref().unwrap().contains("is not a date"));
}

#[tokio::test]
async fn drafts_are_checked_edited_tested_and_idempotent() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let base = json!({"segment_id": news, "from": "a@example.com", "subject": "Hi", "html": "x"});
    for (change, expected) in [
        (json!({"from": null}), "Missing `from`"),
        (json!({"subject": null}), "Missing `subject`"),
        (json!({"segment_id": null}), "Missing `segment_id`"),
        (json!({"html": "{{ a"}), "`html` cannot be used: line 1"),
        (json!({"scheduled_at": "in 1 hour"}), "send: true"),
        (json!({"rate_per_second": 501}), "between 1 and 500"),
        (
            json!({"variants": [{"name": "A", "subject": "a"}]}),
            "between 2 and 5",
        ),
        (
            json!({"variants": [{"name": "A", "subject": "a"}, {"name": "B", "subject": "b"}], "test_percent": 10}),
            "together",
        ),
    ] {
        let mut body = base.clone();
        body.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        let error = app.request("POST", "/broadcasts", Some(body), 422).await;
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "{error}"
        );
    }
    let headers = [("idempotency-key", "launch-1")];
    let first = app
        .call_with(
            &app.router,
            "POST",
            "/broadcasts",
            Some(base.clone()),
            &headers,
        )
        .await
        .expect(201);
    let second = app
        .call_with(
            &app.router,
            "POST",
            "/broadcasts",
            Some(base.clone()),
            &headers,
        )
        .await
        .expect(201);
    assert_eq!(first, second);
    let mut other = base.clone();
    other["subject"] = "Other".into();
    app.call_with(&app.router, "POST", "/broadcasts", Some(other), &headers)
        .await
        .expect(409);

    let path = format!("/broadcasts/{}", first["id"].as_str().unwrap());
    app.request(
        "PATCH",
        &path,
        Some(json!({"html": "<p>{{ first_name }}!</p>", "text": "Plain", "name": "New"})),
        200,
    )
    .await;
    app.request(
        "PATCH",
        &path,
        Some(json!({"reply_to": ["r@example.com"]})),
        200,
    )
    .await;
    let found = app.get(&path).await;
    assert_eq!(
        (
            &found["html"],
            &found["text"],
            &found["subject"],
            &found["name"]
        ),
        (
            &json!("<p>{{ first_name }}!</p>"),
            &json!("Plain"),
            &json!("Hi"),
            &json!("New")
        )
    );
    assert_eq!(app.get("/templates").await["data"], json!([]));

    app.contact("ada@example.org", json!({"first_name": "Ada"}))
        .await;
    let test = app
        .post(
            &format!("{path}/test"),
            json!({"to": ["ada@example.org", "new@example.org"]}),
        )
        .await;
    assert_eq!(test["data"].as_array().unwrap().len(), 2);
    let request: Value = sqlx::query_scalar("select request from messages m join message_recipients r on r.message_id = m.id where r.address = 'ada@example.org'").fetch_one(&app.app.db).await.unwrap();
    assert_eq!(
        (&request["subject"], &request["html"]),
        (&json!("[Test] Hi"), &json!("<p>Ada!</p>"))
    );
    assert_eq!(app.get(&path).await["status"], "draft");
    let preflight = app.get(&format!("{path}/preflight")).await;
    assert_eq!(preflight["ready"], false);
    assert!(
        preflight["findings"]
            .as_array()
            .unwrap()
            .iter()
            .any(|finding| finding["id"] == "missing_unsubscribe_link")
    );

    let bearer = format!("Bearer {}", app.stranger().await);
    let headers = [("authorization", bearer.as_str())];
    for (method, suffix) in [
        ("GET", ""),
        ("PATCH", ""),
        ("DELETE", ""),
        ("POST", "/send"),
        ("POST", "/cancel"),
        ("POST", "/duplicate"),
        ("GET", "/preflight"),
        ("GET", "/recipients?type=sent"),
        ("GET", "/clicked-links"),
        ("GET", "/statistics"),
    ] {
        let response = app
            .call_with(
                &app.router,
                method,
                &format!("{path}{suffix}"),
                Some(json!({})),
                &headers,
            )
            .await;
        assert_eq!(response.status.as_u16(), 404, "{method} {suffix}");
    }
    app.call_with(
        &app.router,
        "POST",
        &format!("{path}/test"),
        Some(json!({"to": "a@example.org"})),
        &headers,
    )
    .await
    .expect(404);
    app.call_with(&app.router, "POST", "/broadcasts", Some(base), &headers)
        .await
        .expect(404);
}

#[tokio::test]
async fn recipients_and_links_are_reported() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 4).await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    sqlx::query("update message_recipients set sent_at = now(), delivered_at = case when address <> 'p3@example.org' then now() end, bounced_at = case when address = 'p3@example.org' then now() end, clicked_at = case when address in ('p0@example.org', 'p1@example.org') then now() end, click_count = 2")
        .execute(&app.app.db).await.unwrap();
    sqlx::query(
        "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
         select m.org_id, m.environment_id, m.id, 'test', m.id || e.key, e.type, r.address, e.data from messages m join message_recipients r on r.message_id = m.id
         join (values ('p0@example.org', 'clicked', '1', '{\"click\":{\"link\":\"https://a.example\"}}'::jsonb), ('p0@example.org', 'clicked', '2', '{\"click\":{\"link\":\"https://a.example\"}}'),
            ('p1@example.org', 'clicked', '1', '{\"click\":{\"link\":\"https://b.example\"}}'), ('p1@example.org', 'clicked', '2', '{\"click\":{\"link\":\"https://c.example\"},\"automated\":true}'),
            ('p3@example.org', 'bounced', '1', '{\"classification\":\"hard_bounce\"}')) as e(address, type, key, data) on e.address = r.address",
    )
    .execute(&app.app.db).await.unwrap();
    let path = format!("/broadcasts/{broadcast}");
    let first = app
        .get(&format!("{path}/recipients?type=sent&limit=3"))
        .await;
    assert_eq!(first["has_more"], true);
    let last = first["data"][2]["id"].as_str().unwrap();
    let rest = app
        .get(&format!("{path}/recipients?type=sent&limit=3&after={last}"))
        .await;
    assert_eq!(
        (
            rest["has_more"].as_bool(),
            rest["data"].as_array().unwrap().len()
        ),
        (Some(false), 1)
    );
    let back = app
        .get(&format!(
            "{path}/recipients?type=sent&limit=3&before={}",
            rest["data"][0]["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(back["data"], first["data"]);
    let clicked = app
        .get(&format!("{path}/recipients?type=clicked&email=p0"))
        .await;
    assert_eq!(
        clicked["data"][0]["clicked_links"],
        json!([{"url": "https://a.example", "clicks": 2}])
    );
    let by_link = |link: &str| format!("{path}/recipients?link={link}");
    let found = app.get(&by_link("https://a.example")).await;
    assert!(emails(&found).contains(&"p0@example.org"));
    assert_eq!(
        app.get(&by_link("https://a.exampl")).await["data"],
        json!([])
    );
    let bounced = app
        .get(&format!(
            "{path}/recipients?type=bounced&bounce_type=permanent"
        ))
        .await;
    assert_eq!(emails(&bounced), ["p3@example.org"]);
    assert_eq!(bounced["data"][0]["bounce_type"], "permanent");
    assert_eq!(
        app.get(&format!(
            "{path}/recipients?type=bounced&bounce_type=transient"
        ))
        .await["data"],
        json!([])
    );
    app.request(
        "GET",
        &format!("{path}/recipients?type=sent&bounce_type=permanent"),
        None,
        422,
    )
    .await;
    let links = app.get(&format!("{path}/clicked-links?limit=1")).await;
    assert_eq!(
        (
            links["data"][0]["url"].as_str(),
            links["data"][0]["clicks"].as_i64(),
            links["data"][0]["unique_clicks"].as_i64(),
            links["has_more"].as_bool()
        ),
        (Some("https://a.example"), Some(2), Some(1), Some(true))
    );
    let next = app
        .get(&format!(
            "{path}/clicked-links?after={}",
            links["data"][0]["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(
        (
            next["data"].as_array().unwrap().len(),
            next["data"][0]["url"].as_str()
        ),
        (1, Some("https://b.example"))
    );
    let statistics = app.get(&format!("{path}/statistics")).await;
    assert_eq!(
        (
            statistics["delivered"].as_i64(),
            statistics["bounce_rate"].as_f64()
        ),
        (Some(3), Some(0.25))
    );
    let activity = &statistics["activity"];
    assert_eq!(
        (
            activity["unit"].as_str(),
            activity["data"][0]["delivered"].as_i64(),
            activity["data"][0]["clicked"].as_i64()
        ),
        (Some("minute"), Some(3), Some(2))
    );
    let everyone = app.get(&format!("{path}/recipients")).await;
    let mut outcomes: Vec<(&str, &str)> = everyone["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["email"].as_str().unwrap(),
                row["outcome"].as_str().unwrap(),
            )
        })
        .collect();
    outcomes.sort_unstable();
    assert_eq!(
        outcomes,
        [
            ("p0@example.org", "clicked"),
            ("p1@example.org", "clicked"),
            ("p2@example.org", "delivered"),
            ("p3@example.org", "bounced")
        ]
    );
    assert_eq!(
        app.get(&format!("{path}/recipients?type=unsent")).await["data"],
        json!([])
    );
    let file = app
        .call(
            &app.router,
            "GET",
            &format!("{path}/recipients?format=csv"),
            None,
        )
        .await;
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    assert_eq!(lines.len(), 5);
    assert!(lines[0].starts_with("email,outcome,reason,version,"));
    assert!(lines[1].starts_with("\"p0@example.org\",clicked,"));
}

#[tokio::test]
async fn delivered_means_handed_over_without_a_bounce_everywhere() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.people(news, 4).await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    sqlx::query(
        "update message_recipients set sent_at = case when address <> 'p3@example.org' then now() end,
            bounced_at = case when address = 'p2@example.org' then now() end",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    let path = format!("/broadcasts/{broadcast}");
    let statistics = app.get(&format!("{path}/statistics")).await;
    assert_eq!(
        (
            statistics["sent"].as_i64(),
            statistics["delivered"].as_i64()
        ),
        (Some(3), Some(2))
    );
    assert_eq!(statistics["activity"]["data"][0]["delivered"], 2);
    assert_eq!(statistics["rest"], Value::Null);
    let delivered = app.get(&format!("{path}/recipients?type=delivered")).await;
    let mut found = emails(&delivered);
    found.sort();
    assert_eq!(found, ["p0@example.org", "p1@example.org"]);
    assert_eq!(delivered["data"][0]["outcome"], "delivered");
    let file = app
        .call(
            &app.router,
            "GET",
            &format!("{path}/recipients?format=csv&type=delivered&email=p1"),
            None,
        )
        .await;
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    assert_eq!(text.lines().count(), 2);
    assert!(text.contains("\"p1@example.org\",delivered,"));
}

#[tokio::test]
async fn a_very_long_export_asks_for_a_filter() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.crowd(news, 50_001).await;
    let broadcast = app.broadcast(news, json!({})).await;
    sqlx::query(
        "insert into broadcast_recipients(org_id, environment_id, broadcast_id, contact_id)
         select org_id, environment_id, $1, id from contacts",
    )
    .bind(broadcast)
    .execute(&app.app.db)
    .await
    .unwrap();
    let path = format!("/broadcasts/{broadcast}/recipients?format=csv");
    let error = app.request("GET", &path, None, 422).await;
    assert!(error["message"].as_str().unwrap().contains("50,000"));
    let file = app
        .call(&app.router, "GET", &format!("{path}&email=p5000"), None)
        .await;
    let text = String::from_utf8(file.bytes.to_vec()).unwrap();
    assert_eq!(text.lines().count(), 1 + 3);
}

#[tokio::test]
async fn a_visual_design_is_copied_and_dropped_when_the_html_changes() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let broadcast = app.broadcast(news, json!({})).await;
    sqlx::query("update broadcasts set design = '{\"blocks\": []}'")
        .execute(&app.app.db)
        .await
        .unwrap();
    let copy = app
        .post(&format!("/broadcasts/{broadcast}/duplicate"), json!({}))
        .await;
    let copy = copy["id"].as_str().unwrap();
    let designs = async || -> Vec<bool> {
        sqlx::query_scalar("select design is not null from broadcasts order by id = $1::uuid")
            .bind(copy)
            .fetch_all(&app.app.db)
            .await
            .unwrap()
    };
    assert_eq!(designs().await, [true, true]);
    let pinned: bool = sqlx::query_scalar(
        "select v.design is not null from broadcasts b join template_versions v
            on v.template_id = b.template_id and v.version = b.template_version where b.id = $1::uuid",
    )
    .bind(copy)
    .fetch_one(&app.app.db)
    .await
    .unwrap();
    assert!(pinned);
    let path = format!("/broadcasts/{copy}");
    app.request("PATCH", &path, Some(json!({"name": "Renamed"})), 200)
        .await;
    assert_eq!(designs().await, [true, true]);
    app.request("PATCH", &path, Some(json!({"html": "<p>New</p>"})), 200)
        .await;
    assert_eq!(designs().await, [true, false]);
}

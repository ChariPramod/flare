use crate::support::{Audience, id};
use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use uuid::Uuid;

async fn automated(app: &Audience, contact: Uuid) -> Uuid {
    sqlx::query_scalar(
        "with automation as (insert into automations(org_id, environment_id, identifier, name, definition)
            values ($1, $2, 'welcome', 'Welcome', '{}') returning id),
         event as (insert into automation_events(org_id, environment_id, contact_id, name, external_id, data)
            values ($1, $2, $3, 'signed.up', 'one', '{\"email\": \"ada@example.org\"}') returning id)
         insert into automation_runs(org_id, environment_id, automation_id, contact_id, event_id, definition, revision, status)
         select $1, $2, automation.id, $3, event.id, '{}', 1, 'completed' from automation, event returning id",
    )
    .bind(app.org_id)
    .bind(app.development)
    .bind(contact)
    .fetch_one(&app.app.db)
    .await
    .unwrap()
}

fn kinds(listing: &Value) -> Vec<&str> {
    let mut kinds: Vec<&str> = listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["type"].as_str().unwrap())
        .collect();
    kinds.sort_unstable();
    kinds
}

fn entry<'a>(listing: &'a Value, kind: &str) -> &'a Value {
    listing["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["type"] == kind)
        .unwrap()
}

#[tokio::test]
async fn one_timeline_tells_everything_about_a_contact() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let topic = json!({"name": "Tips", "default_subscription": "opt_in"});
    let tips = id(&app.post("/topics", topic).await);
    let ada = app
        .contact("ada@example.org", json!({"segments": [{"id": news}]}))
        .await;
    app.contact("bob@example.org", json!({"segments": [{"id": news}]}))
        .await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    app.deliver().await;
    let message: Uuid = sqlx::query_scalar("select id from messages where contact_id = $1")
        .bind(ada)
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    let click = json!({"click": {"link": "https://a.example", "ipAddress": "192.0.2.1"}});
    app.happened(message, "clicked", "ada@example.org", click)
        .await;
    let choice = json!({"topics": [{"id": tips, "subscription": "opt_out"}]});
    app.request(
        "PATCH",
        &format!("/contacts/{ada}/topics"),
        Some(choice["topics"].clone()),
        200,
    )
    .await;
    for unsubscribed in [true, true, false] {
        let change = json!({"unsubscribed": unsubscribed});
        app.request("PATCH", &format!("/contacts/{ada}"), Some(change), 200)
            .await;
    }
    app.request(
        "DELETE",
        &format!("/contacts/{ada}/segments/{news}"),
        None,
        200,
    )
    .await;
    let run = automated(&app, ada).await;

    let path = format!("/contacts/{ada}/activity");
    let all = app.get(&format!("{path}?limit=100")).await;
    let found = kinds(&all);
    for kind in [
        "automation.started",
        "contact.subscribed",
        "contact.unsubscribed",
        "email.clicked",
        "email.delivered",
        "segment.added",
        "segment.removed",
        "topic.opted_out",
    ] {
        assert_eq!(
            found.iter().filter(|found| **found == kind).count(),
            1,
            "{kind} in {found:?}"
        );
    }
    assert_eq!(
        entry(&all, "email.clicked")["email"],
        json!({"id": message, "subject": "Hello there", "broadcast_id": broadcast, "link": "https://a.example"})
    );
    assert_eq!(
        entry(&all, "segment.added")["segment"],
        json!({"id": news, "name": "News"})
    );
    assert_eq!(entry(&all, "topic.opted_out")["topic"]["name"], "Tips");
    assert_eq!(
        entry(&all, "automation.started")["automation"]["run_id"],
        json!(run)
    );
    assert!(!all.to_string().contains("192.0.2.1"));

    let data = all["data"].as_array().unwrap();
    let times: Vec<DateTime<Utc>> = data
        .iter()
        .map(|entry| entry["created_at"].as_str().unwrap().parse().unwrap())
        .collect();
    assert!(times.windows(2).all(|pair| pair[0] >= pair[1]), "{times:?}");
    let by_email = "/contacts/Ada@example.org/activity";
    let mut paged = Vec::new();
    let mut next = String::new();
    loop {
        let page = app.get(&format!("{by_email}?limit=2{next}")).await;
        let rows = page["data"].as_array().unwrap();
        paged.extend(rows.iter().cloned());
        if page["has_more"] == false {
            break;
        }
        next = format!("&after={}", rows[1]["id"].as_str().unwrap());
    }
    assert_eq!(&paged, data);

    let stranger = app.stranger().await;
    assert_eq!(app.status_with(&stranger, "GET", &path, None).await, 404);
    let viewer = app.viewer().await;
    assert_eq!(app.status_with(&viewer, "GET", &path, None).await, 200);
    let bad = format!("{path}?limit=0");
    app.request("GET", &bad, None, 422).await;
}

#[tokio::test]
async fn contacts_from_before_the_timeline_get_their_history() {
    const HISTORY: &str =
        include_str!("../../../../packages/db/migrations/0048_contact_events_history.sql");
    let app = Audience::new().await;
    let news = app.segment("News").await;
    app.contact(
        "ada@example.org",
        json!({"unsubscribed": true, "segments": [{"id": news}]}),
    )
    .await;
    sqlx::raw_sql(
        "delete from contact_events;
         update contact_list_members set created_at = '2025-03-01T00:00:00Z';
         update contacts set unsubscribed_at = '2025-04-01T00:00:00Z'",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    for _ in 0..2 {
        sqlx::raw_sql(HISTORY).execute(&app.app.db).await.unwrap();
    }
    let all = app.get("/contacts/ada@example.org/activity").await;
    let found: Vec<(&str, &str)> = all["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry["type"].as_str().unwrap(),
                &entry["created_at"].as_str().unwrap()[..10],
            )
        })
        .collect();
    assert_eq!(
        found,
        [
            ("contact.unsubscribed", "2025-04-01"),
            ("segment.added", "2025-03-01")
        ]
    );
}

#[tokio::test]
async fn what_came_from_a_campaign_names_it() {
    let app = Audience::new().await;
    let news = app.segment("News").await;
    let extra = json!({"segments": [{"id": news}]});
    let ada = app.contact("ada@example.org", extra).await;
    let campaign = app
        .broadcast(news, json!({"name": "Spring", "send": true}))
        .await;
    app.drain().await;
    app.deliver().await;
    let letter = json!({"from": "a@example.com", "to": "ada@example.org", "subject": "Receipt", "html": "<p>x</p>"});
    flare_delivery::submit(
        &app.app,
        &app.principal(),
        vec![letter],
        flare_delivery::Submission::default(),
    )
    .await
    .unwrap();
    app.deliver().await;
    let path = format!("/contacts/{ada}/activity");
    let all = app.get(&format!("{path}?limit=100")).await;
    let entries = all["data"].as_array().unwrap();
    let about = |subject: &str| {
        let found = entries
            .iter()
            .filter(|entry| entry["email"]["subject"] == subject);
        found.collect::<Vec<_>>()
    };
    let expected = json!({"id": campaign, "name": "Spring"});
    let (mails, others) = (about("Hello there"), about("Receipt"));
    assert!(!mails.is_empty() && !others.is_empty(), "{all}");
    assert!(mails.iter().all(|entry| entry["broadcast"] == expected));
    assert!(others.iter().all(|entry| entry.get("broadcast").is_none()));
    assert!(entry(&all, "segment.added").get("broadcast").is_none());

    let stranger = app.stranger().await;
    assert_eq!(app.status_with(&stranger, "GET", &path, None).await, 404);
}

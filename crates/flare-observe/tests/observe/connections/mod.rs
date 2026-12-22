mod limits;

use crate::support::Bench;
use serde_json::{Value, json};
use uuid::Uuid;

const WORLD: &str = include_str!("world.sql");
const OBJECTS: [(&str, u32); 21] = [
    ("email", 22),
    ("contact", 2),
    ("domain", 0),
    ("api-key", 1),
    ("webhook", 30),
    ("template", 10),
    ("broadcast", 11),
    ("automation", 13),
    ("workflow", 53),
    ("subscriber", 54),
    ("topic", 55),
    ("layout", 50),
    ("integration", 51),
    ("image", 9),
    ("inbox", 36),
    ("inbound", 35),
    ("suppression", 25),
    ("segment", 5),
    ("list", 4),
    ("audience-topic", 7),
    ("log", 20),
];

fn id(number: u32) -> String {
    format!("00000000-0000-4000-8000-{number:012}")
}

async fn world() -> Bench {
    let bench = Bench::new(&[]).await;
    bench.sql(WORLD).await;
    bench
}

fn reference(bench: &Bench, number: u32) -> String {
    match number {
        0 => bench.test.domain_id.to_string(),
        number => id(number),
    }
}

fn told(item: &Value) -> String {
    let text = |name: &str| item[name].as_str().unwrap_or("-").to_owned();
    match item["count"].as_i64() {
        None => format!("{} {} {}", text("kind"), text("name"), text("status")),
        Some(count) => {
            let filter: Vec<String> = item["filter"]
                .as_object()
                .unwrap()
                .iter()
                .map(|(name, value)| format!("{name}={}", value.as_str().unwrap()))
                .collect();
            format!("{} x{count} {}", text("kind"), filter.join("&"))
                .trim_end()
                .to_owned()
        }
    }
}

async fn read(bench: &Bench, kind: &str, reference: &str) -> (Value, Vec<String>) {
    let body = bench
        .get(&format!("/v1/connections/{kind}/{reference}"))
        .await;
    let told = body["data"].as_array().unwrap().iter().map(told).collect();
    (body, told)
}

async fn connected(kind: &str, number: u32, expected: &[&str]) -> Value {
    let bench = world().await;
    let (body, told) = read(&bench, kind, &reference(&bench, number)).await;
    let domain = bench.test.domain_id.to_string();
    let expected: Vec<String> = expected
        .iter()
        .map(|line| line.replace("{domain}", &domain))
        .collect();
    assert_eq!(told, expected, "{kind}");
    body
}

#[tokio::test]
async fn an_email_names_where_it_came_from_and_who_got_it() {
    let bench = world().await;
    let (body, told_first) = read(&bench, "email", &id(22)).await;
    assert_eq!(
        body["object"],
        json!({"kind": "email", "id": id(22), "name": "Your receipt", "status": "opened"})
    );
    assert_eq!(
        told_first,
        [
            "domain example.com verified",
            "api-key Billing service active",
            "template Welcome published",
            "contact ada@example.net blocked",
            "contact ben@example.net subscribed",
            "log POST /emails 200",
            "webhook-delivery email.opened to Orders delivered",
            "webhook-delivery email.opened to Orders delivered",
            "webhook-delivery email.opened to Orders delivered",
            "webhook-delivery email.opened to Orders delivered",
            "webhook-delivery email.opened to Orders delivered",
            &format!("webhook-delivery x7 email_id={}", id(22)),
            "suppression ada@example.net manual",
        ]
    );
    let deliveries: Vec<&Value> = body["data"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == "webhook-delivery")
        .collect();
    assert_eq!(deliveries[0]["id"], id(207));
    assert!(deliveries.iter().all(|item| item["parent_id"] == id(30)));
    assert_eq!(
        body["data"][0],
        json!({"kind": "domain", "id": bench.test.domain_id, "parent_id": null, "name": "example.com",
            "status": "verified", "at": body["data"][0]["at"], "count": null, "more": false, "filter": {}})
    );

    let (_, campaign) = read(&bench, "email", &id(23)).await;
    assert!(campaign.contains(&"broadcast Spring news sent".to_owned()));
    assert!(campaign.contains(&"dead-letter Spring news failed".to_owned()));
    assert!(campaign.contains(&"log x0".to_owned()), "{campaign:?}");
    let (body, series) = read(&bench, "email", &id(24)).await;
    for expected in [
        "automation Welcome series enabled",
        "automation-run Welcome series completed",
        "inbox-thread A question inbox",
    ] {
        assert!(series.contains(&expected.to_owned()), "{series:?}");
    }
    let run = body["data"].as_array().unwrap().iter();
    let run = run
        .clone()
        .find(|item| item["kind"] == "automation-run")
        .unwrap();
    assert_eq!(
        (&run["id"], &run["parent_id"]),
        (&json!(id(16)), &json!(id(13)))
    );
    let (_, shipped) = read(&bench, "email", &id(60)).await;
    assert!(shipped.contains(&"workflow-run Order shipped completed".to_owned()));
}

#[tokio::test]
async fn a_contact_leads_to_what_it_received() {
    let contact = id(2);
    let body = connected(
        "contact",
        2,
        &[
            &format!("email x4 contact_id={contact}"),
            "broadcast Spring news sent",
            "automation-run Welcome series completed",
            "automation-run Welcome series failed",
            "inbox-thread A question inbox",
            "suppression ada@example.net manual",
            "subscriber Ada -",
            "list Newsletter -",
            "audience-topic Product news -",
            "segment Pro plan -",
        ],
    )
    .await;
    assert_eq!(body["object"]["status"], "blocked");
}

#[tokio::test]
async fn sending_objects_count_what_uses_them() {
    connected(
        "domain",
        0,
        &[
            "email x4 domain_id={domain}",
            "api-key Billing service active",
            "webhook Orders enabled",
            "inbox support@example.com -",
            "receiving-rule support@example.com enabled",
            "receiving-rule sup*@example.com enabled",
            "receiving-rule sup_ort@example.com enabled",
            "inbound x1 domain_id={domain}",
            "dmarc-report x1",
        ],
    )
    .await;
    let key = id(1);
    connected(
        "api-key",
        1,
        &[
            &format!("log x4 api_key_id={key}"),
            &format!("log x1 api_key_id={key}&status_class=4"),
            &format!("log x1 api_key_id={key}&status_class=5"),
            &format!("email x1 api_key_id={key}"),
            "domain example.com verified",
            "person Owner -",
        ],
    )
    .await;
    connected(
        "suppression",
        25,
        &[
            "contact ada@example.net blocked",
            "email x4 to=ada@example.net",
            "broadcast Spring news sent",
        ],
    )
    .await;
}

#[tokio::test]
async fn campaign_objects_lead_to_each_other() {
    let template = id(10);
    connected(
        "template",
        10,
        &[
            "broadcast Spring news sent",
            "broadcast Spring reminder draft",
            "automation Welcome series enabled",
            "workflow Order shipped active",
            &format!("email x3 template_id={template}"),
            "image logo.png -",
        ],
    )
    .await;
    let broadcast = id(11);
    connected(
        "broadcast",
        11,
        &[
            "template Welcome published",
            "segment x0",
            "list Newsletter -",
            "audience-topic Product news -",
            "domain example.com verified",
            &format!("email x1 broadcast_id={broadcast}"),
            &format!("contact x1 broadcast_id={broadcast}"),
            "broadcast Spring reminder draft",
            "image logo.png -",
        ],
    )
    .await;
    let automation = id(13);
    let body = connected(
        "automation",
        13,
        &[
            "automation-run x2",
            "automation-run x1 status=failed",
            "template Welcome published",
            &format!("email x1 automation_id={automation}"),
            "list Newsletter -",
            "audience-topic Product news -",
        ],
    )
    .await;
    assert_eq!(body["data"][0]["parent_id"], automation);
    assert_eq!(body["data"][1]["status"], "failed");
}

#[tokio::test]
async fn audiences_and_images_know_who_uses_them() {
    connected(
        "list",
        4,
        &[
            &format!("contact x1 list_id={}", id(4)),
            "broadcast Spring news sent",
            "automation Welcome series enabled",
        ],
    )
    .await;
    connected(
        "segment",
        5,
        &[
            &format!("contact x1 segment_id={}", id(5)),
            "broadcast Spring reminder draft",
        ],
    )
    .await;
    connected(
        "audience-topic",
        7,
        &[
            &format!("contact x2 topic_id={}", id(7)),
            "broadcast Spring news sent",
            "automation Welcome series enabled",
        ],
    )
    .await;
    connected(
        "image",
        9,
        &[
            "template Welcome published",
            "broadcast Spring news sent",
            "broadcast Spring reminder draft",
            "layout Main layout -",
        ],
    )
    .await;
}

#[tokio::test]
async fn notification_objects_use_the_names_of_their_pages() {
    let body = connected(
        "workflow",
        53,
        &[
            "workflow-run x2 view=people&workflow=order-shipped",
            "workflow-run x1 status=failed&view=people&workflow=order-shipped",
            "subscriber x1 workflow=order-shipped",
            "layout Main layout -",
            "template Welcome published",
            "integration Text messages active",
            "translation fr_FR -",
        ],
    )
    .await;
    assert_eq!(body["object"]["id"], "order-shipped");
    assert_eq!(body["data"][6]["parent_id"], "order-shipped");
    let body = connected(
        "subscriber",
        54,
        &[
            "workflow-run x2 subscriber=user-1&view=people",
            "topic Orders -",
            "contact ada@example.net blocked",
            "email x4 to=ada@example.net",
        ],
    )
    .await;
    assert_eq!(body["object"]["id"], "user-1");
    connected(
        "topic",
        55,
        &[
            "subscriber x1 topic=orders",
            "workflow-run x1 topic=orders&view=people",
        ],
    )
    .await;
    connected("layout", 50, &["workflow Order shipped active"]).await;
    connected(
        "integration",
        51,
        &[
            "workflow Order shipped active",
            "workflow-run x1 integration=sms-main&view=people",
            "workflow-run x1 integration=sms-main&status=failed&view=people",
        ],
    )
    .await;
}

#[tokio::test]
async fn receiving_objects_name_the_rules_that_match() {
    connected(
        "inbox",
        36,
        &[
            "domain example.com verified",
            "inbox-thread x1",
            "email x1 from=support@example.com",
            "receiving-rule sup*@example.com enabled",
        ],
    )
    .await;
    connected(
        "inbound",
        35,
        &[
            "domain example.com verified",
            "inbox-thread A question inbox",
            "receiving-rule support@example.com enabled",
            "receiving-rule sup*@example.com enabled",
            "webhook-delivery email.received to Orders delivered",
            "contact ada@example.net blocked",
        ],
    )
    .await;
    connected(
        "webhook",
        30,
        &[
            "webhook-delivery x8",
            "webhook-delivery x1 status=failed",
            "domain example.com verified",
            "receiving-rule support@example.com enabled",
            &format!("log x1 path=/webhooks/{}*", id(30)),
        ],
    )
    .await;
}

#[tokio::test]
async fn a_request_leads_to_what_it_created_or_changed() {
    let bench = world().await;
    for (log, expected) in [
        (20, "email Your receipt opened"),
        (33, "webhook Orders enabled"),
        (34, "broadcast Spring news sent"),
        (29, "template Welcome published"),
        (29, "person Owner -"),
        (33, "api-key Billing service active"),
    ] {
        let (_, told) = read(&bench, "log", &id(log)).await;
        assert!(told.contains(&expected.to_owned()), "{log}: {told:?}");
    }
}

use crate::{
    live::dispatch,
    support::{emitted, message, recipient, send},
};
use flare_core::testing::{TestApp, TestResponse};
use flare_delivery::public_router;
use flare_mail::tracking::{Kind, Token, sign};
use uuid::Uuid;

const BROWSER: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17 Safari/605.1.15";

async fn visit(test: &TestApp, method: &str, path: &str, agent: &str) -> TestResponse {
    let router = public_router().with_state(test.app.clone());
    test.call_with(&router, method, path, None, &[("user-agent", agent)])
        .await
}

fn path(test: &TestApp, id: Uuid, kind: Kind) -> String {
    let token = Token {
        id,
        kind,
        exp: chrono::Utc::now().timestamp() + 60,
        url: (kind == Kind::Click).then(|| "https://example.com/?a=1&b=2".into()),
    };
    format!("/t/{}", sign(&token, &test.app.config.jwt_secret))
}

#[tokio::test]
async fn people_are_counted_and_machines_are_flagged() {
    let test = TestApp::new().await;
    let id = send(&test, &["a@example.org"]).await;
    dispatch(&test).await;
    let open = path(&test, id, Kind::Open);
    let click = path(&test, id, Kind::Click);

    let pixel = visit(&test, "GET", &open, "Mozilla/5.0").await;
    assert_eq!(pixel.status, 200);
    assert_eq!(pixel.headers["content-type"], "image/gif");
    assert!(
        pixel.headers["cache-control"]
            .to_str()
            .unwrap()
            .contains("no-store")
    );
    assert!(pixel.bytes.starts_with(b"GIF89a") && pixel.bytes.len() == 42);
    visit(&test, "HEAD", &click, BROWSER).await;
    visit(&test, "GET", &click, "Barracuda Link Scanner").await;
    let machine = recipient(&test.app, id, "a@example.org").await;
    assert_eq!(
        (&machine["open_count"], &machine["click_count"]),
        (&0.into(), &0.into())
    );
    assert_eq!(message(&test.app, id).await["last_event"], "delivered");

    let redirect = visit(&test, "GET", &click, BROWSER).await;
    assert_eq!(redirect.status, 302);
    assert_eq!(redirect.headers["location"], "https://example.com/?a=1&b=2");
    visit(&test, "GET", &click, BROWSER).await;
    visit(&test, "GET", &open, BROWSER).await;
    let person = recipient(&test.app, id, "a@example.org").await;
    assert_eq!(
        (&person["open_count"], &person["click_count"]),
        (&1.into(), &1.into())
    );
    assert_eq!(message(&test.app, id).await["last_event"], "clicked");

    let events = emitted(&test.app, id).await;
    let automated = events.iter().filter(|(_, data)| data["automated"] == true);
    assert_eq!(automated.count(), 3);
    let clicked = events
        .iter()
        .rfind(|(kind, _)| kind == "email.clicked")
        .unwrap();
    assert_eq!(clicked.1["click"]["link"], "https://example.com/?a=1&b=2");
    assert_eq!(clicked.1["click"]["userAgent"], BROWSER);
    for (field, expected) in [
        ("client", "Safari"),
        ("os", "macOS"),
        ("device", "desktop"),
        ("actor", "person"),
    ] {
        assert_eq!(clicked.1["click"][field], expected);
    }
    assert!(
        events
            .iter()
            .any(|(_, data)| data["click"]["actor"] == "machine")
    );
}

#[tokio::test]
async fn links_work_even_when_the_email_is_gone() {
    let test = TestApp::new().await;
    let click = path(&test, Uuid::new_v4(), Kind::Click);
    assert_eq!(visit(&test, "GET", &click, BROWSER).await.status, 302);
    let forged = format!("{click}x");
    assert_eq!(visit(&test, "GET", &forged, BROWSER).await.status, 400);
}

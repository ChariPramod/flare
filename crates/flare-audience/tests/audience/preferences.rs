use crate::support::{Audience, id};
use axum::{body::Body, http::Request};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use flare_core::crypto::hmac_sha256;
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

const FORM: &str = "application/x-www-form-urlencoded";

async fn visit(
    app: &Audience,
    method: &str,
    path: &str,
    kind: &str,
    body: &str,
) -> (u16, String, String) {
    let request = Request::builder()
        .method(method)
        .uri(path)
        .header("content-type", kind)
        .body(Body::from(body.to_owned()))
        .unwrap();
    let response = app.public.clone().oneshot(request).await.unwrap();
    let policy = response
        .headers()
        .get("content-security-policy")
        .map(|value| value.to_str().unwrap().to_owned())
        .unwrap_or_default();
    let status = response.status().as_u16();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (status, String::from_utf8(bytes.to_vec()).unwrap(), policy)
}

async fn received(app: &Audience) -> (Uuid, String) {
    let news = app.segment("News").await;
    app.contact("ada@example.org", json!({"segments": [{"id": news}]}))
        .await;
    let broadcast = app.broadcast(news, json!({"send": true})).await;
    app.drain().await;
    let request: Value = sqlx::query_scalar("select request from messages")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    let url = request["headers"]["List-Unsubscribe"]
        .as_str()
        .unwrap()
        .trim_matches(['<', '>'])
        .to_owned();
    let path = url
        .strip_prefix(app.app.config.public_api_url.trim_end_matches('/'))
        .unwrap()
        .to_owned();
    (broadcast, path)
}

async fn unsubscribed(app: &Audience) -> bool {
    app.get("/contacts/ada@example.org").await["unsubscribed"] == true
}

#[tokio::test]
async fn only_a_confirmed_request_unsubscribes() {
    let app = Audience::new().await;
    let (broadcast, path) = received(&app).await;
    let (status, html, policy) = visit(&app, "GET", &path, FORM, "").await;
    assert_eq!(status, 200);
    assert!(
        html.contains("a***@example.org")
            && html.contains("Unsubscribe from all")
            && html.contains("Acme")
    );
    assert!(!html.contains("<script") && !html.contains("ada@example.org"));
    assert!(policy.contains("default-src 'none'") && !policy.contains("unsafe"));
    visit(&app, "POST", &path, FORM, "").await;
    assert!(!unsubscribed(&app).await);

    let (status, _, _) = visit(&app, "POST", &path, FORM, "List-Unsubscribe=One-Click").await;
    assert_eq!(status, 200);
    assert!(unsubscribed(&app).await);
    visit(&app, "POST", &path, "multipart/form-data; boundary=b", "--b\r\nContent-Disposition: form-data; name=\"List-Unsubscribe\"\r\n\r\nOne-Click\r\n--b--\r\n").await;
    let noted: Vec<(String, String)> =
        sqlx::query_as("select type, recipient from delivery_events where type = 'unsubscribed'")
            .fetch_all(&app.app.db)
            .await
            .unwrap();
    assert_eq!(
        noted,
        [("unsubscribed".to_owned(), "ada@example.org".to_owned())]
    );
    assert_eq!(
        app.get(&format!(
            "/broadcasts/{broadcast}/recipients?type=unsubscribed"
        ))
        .await["data"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        app.get(&format!("/broadcasts/{broadcast}/statistics"))
            .await["unsubscribed"],
        1
    );
    assert_eq!(app.events("contact.updated").await.len(), 1);

    let (_, html, _) = visit(&app, "POST", &path, FORM, "action=resubscribe").await;
    assert!(html.contains("subscribed again"));
    assert!(!unsubscribed(&app).await);
}

#[tokio::test]
async fn people_choose_among_public_topics() {
    let app = Audience::new().await;
    let offers = id(&app
        .post(
            "/topics",
            json!({"name": "Offers <b>", "default_subscription": "opt_in", "visibility": "public"}),
        )
        .await);
    let tips = id(&app
        .post(
            "/topics",
            json!({"name": "Tips", "default_subscription": "opt_out", "visibility": "public"}),
        )
        .await);
    let secret = id(&app
        .post(
            "/topics",
            json!({"name": "Internal", "default_subscription": "opt_in"}),
        )
        .await);
    let (_, path) = received(&app).await;
    let (_, html, _) = visit(&app, "GET", &path, FORM, "").await;
    assert!(
        html.contains("Offers &lt;b&gt;") && html.contains("Tips") && !html.contains("Internal")
    );
    let form = format!("action=save&shown={offers}&shown={tips}&topic={tips}");
    let (status, html, _) = visit(&app, "POST", &path, FORM, &form).await;
    assert_eq!(status, 200);
    assert!(html.contains("preferences are saved"));
    let topics = app.get("/contacts/ada@example.org/topics").await;
    let choice = |id: Uuid| {
        topics["data"]
            .as_array()
            .unwrap()
            .iter()
            .find(|topic| topic["id"] == json!(id))
            .unwrap()["subscription"]
            .clone()
    };
    assert_eq!(
        (choice(offers), choice(tips), choice(secret)),
        (json!("opt_out"), json!("opt_in"), json!("opt_in"))
    );
    assert!(!unsubscribed(&app).await);
    let (status, _, _) = visit(
        &app,
        "POST",
        &path,
        FORM,
        &format!("action=save&shown={secret}"),
    )
    .await;
    assert_eq!(status, 404);
}

#[tokio::test]
async fn links_from_the_typescript_engine_work_and_false_ones_do_not() {
    let app = Audience::new().await;
    let (_, _) = received(&app).await;
    let contact: Uuid = sqlx::query_scalar("select id from contacts")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    let body = URL_SAFE_NO_PAD.encode(json!({"orgId": app.org_id, "environmentId": app.development, "contactId": contact, "exp": chrono::Utc::now().timestamp() + 60}).to_string());
    let sign = |secret: &str| {
        format!(
            "{body}.{}",
            URL_SAFE_NO_PAD.encode(hmac_sha256(
                secret.as_bytes(),
                &[b"flare-preferences-v1.", body.as_bytes()]
            ))
        )
    };
    let forged = sign("guess");
    let (status, html, _) = visit(&app, "GET", &format!("/unsubscribe/{forged}"), FORM, "").await;
    assert_eq!(status, 404);
    assert!(html.contains("not valid"));
    assert_eq!(
        visit(
            &app,
            "POST",
            &format!("/v1/preferences/{forged}/unsubscribe"),
            FORM,
            "List-Unsubscribe=One-Click"
        )
        .await
        .0,
        401
    );
    assert!(!unsubscribed(&app).await);
    let token = sign(&app.app.config.jwt_secret);
    let (_, read, _) = visit(&app, "GET", &format!("/v1/preferences/{token}"), FORM, "").await;
    assert_eq!(
        serde_json::from_str::<Value>(&read).unwrap(),
        json!({"email": "ada@example.org", "unsubscribed": false, "topics": []})
    );
    assert_eq!(
        visit(
            &app,
            "POST",
            &format!("/v1/preferences/{token}/unsubscribe"),
            FORM,
            ""
        )
        .await
        .0,
        400
    );
    assert_eq!(
        visit(
            &app,
            "POST",
            &format!("/v1/preferences/{token}/unsubscribe"),
            FORM,
            "List-Unsubscribe=One-Click"
        )
        .await
        .0,
        201
    );
    assert!(unsubscribed(&app).await);
    let noted: i64 =
        sqlx::query_scalar("select count(*) from delivery_events where type = 'unsubscribed'")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(noted, 1);
    assert_eq!(
        visit(
            &app,
            "PATCH",
            &format!("/v1/preferences/{token}"),
            "application/json",
            "{\"unsubscribed\":false}"
        )
        .await
        .0,
        200
    );
    assert!(!unsubscribed(&app).await);
}

#[tokio::test]
async fn leaving_through_a_campaign_shows_the_campaign_in_the_activity() {
    let app = Audience::new().await;
    let (broadcast, path) = received(&app).await;
    visit(&app, "POST", &path, FORM, "List-Unsubscribe=One-Click").await;
    let change = |unsubscribed: bool| {
        let body = Some(json!({"unsubscribed": unsubscribed}));
        app.request("PATCH", "/contacts/ada@example.org", body, 200)
    };
    change(false).await;
    change(true).await;
    let found = app
        .get("/contacts/ada@example.org/activity?limit=100")
        .await;
    let left: Vec<&Value> = found["data"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["type"] == "contact.unsubscribed")
        .collect();
    assert_eq!(left.len(), 2, "{found}");
    assert!(left[0].get("broadcast").is_none());
    assert_eq!(left[1]["broadcast"]["id"], json!(broadcast));
    assert!(left[1]["broadcast"]["name"].is_string());
}

#[tokio::test]
async fn an_unsubscribe_names_the_contact() {
    let app = Audience::new().await;
    let (_, path) = received(&app).await;
    visit(&app, "POST", &path, FORM, "List-Unsubscribe=One-Click").await;
    let ada = app.get("/contacts/ada@example.org").await;
    let actor: String =
        sqlx::query_scalar("select actor from event_outbox where type = 'contact.updated'")
            .fetch_one(&app.app.db)
            .await
            .unwrap();
    assert_eq!(actor, format!("contact:{}", ada["id"].as_str().unwrap()));
}

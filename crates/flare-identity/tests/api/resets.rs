use crate::shared::{Api, PASSWORD, won};
use flare_core::crypto::sha256_hex;
use flare_identity::password;
use serde_json::json;
use std::time::Duration;

const REQUEST: &str = "/v1/auth/password-reset";
const CONFIRM: &str = "/v1/auth/password-reset/confirm";
const TOKEN: &str = "0123456789012345678901234567890123456789";

async fn with_reset() -> Api {
    let api = Api::with_password().await;
    api.execute(&format!(
        "insert into password_resets(user_id, token_hash, expires_at)
         select id, '{}', now() + interval '1 hour' from users",
        sha256_hex(TOKEN)
    ))
    .await;
    api
}

#[tokio::test]
async fn a_link_changes_the_password_once_and_ends_every_session() {
    let api = with_reset().await;
    let body = json!({"token": TOKEN, "password": "a brand new password"});
    let done = api.public("POST", CONFIRM, body.clone()).await.expect(201);
    assert_eq!(done, json!({"success": true}));
    api.call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(403);
    let stored: String = api.value("select password_hash from users").await;
    assert!(
        password::verify("a brand new password", Some(&stored))
            .await
            .unwrap()
    );
    assert!(!password::verify(PASSWORD, Some(&stored)).await.unwrap());
    api.public("POST", CONFIRM, body).await.expect(400);
    assert_eq!(api.actions().await, ["member.password_reset"]);
}

#[tokio::test]
async fn expired_unknown_and_malformed_links_are_refused() {
    let api = with_reset().await;
    for invalid in [
        json!({"token": "x".repeat(40), "password": "a brand new password"}),
        json!({"token": TOKEN, "password": "short"}),
        json!({"token": "short", "password": "a brand new password"}),
        json!({"token": TOKEN, "password": "a brand new password", "extra": 1}),
    ] {
        api.public("POST", CONFIRM, invalid).await.expect(400);
    }
    api.execute("update password_resets set expires_at = now()")
        .await;
    api.public(
        "POST",
        CONFIRM,
        json!({"token": TOKEN, "password": "a brand new password"}),
    )
    .await
    .expect(400);
    api.call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
}

#[tokio::test]
async fn asking_says_nothing_about_the_account() {
    let api = with_reset().await;
    let known = api
        .public("POST", REQUEST, json!({"email": "OWNER@example.com"}))
        .await
        .expect(202);
    let unknown = api
        .public("POST", REQUEST, json!({"email": "nobody@example.com"}))
        .await
        .expect(202);
    assert_eq!(known, unknown);
    for _ in 0..2 {
        api.public("POST", REQUEST, json!({"email": "nobody@example.com"}))
            .await
            .expect(202);
    }
    api.public("POST", REQUEST, json!({"email": "nobody@example.com"}))
        .await
        .expect(429);
    api.public("POST", REQUEST, json!({"email": "nobody"}))
        .await
        .expect(400);
}

#[tokio::test]
async fn a_new_link_replaces_the_old_one() {
    let api = with_reset().await;
    flare_identity::send_reset_link(&api.test.app, "owner@example.com")
        .await
        .unwrap();
    let left: Vec<String> = sqlx::query_scalar("select token_hash from password_resets")
        .fetch_all(&api.test.app.db)
        .await
        .unwrap();
    assert_eq!(left.len(), 1);
    assert_ne!(left[0], sha256_hex(TOKEN));
    flare_identity::send_reset_link(&api.test.app, "nobody@example.com")
        .await
        .unwrap();
}

#[tokio::test]
async fn the_email_carries_a_link_that_works() {
    let relay = crate::shared::Relay::start().await;
    let port = relay.port.to_string();
    let api = Api::with_env(&[
        ("SMTP_HOST", "127.0.0.1"),
        ("SMTP_PORT", &port),
        ("FLARE_ACCOUNT_EMAIL_FROM", "Flare <no-reply@flare.example>"),
        ("WEB_ORIGIN", "https://app.flare.example"),
    ])
    .await;
    api.public("POST", REQUEST, json!({"email": "owner@example.com"}))
        .await
        .expect(202);
    let mail = tokio::time::timeout(Duration::from_secs(10), relay.next())
        .await
        .unwrap();
    assert!(mail.contains("Subject: Reset your Flare password"));
    assert!(mail.contains("Auto-Submitted: auto-generated"));
    let text = crate::shared::text_of(&mail);
    let link = text
        .split("https://app.flare.example/reset?token=")
        .nth(1)
        .unwrap();
    let token = link.split_whitespace().next().unwrap();
    api.public(
        "POST",
        CONFIRM,
        json!({"token": token, "password": "a brand new password"}),
    )
    .await
    .expect(201);
}

#[tokio::test]
async fn a_link_works_for_one_of_two_simultaneous_requests() {
    let api = with_reset().await;
    let confirm = |password: &str| {
        api.public(
            "POST",
            CONFIRM,
            json!({"token": TOKEN, "password": password}),
        )
    };
    let bodies = ["the first password", "the second password"].map(str::to_owned);
    let (first, second) = tokio::join!(confirm(&bodies[0]), confirm(&bodies[1]));
    assert_eq!(won(&[first, second], 201), 1);
    assert_eq!(api.actions().await, ["member.password_reset"]);
}

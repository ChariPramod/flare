use crate::shared::{Api, PASSWORD};
use chrono::Utc;
use flare_identity::totp;
use serde_json::{Value, json};

const NEW: &str = "a brand new password";

async fn enroll(api: &Api) -> String {
    let secret = totp::new_secret();
    let scope = format!("mfa:{}", api.test.user_id);
    let sealed = api.test.app.cipher.encrypt(&secret, &scope).unwrap();
    api.execute(&format!(
        "update users set mfa_secret = '{sealed}', recovery_hashes = '[\"old\"]'"
    ))
    .await;
    secret
}

fn code(secret: &str, steps: i64) -> String {
    totp::code(secret, Utc::now().timestamp() / 30 + steps).unwrap()
}

#[tokio::test]
async fn everyone_can_change_their_own_name() {
    let api = Api::new().await;
    let viewer = api.as_role("viewer").await;
    let changed = api
        .call_in(
            &viewer,
            "PATCH",
            "/me",
            Some(json!({"name": " Ada Lovelace "})),
            &[],
        )
        .await
        .expect(200);
    assert_eq!(
        (&changed["object"], &changed["name"]),
        (&json!("person"), &json!("Ada Lovelace"))
    );
    assert!(changed.get("password_hash").is_none());
    let owner: String = api
        .value("select name from users where email = 'owner@example.com'")
        .await;
    assert_eq!(owner, "Owner");
    assert_eq!(api.actions().await, ["member.renamed"]);
    for invalid in [
        json!({}),
        json!({"name": "  "}),
        json!({"name": "x".repeat(121)}),
        json!({"name": "x", "email": "other@example.com"}),
    ] {
        api.call_in(&viewer, "PATCH", "/me", Some(invalid), &[])
            .await
            .expect(422);
    }
    api.call("PATCH", "/me", Some(json!({"name": "x"})))
        .await
        .expect(403);
}

#[tokio::test]
async fn a_new_password_needs_the_old_one_and_ends_other_sessions() {
    let api = Api::with_password().await;
    let login = |password: &str| json!({"email": "owner@example.com", "password": password});
    let other = api
        .public("POST", "/v1/auth/login", login(PASSWORD))
        .await
        .expect(201);
    api.execute(
        "insert into password_resets(user_id, token_hash, expires_at)
         select id, 'pending', now() + interval '1 hour' from users",
    )
    .await;
    let change = async |body: Value| {
        api.call_as_session("POST", "/me/password", Some(body))
            .await
    };
    change(json!({"current_password": "wrong", "new_password": NEW}))
        .await
        .expect(401);
    for invalid in [
        json!({"new_password": NEW}),
        json!({"current_password": PASSWORD, "new_password": "short"}),
        json!({"current_password": PASSWORD, "new_password": "x".repeat(257)}),
    ] {
        change(invalid).await.expect(422);
    }
    api.call_in(&api.session(&other), "GET", "/v1/auth/me", None, &[])
        .await
        .expect(200);
    let changed = change(json!({"current_password": PASSWORD, "new_password": NEW}))
        .await
        .expect(200);
    assert_eq!(changed["sessions_revoked"], 1);
    api.call_in(&api.session(&other), "GET", "/v1/auth/me", None, &[])
        .await
        .expect(403);
    api.call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
    api.public("POST", "/v1/auth/login", login(PASSWORD))
        .await
        .expect(401);
    api.public("POST", "/v1/auth/login", login(NEW))
        .await
        .expect(201);
    let links: i64 = api.value("select count(*) from password_resets").await;
    assert_eq!(links, 0);
    assert_eq!(api.actions().await, ["member.password_changed"]);
    api.call(
        "POST",
        "/me/password",
        Some(json!({"current_password": NEW, "new_password": PASSWORD})),
    )
    .await
    .expect(403);
}

#[tokio::test]
async fn new_recovery_codes_need_the_password_and_a_valid_code() {
    let api = Api::with_password().await;
    let ask = async |password: &str, code: &str| {
        api.call_as_session(
            "POST",
            "/me/recovery-codes",
            Some(json!({"password": password, "code": code})),
        )
        .await
    };
    let off = ask(PASSWORD, "123456").await.expect(409);
    assert_eq!(off["name"], "mfa_not_enabled");
    let secret = enroll(&api).await;
    ask("wrong", &code(&secret, 0)).await.expect(401);
    ask(PASSWORD, "000000x").await.expect(401);
    ask(PASSWORD, "").await.expect(422);
    let kept: Value = api.value("select recovery_hashes from users").await;
    assert_eq!(kept, json!(["old"]));
    let used = code(&secret, 0);
    let made = ask(PASSWORD, &used).await.expect(200);
    let codes = made["recovery_codes"].as_array().unwrap();
    assert_eq!(codes.len(), 10);
    ask(PASSWORD, &used).await.expect(401);
    let login =
        |code: &Value| json!({"email": "owner@example.com", "password": PASSWORD, "code": code});
    for status in [201, 401] {
        api.public("POST", "/v1/auth/login", login(&codes[0]))
            .await
            .expect(status);
    }
    let again = ask(PASSWORD, codes[1].as_str().unwrap()).await.expect(200);
    assert_eq!(again["recovery_codes"].as_array().unwrap().len(), 10);
    api.public("POST", "/v1/auth/login", login(&codes[2]))
        .await
        .expect(401);
    let enrolled: bool = api.value("select mfa_secret is not null from users").await;
    assert!(enrolled);
}

#[tokio::test]
async fn a_stolen_session_cannot_guess_the_password_without_end() {
    let api = Api::with_password().await;
    let setup = async |password: &str| {
        api.call_as_session(
            "POST",
            "/v1/auth/mfa/setup",
            Some(json!({"password": password})),
        )
        .await
    };
    for _ in 0..9 {
        setup("wrong").await.expect(401);
    }
    setup(PASSWORD).await.expect(201);
    for _ in 0..10 {
        setup("wrong").await.expect(401);
    }
    let refused = setup(PASSWORD).await;
    assert!(refused.headers.contains_key("retry-after"));
    refused.expect(429);
    api.call_as_session(
        "POST",
        "/me/password",
        Some(json!({"current_password": PASSWORD, "new_password": NEW})),
    )
    .await
    .expect(429);
}

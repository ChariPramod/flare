use crate::shared::{Api, PASSWORD, Session, won};
use serde_json::{Value, json};

const LOGIN: &str = "/v1/auth/login";
const TOKEN: &str = "0123456789012345678901234567890123456789";

fn credentials(password: &str) -> Value {
    json!({"email": "Owner@Example.com", "password": password})
}

#[tokio::test]
async fn a_password_opens_a_session_that_signs_out() {
    let api = Api::with_password().await;
    let issued = api
        .public("POST", LOGIN, credentials(PASSWORD))
        .await
        .expect(201);
    assert_eq!(issued["expires_in"], 43200);
    assert_eq!(
        issued["user"],
        json!({"id": api.test.user_id, "name": "Owner", "email": "owner@example.com", "mfa_enabled": false})
    );
    assert_eq!(
        issued["organizations"],
        json!([{"id": api.test.org_id, "name": "Acme", "role": "owner", "environments": [
            {"id": api.test.development, "name": "Development", "production": false},
            {"id": api.test.production, "name": "Production", "production": true},
        ]}])
    );
    let session = api.session(&issued);
    let me = api
        .call_in(&session, "GET", "/v1/auth/me", None, &[])
        .await
        .expect(200);
    let mut user = issued["user"].clone();
    user["staff"] = false.into();
    assert_eq!(me["user"], user);
    assert_eq!(me["organizations"], issued["organizations"]);
    assert_eq!(me["principal"]["kind"], "session");
    assert_eq!(me["principal"]["role"], "owner");
    assert_eq!(me["principal"]["orgId"], json!(api.test.org_id));
    let out = api
        .call_in(&session, "POST", "/v1/auth/logout", None, &[])
        .await
        .expect(201);
    assert_eq!(out, json!({"success": true}));
    api.call_in(&session, "GET", "/v1/auth/me", None, &[])
        .await
        .expect(403);
    api.call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
}

#[tokio::test]
async fn every_wrong_sign_in_gets_the_same_answer() {
    let api = Api::with_password().await;
    let wrong = api
        .public("POST", LOGIN, credentials("not the password"))
        .await
        .expect(401);
    let unknown = api
        .public(
            "POST",
            LOGIN,
            json!({"email": "nobody@example.com", "password": PASSWORD}),
        )
        .await
        .expect(401);
    assert_eq!(wrong, unknown);
    api.execute("update users set password_hash = null").await;
    let unset = api
        .public("POST", LOGIN, credentials(PASSWORD))
        .await
        .expect(401);
    assert_eq!(wrong, unset);
    for invalid in [
        json!({}),
        json!({"email": "owner", "password": "x"}),
        json!({"email": "owner@example.com", "password": "x".repeat(257)}),
        json!({"email": "owner@example.com", "password": "x", "extra": 1}),
        json!({"email": "owner@example.com", "password": "x", "code": "1".repeat(129)}),
    ] {
        api.public("POST", LOGIN, invalid).await.expect(400);
    }
}

#[tokio::test]
async fn a_session_only_opens_its_own_organizations() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let owner = api.owner();
    let elsewhere = Session {
        org_id: stranger.tenant.org_id.to_string(),
        environment_id: stranger.tenant.environment_id.to_string(),
        ..owner.clone()
    };
    let mixed = Session {
        environment_id: stranger.tenant.environment_id.to_string(),
        ..owner.clone()
    };
    for session in [&elsewhere, &mixed] {
        api.call_in(session, "GET", "/v1/environments", None, &[])
            .await
            .expect(403);
    }
    let bearer = format!("Bearer {}", owner.token);
    api.with_headers(
        "GET",
        "/v1/environments",
        None,
        &[("authorization", &bearer)],
    )
    .await
    .expect(400);
    let forged = Session {
        token: format!("{}x", owner.token),
        ..owner.clone()
    };
    api.call_in(&forged, "GET", "/v1/environments", None, &[])
        .await
        .expect(401);
    let org = stranger.tenant.org_id.to_string();
    let key = format!("Bearer {}", api.test.key);
    api.with_headers(
        "GET",
        "/v1/environments",
        None,
        &[("authorization", &key), ("x-org-id", &org)],
    )
    .await
    .expect(403);
    api.with_headers(
        "GET",
        "/v1/environments",
        None,
        &[("authorization", &key), ("x-org-id", &owner.org_id)],
    )
    .await
    .expect(200);
    for (method, path) in [("GET", "/v1/auth/me"), ("POST", "/v1/auth/logout")] {
        api.call(method, path, None).await.expect(403);
        api.public(method, path, json!({})).await.expect(401);
    }
}

#[tokio::test]
async fn tokens_without_an_audience_or_with_another_are_refused() {
    let api = Api::new().await;
    let secret = api.test.app.config.jwt_secret.as_bytes();
    let sign = |change: Value| {
        let mut claims = json!({
            "sub": api.test.user_id, "jti": api.test.session_id, "iss": "flare",
            "aud": "flare-dashboard", "exp": 4_000_000_000i64,
        });
        for (name, value) in change.as_object().unwrap() {
            match value {
                Value::Null => {
                    claims.as_object_mut().unwrap().remove(name);
                }
                value => claims[name] = value.clone(),
            }
        }
        jsonwebtoken::encode(
            &jsonwebtoken::Header::default(),
            &claims,
            &jsonwebtoken::EncodingKey::from_secret(secret).unwrap(),
        )
        .unwrap()
    };
    for (change, status) in [
        (json!({}), 200),
        (json!({"aud": null}), 401),
        (json!({"iss": null}), 401),
        (json!({"exp": null}), 401),
        (json!({"exp": 1_000_000}), 401),
        (json!({"aud": "flare-browser-transfer"}), 401),
        (json!({"iss": "other"}), 401),
    ] {
        let session = Session {
            token: sign(change.clone()),
            ..api.owner()
        };
        let answer = api.call_in(&session, "GET", "/v1/auth/me", None, &[]).await;
        assert_eq!(answer.status.as_u16(), status, "{change}");
    }
}

#[tokio::test]
async fn an_invitation_creates_one_member() {
    let api = Api::new().await;
    let route = "/v1/auth/accept-invite";
    api.invite("ada@example.org", "developer", TOKEN).await;
    let body = json!({"token": TOKEN, "name": "Ada", "password": PASSWORD});
    for (field, value) in [
        ("password", "too short"),
        ("name", ""),
        ("token", "short"),
        ("extra", "x"),
    ] {
        let mut invalid = body.clone();
        invalid[field] = value.into();
        api.public("POST", route, invalid).await.expect(400);
    }
    let issued = api.public("POST", route, body.clone()).await.expect(201);
    assert_eq!(issued["organizations"][0]["role"], "developer");
    api.call_in(&api.session(&issued), "GET", "/v1/team", None, &[])
        .await
        .expect(200);
    api.public("POST", route, body).await.expect(400);
    assert_eq!(api.actions().await, ["member.joined"]);
    let existing = "x".repeat(40);
    api.invite("ada@example.org", "admin", &existing).await;
    api.public(
        "POST",
        route,
        json!({"token": existing, "name": "Ada", "password": PASSWORD}),
    )
    .await
    .expect(400);
    let late = "y".repeat(40);
    api.invite("late@example.org", "admin", &late).await;
    api.execute("update invites set expires_at = now() where email = 'late@example.org'")
        .await;
    api.public(
        "POST",
        route,
        json!({"token": late, "name": "Late", "password": PASSWORD}),
    )
    .await
    .expect(400);
}

#[tokio::test]
async fn an_invitation_is_shown_before_it_is_accepted() {
    let api = Api::new().await;
    let route = "/v1/auth/invitation";
    api.invite("ada@example.org", "developer", TOKEN).await;
    let body = json!({"token": TOKEN});
    let shown = api.public("POST", route, body.clone()).await.expect(200);
    assert_eq!(shown["organization"], "Acme");
    assert_eq!(shown["email"], "ada@example.org");
    assert_eq!(shown["role"], "developer");
    assert_eq!(shown["has_account"], false);
    assert!(shown["expires_at"].is_string());
    let known = "x".repeat(40);
    api.invite("owner@example.com", "admin", &known).await;
    let shown = api
        .public("POST", route, json!({"token": known}))
        .await
        .expect(200);
    assert_eq!(shown["has_account"], true);
    api.public("POST", route, json!({"token": "short"}))
        .await
        .expect(400);
    api.public("POST", route, json!({"token": "z".repeat(40)}))
        .await
        .expect(404);
    api.execute("update invites set expires_at = now() where email = 'ada@example.org'")
        .await;
    api.public("POST", route, body).await.expect(404);
    api.execute("update invites set accepted_at = now() where email = 'owner@example.com'")
        .await;
    api.public("POST", route, json!({"token": known}))
        .await
        .expect(404);
}

#[tokio::test]
async fn an_invitation_works_for_one_of_two_simultaneous_requests() {
    let api = Api::new().await;
    api.invite("ada@example.org", "developer", TOKEN).await;
    let accept = |name: &str| {
        api.public(
            "POST",
            "/v1/auth/accept-invite",
            json!({"token": TOKEN, "name": name, "password": PASSWORD}),
        )
    };
    let (first, second) = tokio::join!(accept("Ada"), accept("Eve"));
    assert_eq!(won(&[first, second], 201), 1);
    let members: i64 = api
        .value("select count(*) from users where email = 'ada@example.org'")
        .await;
    assert_eq!(members, 1);
    assert_eq!(api.actions().await, ["member.joined"]);
}

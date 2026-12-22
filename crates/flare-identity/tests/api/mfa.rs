use crate::shared::{Api, PASSWORD};
use chrono::Utc;
use flare_identity::totp;
use serde_json::{Value, json};

fn code(secret: &str, steps: i64) -> String {
    totp::code(secret, Utc::now().timestamp() / 30 + steps).unwrap()
}

fn text(value: &Value) -> String {
    value.as_str().unwrap().to_owned()
}

async fn enrolled(api: &Api) -> (String, Vec<String>) {
    let setup = api
        .call_as_session(
            "POST",
            "/v1/auth/mfa/setup",
            Some(json!({"password": PASSWORD})),
        )
        .await
        .expect(201);
    let secret = text(&setup["secret"]);
    assert_eq!(
        setup["uri"],
        format!(
            "otpauth://totp/Flare:owner%40example.com?secret={secret}&issuer=Flare&algorithm=SHA1&digits=6&period=30"
        )
    );
    let enabled = api
        .call_as_session(
            "POST",
            "/v1/auth/mfa/enable",
            Some(json!({"code": code(&secret, -1)})),
        )
        .await
        .expect(201);
    let codes = enabled["recovery_codes"]
        .as_array()
        .unwrap()
        .iter()
        .map(text)
        .collect();
    (secret, codes)
}

async fn sign_in(api: &Api, code: Option<&str>) -> u16 {
    let mut body = json!({"email": "owner@example.com", "password": PASSWORD});
    if let Some(code) = code {
        body["code"] = code.into();
    }
    api.public("POST", "/v1/auth/login", body)
        .await
        .status
        .as_u16()
}

#[tokio::test]
async fn codes_work_once_and_recovery_codes_are_consumed() {
    let api = Api::with_password().await;
    let (secret, recovery) = enrolled(&api).await;
    assert_eq!(recovery.len(), 10);
    assert!(recovery.iter().all(|code| code.len() == 24));
    assert_eq!(sign_in(&api, None).await, 401);
    assert_eq!(sign_in(&api, Some("000000x")).await, 401);
    assert_eq!(sign_in(&api, Some(&code(&secret, -1))).await, 401);
    let next = code(&secret, 1);
    assert_eq!(sign_in(&api, Some(&next)).await, 201);
    assert_eq!(sign_in(&api, Some(&next)).await, 401);
    assert_eq!(sign_in(&api, Some(&recovery[3])).await, 201);
    assert_eq!(sign_in(&api, Some(&recovery[3])).await, 401);
    assert_eq!(sign_in(&api, Some(&recovery[4])).await, 201);
    let left: i64 = api
        .value("select jsonb_array_length(recovery_hashes)::bigint from users")
        .await;
    assert_eq!(left, 8);
}

#[tokio::test]
async fn one_recovery_code_opens_one_of_many_simultaneous_sign_ins() {
    let api = Api::with_password().await;
    let (_, recovery) = enrolled(&api).await;
    let code = Some(recovery[0].as_str());
    let answers = tokio::join!(
        sign_in(&api, code),
        sign_in(&api, code),
        sign_in(&api, code),
        sign_in(&api, code)
    );
    let opened = [answers.0, answers.1, answers.2, answers.3]
        .iter()
        .filter(|status| **status == 201)
        .count();
    assert_eq!(opened, 1);
}

#[tokio::test]
async fn a_failed_action_gives_the_recovery_code_back() {
    let api = Api::with_password().await;
    let (_, recovery) = enrolled(&api).await;
    let app = &api.test.app;
    let tx = flare_identity::mfa::proven(app, api.test.user_id, &recovery[0])
        .await
        .unwrap();
    tx.rollback().await.unwrap();
    assert_eq!(sign_in(&api, Some(&recovery[0])).await, 201);
}

#[tokio::test]
async fn enrolling_ends_other_sessions_and_staff_proofs() {
    let api = Api::with_password().await;
    let issued = api
        .public(
            "POST",
            "/v1/auth/login",
            json!({"email": "owner@example.com", "password": PASSWORD}),
        )
        .await
        .expect(201);
    api.execute("update sessions set operator_mfa_at = now()")
        .await;
    enrolled(&api).await;
    api.call_in(&api.session(&issued), "GET", "/v1/auth/me", None, &[])
        .await
        .expect(403);
    let me = api
        .call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
    assert_eq!(me["user"]["mfa_enabled"], true);
    let proofs: i64 = api
        .value("select count(*) from sessions where operator_mfa_at is not null")
        .await;
    assert_eq!(proofs, 0);
}

#[tokio::test]
async fn setup_needs_the_password_and_the_right_order() {
    let api = Api::with_password().await;
    let post = async |path: &str, body: Value, status: u16| {
        api.call_as_session("POST", &format!("/v1/auth/mfa/{path}"), Some(body))
            .await
            .expect(status)
    };
    post("setup", json!({"password": "wrong"}), 401).await;
    post("setup", json!({}), 400).await;
    post("enable", json!({"code": "123456"}), 400).await;
    let setup = post("setup", json!({"password": PASSWORD}), 201).await;
    post("enable", json!({"code": "12345"}), 400).await;
    let secret = text(&setup["secret"]);
    post("enable", json!({"code": code(&secret, 0)}), 201).await;
    post("setup", json!({"password": PASSWORD}), 400).await;
    post("enable", json!({"code": code(&secret, 1)}), 400).await;
    let next = code(&secret, 1);
    post("disable", json!({"password": "wrong", "code": next}), 401).await;
    post(
        "disable",
        json!({"password": PASSWORD, "code": "000000"}),
        401,
    )
    .await;
    post("disable", json!({"password": PASSWORD, "code": next}), 201).await;
    assert_eq!(sign_in(&api, None).await, 201);
    for path in ["setup", "enable", "disable"] {
        api.call(
            "POST",
            &format!("/v1/auth/mfa/{path}"),
            Some(json!({"password": PASSWORD, "code": "123456"})),
        )
        .await
        .expect(403);
    }
    let viewer = api.as_role("viewer").await;
    api.call_in(
        &viewer,
        "POST",
        "/v1/auth/mfa/setup",
        Some(json!({"password": PASSWORD})),
        &[],
    )
    .await
    .expect(201);
}

#[tokio::test]
async fn guessing_a_code_stops_even_from_many_addresses() {
    let api = Api::with_password().await;
    let (_, recovery) = enrolled(&api).await;
    for _ in 0..9 {
        assert_eq!(sign_in(&api, Some("wrong")).await, 401);
    }
    assert_eq!(sign_in(&api, Some(&recovery[0])).await, 201);
    for _ in 0..10 {
        assert_eq!(sign_in(&api, Some("wrong")).await, 401);
    }
    assert_eq!(sign_in(&api, Some(&recovery[1])).await, 429);
    assert_eq!(sign_in(&api, None).await, 401);
    api.execute("update rate_buckets set updated_at = updated_at - interval '10 minutes'")
        .await;
    assert_eq!(sign_in(&api, Some(&recovery[1])).await, 201);
}

#[tokio::test]
async fn a_sign_in_that_meets_an_enrollment_needs_the_second_factor() {
    let api = Api::with_password().await;
    let mut enrolling = api.test.app.db.begin().await.unwrap();
    let scope = format!("mfa:{}", api.test.user_id);
    let secret = api
        .test
        .app
        .cipher
        .encrypt("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", &scope)
        .unwrap();
    sqlx::query("update users set mfa_secret = $2 where id = $1")
        .bind(api.test.user_id)
        .bind(secret)
        .execute(&mut *enrolling)
        .await
        .unwrap();
    let (status, ()) = tokio::join!(sign_in(&api, None), async {
        let waiting = "select count(*) from pg_stat_activity
            where datname = current_database() and wait_event_type = 'Lock'";
        while api.value::<i64>(waiting).await == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        enrolling.commit().await.unwrap();
    });
    assert_eq!(status, 401);
    let sessions: i64 = api.value("select count(*) from sessions").await;
    assert_eq!(sessions, 1);
}

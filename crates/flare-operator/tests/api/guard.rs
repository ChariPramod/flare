use crate::shared::{Api, NONE, REASON, evidence, new_route, token, token_with};
use flare_core::testing::TestResponse;
use serde_json::{Value, json};
use uuid::Uuid;

type Route = (&'static str, String, Option<Value>);

fn routes(api: &Api) -> Vec<Route> {
    let (org, key, domain) = (api.org(), api.test.key_id, api.test.domain_id);
    let base = "/v1/operator";
    let proof = format!("{base}/organizations/{org}/domains/{domain}/evidence");
    let reason = json!({"reason": REASON, "expected_revision": 0});
    vec![
        ("GET", format!("{base}/organizations"), None),
        (
            "POST",
            format!("{base}/organizations"),
            Some(json!({"name": "New", "owner_email": "new@example.org"})),
        ),
        ("GET", format!("{base}/organizations/{org}"), None),
        (
            "POST",
            format!("{base}/organizations/{org}/owner-invite"),
            Some(json!({"email": "new@example.org"})),
        ),
        ("GET", format!("{base}/health"), None),
        ("GET", format!("{base}/mail-routes"), None),
        (
            "POST",
            format!("{base}/mail-routes"),
            Some(new_route("transactional", "relay", "8.8.8.8")),
        ),
        (
            "POST",
            format!("{base}/mail-routes/{NONE}/1/disable"),
            Some(json!({"reason": REASON})),
        ),
        ("GET", format!("{base}/sending-policies"), None),
        ("GET", format!("{base}/sending-policies/{org}"), None),
        (
            "PATCH",
            format!("{base}/sending-policies/{org}"),
            Some(json!({"reason": REASON, "expected_revision": 0, "state": "suspended"})),
        ),
        ("GET", format!("{base}/sending-policies/{org}/audit"), None),
        (
            "POST",
            format!("{base}/sending-policies/{org}/restore-suppression"),
            Some(json!({"reason": REASON, "expected_revision": 0, "email": "a@example.org"})),
        ),
        (
            "PATCH",
            format!("{base}/organizations/{org}/credentials/{key}"),
            Some(
                json!({"reason": REASON, "expected_revision": 0, "traffic_class": null,
                "critical_sending": false}),
            ),
        ),
        ("GET", proof.clone(), None),
        (
            "POST",
            proof.clone(),
            Some(json!({"reason": REASON, "expected_revision": 0,
                "evidence": evidence("relay", "example.com")})),
        ),
        ("POST", format!("{proof}/relay/revoke"), Some(reason)),
        ("GET", "/operator/organizations".into(), None),
        (
            "GET",
            format!("/operator/organizations/{org}/api-keys"),
            None,
        ),
        (
            "GET",
            format!("/operator/mail-routes/{NONE}/1/organizations"),
            None,
        ),
    ]
}

fn own_session_routes() -> Vec<Route> {
    vec![
        ("GET", "/v1/operator/session".into(), None),
        (
            "POST",
            "/v1/operator/step-up".into(),
            Some(json!({"code": "000000"})),
        ),
        ("POST", "/v1/operator/logout".into(), None),
    ]
}

#[track_caller]
fn refused(answer: &TestResponse, status: u16, who: &str, route: &Route) {
    assert_eq!(answer.status, status, "{who}: {} {}", route.0, route.1);
    assert!(answer.json["name"].is_string());
    assert!(!answer.headers.contains_key("ratelimit-limit"));
}

#[tokio::test]
async fn every_route_refuses_everyone_who_is_not_staff() {
    let api = Api::new().await;
    let customer = format!("Bearer {}", api.test.session_token());
    let key = format!("Bearer {}", api.test.key);
    let expired = token_with(
        &api.test,
        json!({"sub": api.staff, "jti": api.session, "exp": 1_000_000_000}),
    );
    let foreign = token_with(
        &api.test,
        json!({"sub": api.staff, "jti": api.session, "aud": "another-service"}),
    );
    let mut forged = token(&api.test, api.staff, api.session);
    forged.replace_range(forged.len() - 4.., "AAAA");
    let unknown = token(&api.test, api.staff, Uuid::new_v4());
    let borrowed = token(&api.test, api.staff, api.test.session_id);
    let callers = [
        ("nobody", String::new(), 401),
        ("a customer", customer, 403),
        ("an API key", key, 401),
        ("an expired token", format!("Bearer {expired}"), 401),
        (
            "a token of another service",
            format!("Bearer {foreign}"),
            401,
        ),
        ("a forged token", format!("Bearer {forged}"), 401),
        ("an unknown session", format!("Bearer {unknown}"), 401),
        (
            "a session of someone else",
            format!("Bearer {borrowed}"),
            401,
        ),
    ];
    for route in routes(&api).iter().chain(&own_session_routes()) {
        for (who, bearer, status) in &callers {
            let answer = api
                .call_as(bearer, route.0, &route.1, route.2.clone())
                .await;
            refused(&answer, *status, who, route);
        }
    }
    assert_eq!(api.records().await, 0);
    assert_eq!(api.revision().await, 0);
}

#[tokio::test]
async fn every_route_needs_a_live_session_with_a_second_factor() {
    let api = Api::new().await;
    let bearer = format!("Bearer {}", token(&api.test, api.staff, api.session));
    let states = [
        (
            "no second factor",
            "update users set mfa_secret = null",
            "update users set mfa_secret = 'x' where name = 'Staff'",
        ),
        (
            "revoked",
            "update sessions set revoked_at = now()",
            "update sessions set revoked_at = null",
        ),
        (
            "ended",
            "update sessions set expires_at = now()",
            "update sessions set expires_at = now() + interval '1 day'",
        ),
    ];
    for (who, begin, end) in states {
        api.execute(begin).await;
        for route in routes(&api).iter().chain(&own_session_routes()) {
            let answer = api
                .call_as(&bearer, route.0, &route.1, route.2.clone())
                .await;
            refused(&answer, 401, who, route);
        }
        api.execute(end).await;
    }
    assert_eq!(api.records().await, 0);
}

#[tokio::test]
async fn every_route_but_the_own_session_needs_a_recent_proof() {
    let api = Api::new().await;
    let bearer = format!("Bearer {}", token(&api.test, api.staff, api.session));
    for at in [
        "null",
        "now() - interval '15 minutes 1 second'",
        "now() + interval '1 minute'",
    ] {
        api.execute(&format!("update sessions set operator_mfa_at = {at}"))
            .await;
        for route in routes(&api) {
            let answer = api
                .call_as(&bearer, route.0, &route.1, route.2.clone())
                .await;
            refused(&answer, 403, at, &route);
            assert_eq!(answer.json["name"], "operator_mfa_required");
        }
        let session = api.get("/v1/operator/session").await.expect(200);
        assert_eq!(session["step_up_required"], true);
        assert_eq!(session["verified_until"], Value::Null);
    }
    assert_eq!(api.records().await, 0);
}

#[tokio::test]
async fn staff_who_left_the_allowlist_lose_access() {
    let other = Uuid::new_v4().to_string();
    let api = Api::with_env(&[("FLARE_OPERATOR_USER_IDS", &other)]).await;
    for route in routes(&api).iter().chain(&own_session_routes()) {
        let answer = api.call(route.0, &route.1, route.2.clone()).await;
        refused(&answer, 403, "former staff", route);
    }
    assert_eq!(api.records().await, 0);
}

#[tokio::test]
async fn invalid_requests_change_nothing() {
    let api = Api::new().await;
    for (method, path, body) in routes(&api) {
        let Some(body) = body else { continue };
        let mut extra = body.clone();
        extra["org_id"] = NONE.into();
        for wrong in [extra, json!({}), json!([]), json!("text")] {
            let answer = api.call(method, &path, Some(wrong.clone())).await;
            assert_eq!(answer.status, 400, "{method} {path} {wrong}");
        }
        for field in body.as_object().unwrap().keys() {
            let mut wrong = body.clone();
            wrong[field] = json!({"unexpected": true});
            let answer = api.call(method, &path, Some(wrong)).await;
            assert_eq!(answer.status, 400, "{method} {path} {field}");
        }
        if body.get("reason").is_some() {
            for reason in ["too short", "         x         ", "with\0null character"] {
                let mut wrong = body.clone();
                wrong["reason"] = reason.into();
                let answer = api.call(method, &path, Some(wrong)).await;
                assert_eq!(answer.status, 400, "{method} {path} {reason:?}");
            }
        }
    }
    for (method, path, body) in routes(&api) {
        for id in [api.org(), api.test.domain_id, api.test.key_id] {
            if path.contains(&id.to_string()) {
                let wrong = path.replace(&id.to_string(), "nope");
                let answer = api.call(method, &wrong, body.clone()).await;
                let status = if wrong.starts_with("/v1/") { 400 } else { 422 };
                assert_eq!(answer.status, status, "{method} {wrong}");
            }
        }
    }
    assert_eq!(api.records().await, 0);
    assert_eq!(api.revision().await, 0);
}

#[tokio::test]
async fn unknown_organizations_and_stale_revisions_are_refused() {
    let api = Api::new().await;
    let org = api.org().to_string();
    for (method, path, body) in routes(&api) {
        if path.contains(&org) && !path.ends_with("/audit") {
            let other = path.replace(&org, NONE);
            let answer = api.call(method, &other, body.clone()).await;
            assert_eq!(answer.status, 404, "{method} {other}");
        }
        let Some(mut body) = body else { continue };
        if body.get("expected_revision").is_some() {
            body["expected_revision"] = 7.into();
            let answer = api.call(method, &path, Some(body)).await;
            assert_eq!(answer.status, 409, "{method} {path}");
            assert!(
                answer.json["code"]
                    .as_str()
                    .unwrap()
                    .ends_with("revision_conflict")
            );
        }
    }
    let audit = format!("/v1/operator/sending-policies/{NONE}/audit");
    assert_eq!(api.get(&audit).await.expect(200), json!([]));
    assert_eq!(api.records().await, 0);
}

#[tokio::test]
async fn a_code_opens_the_session_for_fifteen_minutes() {
    let api = Api::new().await;
    api.execute("update sessions set operator_mfa_at = null")
        .await;
    let wrong = api
        .post("/v1/operator/step-up", json!({"code": "wrong"}))
        .await;
    assert_eq!(wrong.status, 403);
    assert_eq!(wrong.json["name"], "invalid_mfa_code");
    for code in ["".to_owned(), "1".repeat(129)] {
        let answer = api
            .post("/v1/operator/step-up", json!({"code": code}))
            .await;
        assert_eq!(answer.status, 400);
    }
    let code = api.code(0);
    let opened = api
        .post("/v1/operator/step-up", json!({"code": code}))
        .await
        .expect(201);
    let session = api.get("/v1/operator/session").await.expect(200);
    assert_eq!(session["step_up_required"], false);
    assert_eq!(session["verified_until"], opened["verified_until"]);
    assert_eq!(
        session["user"],
        json!({"id": api.staff, "name": "Staff", "email": "staff@example.com"})
    );
    let minutes: f64 = api
        .value("select extract(epoch from operator_mfa_at + interval '15 minutes' - now())::float8 / 60 from sessions where operator_mfa_at is not null")
        .await;
    assert!((14.0..=15.0).contains(&minutes));
    let elevated: i64 = api
        .value("select count(*) from sessions where operator_mfa_at is not null")
        .await;
    assert_eq!(elevated, 1);
    let replayed = api
        .post("/v1/operator/step-up", json!({"code": code}))
        .await;
    assert_eq!(replayed.status, 403);
    api.get("/v1/operator/health").await.expect(200);
}

#[tokio::test]
async fn a_recovery_code_works_once() {
    let api = Api::new().await;
    let hash = flare_core::crypto::sha256_hex("recovery-one");
    api.execute(&format!(
        "update users set recovery_hashes = '[\"{hash}\"]' where id = '{}'",
        api.staff
    ))
    .await;
    let body = json!({"code": "recovery-one"});
    api.post("/v1/operator/step-up", body.clone())
        .await
        .expect(201);
    assert_eq!(api.post("/v1/operator/step-up", body).await.status, 403);
}

#[tokio::test]
async fn guessing_codes_is_limited() {
    let api = Api::new().await;
    let bearer = format!("Bearer {}", token(&api.test, api.staff, api.session));
    let guess = || {
        api.call_as(
            &bearer,
            "POST",
            "/v1/operator/step-up",
            Some(json!({"code": "wrong"})),
        )
    };
    for left in (0..5).rev() {
        let answer = guess().await;
        assert_eq!(answer.status, 403);
        assert_eq!(answer.headers["ratelimit-limit"], "5");
        assert_eq!(
            answer.headers["ratelimit-remaining"],
            left.to_string().as_str()
        );
    }
    let stopped = guess().await;
    assert_eq!(stopped.status, 429);
    assert!(stopped.headers.contains_key("retry-after"));
    let answer = api
        .call_as(&bearer, "GET", "/v1/operator/session", None)
        .await;
    assert_eq!(answer.headers["ratelimit-limit"], "30");
    api.execute("update rate_buckets set tokens = 0, full_at = now() + interval '1 hour', updated_at = now() + interval '1 hour'")
        .await;
    let busy = api
        .call_as(&bearer, "GET", "/v1/operator/health", None)
        .await;
    assert_eq!(busy.status, 429);
}

#[tokio::test]
async fn a_session_that_ends_during_the_step_up_stays_closed() {
    let api = Api::new().await;
    api.execute("update sessions set operator_mfa_at = null")
        .await;
    let mut holder = api.test.app.db.begin().await.unwrap();
    sqlx::query("select id from users where id = $1 for update")
        .bind(api.staff)
        .execute(&mut *holder)
        .await
        .unwrap();
    let step_up = api.post("/v1/operator/step-up", json!({"code": api.code(0)}));
    let end = async {
        api.wait_for_blocked().await;
        sqlx::query("update sessions set expires_at = clock_timestamp()")
            .execute(&mut *holder)
            .await
            .unwrap();
        holder.commit().await.unwrap();
    };
    let (answer, ()) = tokio::join!(step_up, end);
    assert_eq!(answer.status, 401);
    let consumed: i64 = api
        .value("select mfa_last_counter from users where name = 'Staff'")
        .await;
    assert_eq!(consumed, -1);
}

#[tokio::test]
async fn a_proof_that_ends_before_the_change_refuses_it() {
    let api = Api::new().await;
    let mut holder = api.test.app.db.begin().await.unwrap();
    sqlx::query("select id from users where id = $1 for update")
        .bind(api.staff)
        .execute(&mut *holder)
        .await
        .unwrap();
    let path = format!("/v1/operator/sending-policies/{}", api.org());
    let body = json!({"reason": REASON, "expected_revision": 0, "state": "suspended"});
    let change = api.patch(&path, body);
    let end = async {
        api.wait_for_blocked().await;
        sqlx::query("update sessions set operator_mfa_at = null")
            .execute(&mut *holder)
            .await
            .unwrap();
        holder.commit().await.unwrap();
    };
    let (answer, ()) = tokio::join!(change, end);
    assert_eq!(answer.status, 403);
    assert_eq!(api.revision().await, 0);
    assert_eq!(api.records().await, 0);
}

#[tokio::test]
async fn a_proof_that_ends_during_any_change_undoes_it() {
    for table in ["audit_logs", "mail_route_audit"] {
        let api = Api::new().await;
        api.execute("insert into suppressions(org_id, address, reason) select id, 'a@example.org', 'manual' from organizations")
            .await;
        let route = api.route("marketing", "relay-news", "9.9.9.9").await;
        api.execute("delete from mail_route_audit").await;
        api.execute("delete from memberships").await;
        api.expire_proof_when(table).await;
        let mut refused = 0;
        for (method, path, body) in routes(&api) {
            let on_route = path.contains("/mail-routes");
            if method == "GET"
                || path.ends_with("/revoke")
                || on_route != (table == "mail_route_audit")
            {
                continue;
            }
            let path = path.replace(NONE, route["id"].as_str().unwrap());
            api.execute("update sessions set operator_mfa_at = now()")
                .await;
            let answer = api.call(method, &path, body).await;
            assert_eq!(answer.status, 403, "{method} {path} {:?}", answer.json);
            refused += 1;
        }
        assert_eq!(refused, if table == "audit_logs" { 6 } else { 2 });
        assert_eq!(api.records().await, 0);
        assert_eq!(api.revision().await, 0);
        let left: Value = api
            .value(
                "select jsonb_build_array((select count(*) from organizations), (select count(*) from invites),
                    (select count(*) from suppressions), (select count(*) from mail_routes where disabled_at is null),
                    (select count(*) from domain_transport_readiness))",
            )
            .await;
        assert_eq!(left, json!([1, 0, 1, 1, 0]));
    }
}

#[tokio::test]
async fn logging_out_ends_only_this_session() {
    let api = Api::new().await;
    let answer = api
        .call("POST", "/v1/operator/logout", None)
        .await
        .expect(201);
    assert_eq!(answer, json!({"success": true}));
    assert_eq!(api.get("/v1/operator/session").await.status, 401);
    let open: i64 = api
        .value("select count(*) from sessions where revoked_at is null")
        .await;
    assert_eq!(open, 1);
}

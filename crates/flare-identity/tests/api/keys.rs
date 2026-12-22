use crate::shared::Api;
use serde_json::{Value, json};

const CREATE: &str = "/api-keys";

async fn created(api: &Api, body: Value) -> Value {
    api.call_as_session("POST", CREATE, Some(body))
        .await
        .expect(201)
}

fn token(key: &Value) -> &str {
    key["token"].as_str().unwrap()
}

fn row<'a>(listed: &'a Value, name: &str) -> &'a Value {
    let mut rows = listed["data"].as_array().unwrap().iter();
    rows.find(|row| row["name"] == name).unwrap()
}

fn names(listed: &Value) -> Vec<&str> {
    let rows = listed["data"].as_array().unwrap().iter();
    let mut names: Vec<&str> = rows.map(|row| row["name"].as_str().unwrap()).collect();
    names.sort_unstable();
    names
}

fn path(key: &Value) -> String {
    format!("/api-keys/{}", key["id"].as_str().unwrap())
}

#[tokio::test]
async fn a_token_is_shown_once_and_works_until_it_is_revoked() {
    let api = Api::new().await;
    let key = created(
        &api,
        json!({"name": "CI", "permission": "sending_access", "domain_id": api.test.domain_id}),
    )
    .await;
    assert!(token(&key).starts_with(key["prefix"].as_str().unwrap()));
    let sender = api
        .call_as(token(&key), "GET", "/audit-logs", None)
        .await
        .expect(401);
    assert_eq!(sender["name"], "restricted_api_key");
    assert!(sender["hint"].as_str().unwrap().contains("`read_only`"));
    api.call_as(token(&key), "GET", "/me", None)
        .await
        .expect(200);
    let listed = api.call_as_session("GET", CREATE, None).await.expect(200);
    let row = listed["data"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == key["id"])
        .unwrap();
    assert_eq!(row["name"], "CI");
    assert!(row.get("token").is_none() && row.get("token_hash").is_none());
    let updated = api
        .call_as_session(
            "PATCH",
            &path(&key),
            Some(json!({"name": "Builds", "rate_limit": 5})),
        )
        .await
        .expect(200);
    assert_eq!(updated["id"], key["id"]);
    let shown = api
        .call_as_session("GET", &path(&key), None)
        .await
        .expect(200);
    assert_eq!(
        (&shown["name"], &shown["rate_limit"]),
        (&json!("Builds"), &json!(5))
    );
    api.call_as_session("DELETE", &path(&key), None)
        .await
        .expect(200);
    api.call_as(token(&key), "GET", "/me", None)
        .await
        .expect(401);
    api.call_as_session("DELETE", &path(&key), None)
        .await
        .expect(404);
}

#[tokio::test]
async fn only_trusted_keys_manage_keys() {
    let api = Api::new().await;
    for (method, path) in [("GET", CREATE), ("POST", CREATE)] {
        let refused = api
            .call(method, path, Some(json!({"name": "x"})))
            .await
            .expect(403);
        assert!(refused["hint"].is_string(), "{refused}");
    }
    let manager = created(&api, json!({"name": "Terraform", "can_manage_keys": true})).await;
    let child = api
        .call_as(
            token(&manager),
            "POST",
            CREATE,
            Some(json!({"name": "App"})),
        )
        .await
        .expect(201);
    let refused = api
        .call_as(
            token(&manager),
            "POST",
            CREATE,
            Some(json!({"name": "Root", "can_manage_keys": true})),
        )
        .await
        .expect(403);
    assert_eq!(refused["name"], "invalid_permission");
    api.call_as(
        token(&manager),
        "POST",
        &format!("{}/rotate", path(&manager)),
        Some(json!({})),
    )
    .await
    .expect(403);
    let stranger = api.stranger().await;
    sqlx::query("update api_keys set can_manage_keys = true where org_id = $1")
        .bind(stranger.tenant.org_id)
        .execute(&api.test.app.db)
        .await
        .unwrap();
    let foreign = api
        .call_as(&stranger.key, "GET", CREATE, None)
        .await
        .expect(200);
    assert_eq!(foreign["data"].as_array().unwrap().len(), 1);
    for (method, path) in [
        ("GET", path(&child)),
        ("DELETE", path(&child)),
        ("POST", format!("{}/rotate", path(&child))),
    ] {
        api.call_as(&stranger.key, method, &path, Some(json!({})))
            .await
            .expect(404);
    }
    for invalid in [
        json!({"name": ""}),
        json!({"name": "x", "permission": "admin"}),
        json!({"name": "x", "rate_limit": 0}),
        json!({"name": "x", "rate_limit": 101}),
        json!({"name": "x", "rate_burst": 10_000}),
        json!({"name": "x", "expires_at": "2020-01-01T00:00:00Z"}),
        json!({"name": "x", "domain_id": api.test.domain_id}),
        json!({"name": "x", "permission": "sending_access", "can_manage_keys": true}),
        json!({"name": "x", "permission": "read_only", "can_manage_keys": true}),
        json!({"name": "x", "allowed_ips": ["example.com"]}),
        json!({"name": "x", "allowed_ips": ["10.0.0.0/33"]}),
    ] {
        let refused = api
            .call_as_session("POST", CREATE, Some(invalid.clone()))
            .await;
        assert_eq!(refused.status.as_u16(), 422, "{invalid}");
    }
    api.call_as_session(
        "POST",
        CREATE,
        Some(json!({"name": "x", "permission": "sending_access", "domain_id": stranger.domain_id})),
    )
    .await
    .expect(404);
}

#[tokio::test]
async fn rotation_overlaps_and_then_the_old_key_expires() {
    let api = Api::new().await;
    let key = created(&api, json!({"name": "App"})).await;
    let rotate = format!("{}/rotate", path(&key));
    let rotated = api
        .call_as_session("POST", &rotate, Some(json!({"overlap": "1h"})))
        .await
        .expect(201);
    assert_eq!(rotated["name"], "App");
    assert_eq!(rotated["previous"]["id"], key["id"]);
    for token in [token(&key), token(&rotated)] {
        api.call_as(token, "GET", "/audit-logs", None)
            .await
            .expect(200);
    }
    let again = api
        .call_as_session("POST", &rotate, Some(json!({})))
        .await
        .expect(409);
    assert_eq!(again["name"], "api_key_already_rotated");
    api.execute("update api_keys set expires_at = now() - interval '1 second' where replaced_by is not null").await;
    api.call_as(token(&key), "GET", "/audit-logs", None)
        .await
        .expect(401);
    api.call_as(token(&rotated), "GET", "/audit-logs", None)
        .await
        .expect(200);
    api.run_job("revoke-expired-keys").await;
    let ended = api
        .call_as_session("GET", &path(&key), None)
        .await
        .expect(200);
    assert_eq!(ended["status"], "expired");
    assert_eq!(ended["replaced_by"], rotated["id"]);
    api.call_as_session("POST", &rotate, Some(json!({})))
        .await
        .expect(404);
    api.call_as_session(
        "POST",
        &format!("{}/rotate", path(&rotated)),
        Some(json!({"overlap": "31 days"})),
    )
    .await
    .expect(422);
}

#[tokio::test]
async fn read_only_keys_read_and_are_told_what_they_miss() {
    let api = Api::new().await;
    let key = created(&api, json!({"name": "Reports", "permission": "read_only"})).await;
    api.call_as(token(&key), "GET", "/audit-logs", None)
        .await
        .expect(200);
    api.call_as(token(&key), "GET", "/v1/environments", None)
        .await
        .expect(200);
    for (method, target) in [
        ("POST", CREATE.to_owned()),
        ("DELETE", path(&key)),
        ("POST", format!("{}/rotate", path(&key))),
    ] {
        let refused = api
            .call_as(token(&key), method, &target, Some(json!({"name": "x"})))
            .await
            .expect(403);
        assert_eq!(refused["name"], "invalid_permission");
        let message = refused["message"].as_str().unwrap();
        assert!(
            message.contains("`read_only`") && message.contains("`full_access`"),
            "{message}"
        );
    }
    let rotated = api
        .call_as_session("POST", &format!("{}/rotate", path(&key)), Some(json!({})))
        .await
        .expect(201);
    assert_eq!(rotated["permission"], "read_only");
    api.call_as(token(&rotated), "GET", "/audit-logs", None)
        .await
        .expect(200);
    let stored: i64 = api
        .value("select count(*) from api_keys where permission = 'read_only' and token_hash not like 'restricted:%'")
        .await;
    assert_eq!(stored, 0);
}

async fn status_from(api: &Api, key: &Value, address: &str) -> u16 {
    use axum::{body::Body, extract::ConnectInfo, http::Request};
    use tower::ServiceExt;
    let mut request = Request::get("/audit-logs")
        .header("authorization", format!("Bearer {}", token(key)))
        .body(Body::empty())
        .unwrap();
    let peer = std::net::SocketAddr::new(address.parse().unwrap(), 1);
    request.extensions_mut().insert(ConnectInfo(peer));
    let response = api.router.clone().oneshot(request).await.unwrap();
    response.status().as_u16()
}

#[tokio::test]
async fn an_allowlist_limits_where_a_key_works() {
    let api = Api::new().await;
    let key = created(
        &api,
        json!({"name": "Server", "allowed_ips": ["203.0.113.9", "2001:db8::/32", "10.1.2.3/8", "203.0.113.9/32"]}),
    )
    .await;
    assert_eq!(
        key["allowed_ips"],
        json!(["10.0.0.0/8", "203.0.113.9", "2001:db8::/32"])
    );
    for address in [
        "203.0.113.9",
        "::ffff:203.0.113.9",
        "2001:db8::7",
        "10.9.9.9",
    ] {
        assert_eq!(status_from(&api, &key, address).await, 200, "{address}");
    }
    let used: String = api
        .value(&format!(
            "select last_used_ip from api_keys where id = '{}'",
            key["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(used, "203.0.113.9");
    assert_eq!(status_from(&api, &key, "203.0.113.10").await, 403);
    let unknown = api
        .call_as(token(&key), "GET", "/audit-logs", None)
        .await
        .expect(403);
    assert_eq!(unknown["name"], "ip_not_allowed");
    api.call_as_session("PATCH", &path(&key), Some(json!({"allowed_ips": []})))
        .await
        .expect(200);
    assert_eq!(status_from(&api, &key, "203.0.113.10").await, 200);
    api.call_as_session(
        "PATCH",
        &path(&key),
        Some(json!({"allowed_ips": ["198.51.100.1"]})),
    )
    .await
    .expect(200);
    assert_eq!(status_from(&api, &key, "203.0.113.10").await, 403);
    let hash: String = api
        .value("select token_hash from api_keys where name = 'Server'")
        .await;
    assert!(hash.starts_with("restricted:") && !hash[11..].contains("restricted:"));
}

#[tokio::test]
async fn usage_counts_requests_and_shows_the_last_error() {
    let api = Api::new().await;
    let key = created(&api, json!({"name": "App"})).await;
    let id = key["id"].as_str().unwrap();
    let target = format!("{}/usage", path(&key));
    let unused = api.call_as_session("GET", &target, None).await.expect(200);
    assert_eq!(
        (&unused["requests"], &unused["last_error"]),
        (&json!(0), &Value::Null)
    );
    for (status, minutes) in [(200, 3), (422, 2), (404, 1)] {
        api.execute(&format!(
            "insert into request_logs(id, org_id, environment_id, key_id, method, path, status, latency_ms, request_body, response_body, created_at)
             values (gen_random_uuid(), '{}', '{}', '{id}', 'GET', '/emails/{status}', {status}, 1, '{{}}',
                '{{\"name\": \"n{status}\", \"message\": \"m{status}\"}}', now() - interval '{minutes} minutes')",
            api.test.org_id, api.test.development
        ))
        .await;
    }
    let used = api.call_as_session("GET", &target, None).await.expect(200);
    assert_eq!((&used["requests"], &used["errors"]), (&json!(3), &json!(2)));
    assert_eq!(used["last_error"]["status"], 404);
    assert_eq!(used["last_error"]["message"], "m404");
    assert_eq!(unused["by_endpoint"], json!([]));
    assert_eq!(
        used["by_endpoint"][1],
        json!({"method": "GET", "endpoint": "/emails/404", "requests": 1, "errors": 1})
    );
    api.call("GET", &target, None).await.expect(403);
    let stranger = api.stranger().await;
    api.execute("update api_keys set can_manage_keys = true where name = 'test'")
        .await;
    api.call_as(&stranger.key, "GET", &target, None)
        .await
        .expect(404);
}

#[tokio::test]
async fn the_dashboard_routes_keep_their_shape_and_their_rules() {
    let api = Api::new().await;
    let route = "/v1/api-keys";
    let key = api
        .call_as_session(
            "POST",
            route,
            Some(json!({"name": " CI ", "permission": "sending_access", "domain_id": api.test.domain_id})),
        )
        .await
        .expect(201);
    let mut fields: Vec<&String> = key.as_object().unwrap().keys().collect();
    fields.sort();
    assert_eq!(
        fields,
        [
            "allow_publish",
            "created_at",
            "domain_id",
            "id",
            "name",
            "permission",
            "prefix",
            "rate_burst",
            "rate_limit",
            "token"
        ]
    );
    assert_eq!(key["name"], "CI");
    let target = format!("{route}/{}", key["id"].as_str().unwrap());
    for _ in 0..2 {
        let revoked = api
            .call_as_session("DELETE", &target, None)
            .await
            .expect(200);
        assert_eq!(revoked, json!({"id": key["id"], "revoked": true}));
    }
    let listed = api.call_as_session("GET", route, None).await.expect(200);
    let row = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == key["id"])
        .unwrap();
    assert!(row["revoked_at"].is_string() && row.get("token").is_none());
    let stranger = api.stranger().await;
    for invalid in [
        json!({"name": "x"}),
        json!({"name": " ", "permission": "full_access"}),
        json!({"name": "x", "permission": "read_only"}),
        json!({"name": "x", "permission": "full_access", "extra": 1}),
        json!({"name": "x", "permission": "full_access", "domain_id": api.test.domain_id}),
        json!({"name": "x", "permission": "sending_access", "domain_id": stranger.domain_id}),
        json!({"name": "x", "permission": "full_access", "rate_limit": 0}),
    ] {
        api.call_as_session("POST", route, Some(invalid))
            .await
            .expect(400);
    }
    api.call_as_session("DELETE", &format!("{route}/{}", uuid::Uuid::new_v4()), None)
        .await
        .expect(404);
    api.call_as_session("DELETE", &format!("{route}/nope"), None)
        .await
        .expect(400);
    let full = json!({"name": "x", "permission": "full_access"});
    for (method, body) in [("GET", None), ("POST", Some(full.clone()))] {
        api.call(method, route, body.clone()).await.expect(403);
        let viewer = api.as_role("viewer").await;
        api.call_in(&viewer, method, route, body, &[])
            .await
            .expect(403);
    }
    let publisher = json!({"name": "x", "permission": "full_access", "allow_publish": true});
    let developer = api.as_role("developer").await;
    api.call_in(&developer, "POST", route, Some(full), &[])
        .await
        .expect(201);
    api.call_in(&developer, "POST", route, Some(publisher.clone()), &[])
        .await
        .expect(403);
    api.call_as_session("POST", route, Some(publisher))
        .await
        .expect(201);
    api.call_as_session(
        "POST",
        route,
        Some(json!({"name": "x", "permission": "sending_access", "allow_publish": true})),
    )
    .await
    .expect(403);
}

#[tokio::test]
async fn a_restricted_key_cannot_give_away_more_than_it_has() {
    let api = Api::new().await;
    let soon = chrono::Utc::now() + chrono::Duration::hours(2);
    let sooner = chrono::Utc::now() + chrono::Duration::hours(1);
    let open = created(&api, json!({"name": "Open"})).await;
    let brief = created(
        &api,
        json!({"name": "Brief", "can_manage_keys": true, "expires_at": soon}),
    )
    .await;
    let as_brief = async |method: &str, path: &str, body: Value| {
        api.call_as(token(&brief), method, path, Some(body)).await
    };
    let rotate = format!("{}/rotate", path(&open));
    let forever = as_brief("POST", CREATE, json!({"name": "Forever"}))
        .await
        .expect(403);
    assert!(forever["hint"].as_str().unwrap().contains("`expires_at`"));
    as_brief("POST", &rotate, json!({})).await.expect(403);
    as_brief(
        "POST",
        CREATE,
        json!({"name": "Child", "expires_at": sooner}),
    )
    .await
    .expect(201);

    api.execute("update api_keys set expires_at = null, allowed_ips = '{10.0.0.0/8}', token_hash = 'restricted:' || token_hash where name = 'Brief'")
        .await;
    let from_inside = async |method: &str, path: &str, body: Value| {
        use axum::{body::Body, extract::ConnectInfo, http::Request};
        use tower::ServiceExt;
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("authorization", format!("Bearer {}", token(&brief)))
            .body(Body::from(body.to_string()))
            .unwrap();
        let peer = std::net::SocketAddr::new("10.0.0.7".parse().unwrap(), 1);
        request.extensions_mut().insert(ConnectInfo(peer));
        let response = api.router.clone().oneshot(request).await.unwrap();
        response.status().as_u16()
    };
    for (method, path, body, status) in [
        ("POST", CREATE, json!({"name": "Anywhere"}), 403),
        (
            "POST",
            CREATE,
            json!({"name": "Wider", "allowed_ips": ["10.0.0.0/7"]}),
            403,
        ),
        (
            "POST",
            CREATE,
            json!({"name": "Inside", "allowed_ips": ["10.1.0.0/16"]}),
            201,
        ),
        ("POST", rotate.as_str(), json!({}), 403),
        (
            "PATCH",
            path(&brief).as_str(),
            json!({"allowed_ips": []}),
            403,
        ),
        (
            "PATCH",
            path(&brief).as_str(),
            json!({"name": "Renamed"}),
            200,
        ),
    ] {
        assert_eq!(
            from_inside(method, path, body.clone()).await,
            status,
            "{method} {body}"
        );
    }
}

#[tokio::test]
async fn rotating_does_not_hand_out_the_right_to_publish() {
    let api = Api::new().await;
    let key = api
        .call_as_session(
            "POST",
            "/v1/api-keys",
            Some(json!({"name": "Release", "permission": "full_access", "allow_publish": true})),
        )
        .await
        .expect(201);
    let rotate = format!("{}/rotate", path(&key));
    let developer = api.as_role("developer").await;
    api.call_in(&developer, "POST", &rotate, Some(json!({})), &[])
        .await
        .expect(403);
    api.call_as_session("POST", &rotate, Some(json!({})))
        .await
        .expect(201);
    let publishers: i64 = api
        .value("select count(*) from api_keys where allow_publish")
        .await;
    assert_eq!(publishers, 2);
}

#[tokio::test]
async fn a_key_that_can_publish_also_takes_an_end_and_an_allowlist() {
    let api = Api::new().await;
    let end = "2099-01-02T03:04:05Z";
    let body = json!({"name": "Release", "allow_publish": true, "expires_at": end, "allowed_ips": ["10.0.0.0/8"]});
    let key = created(&api, body.clone()).await;
    let shown = api
        .call_as_session("GET", &path(&key), None)
        .await
        .expect(200);
    let listed = api.call_as_session("GET", CREATE, None).await.expect(200);
    for row in [&key, &shown, row(&listed, "Release")] {
        assert_eq!(
            (
                &row["allow_publish"],
                &row["expires_at"],
                &row["allowed_ips"]
            ),
            (&json!(true), &json!(end), &json!(["10.0.0.0/8"]))
        );
    }
    assert_eq!(row(&listed, "test")["allow_publish"], false);
    for permission in ["sending_access", "read_only"] {
        let body = json!({"name": "x", "permission": permission, "allow_publish": true});
        api.call_as_session("POST", CREATE, Some(body))
            .await
            .expect(422);
    }
    let developer = api.as_role("developer").await;
    api.call_in(&developer, "POST", CREATE, Some(body.clone()), &[])
        .await
        .expect(403);
    api.call_in(&developer, "POST", CREATE, Some(json!({"name": "x"})), &[])
        .await
        .expect(201);
    let manager = created(&api, json!({"name": "Terraform", "can_manage_keys": true})).await;
    api.call_as(token(&manager), "POST", CREATE, Some(body))
        .await
        .expect(403);
    let publishers: i64 = api
        .value("select count(*) from api_keys where allow_publish")
        .await;
    assert_eq!(publishers, 1);
}

#[tokio::test]
async fn a_misspelled_field_is_named_and_changes_nothing() {
    let api = Api::new().await;
    let key = created(&api, json!({"name": "App"})).await;
    for (method, target, exists) in [
        ("POST", CREATE.to_owned(), "`allow_publish`"),
        ("PATCH", path(&key), "`rate_limit`"),
    ] {
        let body = json!({"name": "Typo", "allowed_ip": ["10.0.0.1"]});
        let refused = api
            .call_as_session(method, &target, Some(body))
            .await
            .expect(422);
        let message = refused["message"].as_str().unwrap();
        for part in ["`allowed_ip`", "`allowed_ips`", exists] {
            assert!(message.contains(part), "{method}: {message}");
        }
    }
    let typos: i64 = api
        .value("select count(*) from api_keys where name = 'Typo'")
        .await;
    assert_eq!(typos, 0);
}

#[tokio::test]
async fn old_keys_say_whether_they_were_revoked_or_expired() {
    let api = Api::new().await;
    for name in ["Kept", "Revoked", "Rotated", "Lapsed", "Swept"] {
        created(&api, json!({"name": name})).await;
    }
    let listed = api.call_as_session("GET", CREATE, None).await.expect(200);
    api.call_as_session("DELETE", &path(row(&listed, "Revoked")), None)
        .await
        .expect(200);
    let rotated = path(row(&listed, "Rotated"));
    let next = api
        .call_as_session(
            "POST",
            &format!("{rotated}/rotate"),
            Some(json!({"overlap": "1 hour"})),
        )
        .await
        .expect(201);
    api.execute("update api_keys set expires_at = '2026-01-02T00:00:00Z' where name = 'Swept'")
        .await;
    api.run_job("revoke-expired-keys").await;
    api.execute("update api_keys set expires_at = '2026-01-03T00:00:00Z' where name = 'Lapsed'")
        .await;
    api.execute("update api_keys set expires_at = '2026-01-04T00:00:00Z' where name = 'Rotated' and replaced_by is not null")
        .await;

    let active = api.call_as_session("GET", CREATE, None).await.expect(200);
    assert_eq!(names(&active), ["Kept", "Rotated", "test"]);
    for row in active["data"].as_array().unwrap() {
        assert_eq!(
            (&row["status"], &row["revoked_at"], &row["replaced_by"]),
            (&json!("active"), &Value::Null, &Value::Null)
        );
    }
    let explicit = api
        .call_as_session("GET", "/api-keys?status=active", None)
        .await
        .expect(200);
    assert_eq!(explicit, active);
    let old = api
        .call_as_session("GET", "/api-keys?status=revoked", None)
        .await
        .expect(200);
    assert_eq!(names(&old), ["Lapsed", "Revoked", "Rotated", "Swept"]);
    assert_eq!(row(&old, "Revoked")["status"], "revoked");
    assert!(row(&old, "Revoked")["revoked_at"].is_string());
    for (name, end) in [
        ("Swept", "2026-01-02T00:00:00Z"),
        ("Lapsed", "2026-01-03T00:00:00Z"),
        ("Rotated", "2026-01-04T00:00:00Z"),
    ] {
        let row = row(&old, name);
        assert_eq!(
            (&row["status"], &row["revoked_at"]),
            (&json!("expired"), &json!(end)),
            "{name}"
        );
    }
    assert_eq!(row(&old, "Rotated")["replaced_by"], next["id"]);
    assert!(!old.to_string().contains("token"), "{old}");
    let all = api
        .call_as_session("GET", "/api-keys?status=all", None)
        .await
        .expect(200);
    assert_eq!(all["data"].as_array().unwrap().len(), 7);
    let first = api
        .call_as_session("GET", "/api-keys?status=all&limit=2", None)
        .await
        .expect(200);
    assert_eq!(first["has_more"], true);
    api.call_as_session("GET", "/api-keys?status=gone", None)
        .await
        .expect(422);

    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "GET", "/api-keys?status=revoked", None, &[])
        .await
        .expect(403);
    let stranger = api.stranger().await;
    api.execute("update api_keys set can_manage_keys = true where revoked_at is null and permission = 'full_access'")
        .await;
    let foreign = api
        .call_as(&stranger.key, "GET", "/api-keys?status=all", None)
        .await
        .expect(200);
    assert_eq!(foreign["data"].as_array().unwrap().len(), 1);
}

#[tokio::test]
async fn an_ended_key_can_be_read_but_not_changed() {
    let api = Api::new().await;
    for name in ["Revoked", "Lapsed"] {
        created(&api, json!({"name": name})).await;
    }
    let listed = api.call_as_session("GET", CREATE, None).await.expect(200);
    let (revoked, lapsed) = (path(row(&listed, "Revoked")), path(row(&listed, "Lapsed")));
    api.call_as_session("DELETE", &revoked, None)
        .await
        .expect(200);
    api.execute("update api_keys set expires_at = '2026-01-03T00:00:00Z' where name = 'Lapsed'")
        .await;
    api.execute(
        "insert into request_logs(id, org_id, environment_id, key_id, method, path, status, latency_ms, request_body, response_body)
         select gen_random_uuid(), org_id, environment_id, id, 'POST', '/emails', 403, 1, '{}', '{\"message\": \"Not allowed.\"}'
         from api_keys where name in ('Revoked', 'Lapsed')",
    )
    .await;
    let all = api
        .call_as_session("GET", "/api-keys?status=all", None)
        .await
        .expect(200);
    for (name, path, status) in [
        ("Revoked", &revoked, "revoked"),
        ("Lapsed", &lapsed, "expired"),
    ] {
        let mut found = api.call_as_session("GET", path, None).await.expect(200);
        assert_eq!(found["status"], status);
        assert!(found["revoked_at"].is_string());
        assert_eq!(found["object"], "api_key");
        found.as_object_mut().unwrap().remove("object");
        assert_eq!(&found, row(&all, name));
        let used = format!("{path}/usage");
        let usage = api.call_as_session("GET", &used, None).await.expect(200);
        assert_eq!(
            (
                &usage["name"],
                &usage["requests"],
                &usage["last_error"]["message"]
            ),
            (&json!(name), &json!(1), &json!("Not allowed."))
        );
        let rotate = format!("{path}/rotate");
        for (method, path, body) in [
            ("PATCH", path, Some(json!({"name": "Back"}))),
            ("POST", &rotate, Some(json!({}))),
            ("DELETE", path, None),
        ] {
            api.call_as_session(method, path, body).await.expect(404);
        }
    }
    let viewer = api.as_role("viewer").await;
    api.call_in(&viewer, "GET", &revoked, None, &[])
        .await
        .expect(403);
    let stranger = api.stranger().await;
    api.execute("update api_keys set can_manage_keys = true where revoked_at is null and permission = 'full_access'")
        .await;
    for path in [&revoked, &format!("{lapsed}/usage")] {
        api.call_as(&stranger.key, "GET", path, None)
            .await
            .expect(404);
    }
    api.call_as_session("GET", "/api-keys/mine", None)
        .await
        .expect(422);
}

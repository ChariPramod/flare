use crate::{proxy::upstream, support::Running};
use flare_core::testing::TestApp;
use reqwest::{Client, Method, Response};
use serde_json::{Value, json};
use uuid::Uuid;

const REASON: &str = "Checked with the customer";

struct Staffed {
    server: Running,
    staff: Uuid,
    token: String,
}

impl Staffed {
    async fn start() -> Self {
        let upstream = upstream().await;
        let staff = Uuid::new_v4();
        let allowed = staff.to_string();
        let mut server = Running::start(&[
            ("FLARE_OPERATOR_USER_IDS", &allowed),
            ("FLARE_UPSTREAM_URL", &upstream),
        ])
        .await;
        let token = sign_in(&mut server.test, staff).await;
        Self {
            server,
            staff,
            token,
        }
    }

    async fn call(&self, method: Method, path: &str, body: Option<Value>) -> Response {
        let request = Client::new()
            .request(method, self.server.url(path))
            .header("x-org-id", self.server.test.org_id.to_string())
            .header("x-environment-id", self.server.test.development.to_string())
            .bearer_auth(&self.token);
        let request = match body {
            Some(body) => request
                .header("content-type", "application/json")
                .body(body.to_string()),
            None => request,
        };
        request.send().await.unwrap()
    }
}

async fn sign_in(test: &mut TestApp, staff: Uuid) -> String {
    let secret = flare_identity::totp::new_secret();
    let sealed = test
        .app
        .cipher
        .encrypt(&secret, &format!("mfa:{staff}"))
        .unwrap();
    sqlx::query(
        "insert into users(id, email, name, mfa_secret) values ($1, 'staff@example.com', 'Staff', $2)",
    )
    .bind(staff)
    .bind(sealed)
    .execute(&test.app.db)
    .await
    .unwrap();
    test.session_id = sqlx::query_scalar(
        "insert into sessions(user_id, expires_at, operator_mfa_at)
         values ($1, now() + interval '1 day', now()) returning id",
    )
    .bind(staff)
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    test.user_id = staff;
    test.session_token()
}

#[tokio::test]
async fn operator_requests_are_logged_once_without_secrets() {
    let staffed = Staffed::start().await;
    let body = json!({"name": "New", "owner_email": "new@example.org"});
    let made = staffed
        .call(Method::POST, "/v1/operator/organizations", Some(body))
        .await;
    assert_eq!(made.status(), 201);
    let made: Value = made.json().await.unwrap();
    let link = made["invite"]["accept_url"].as_str().unwrap().to_owned();
    let secret = link.split_once("token=").unwrap().1.to_owned();
    let refused = staffed
        .call(
            Method::POST,
            "/v1/operator/step-up",
            Some(json!({"code": "recovery-code-value"})),
        )
        .await;
    assert_eq!(refused.status(), 403);
    let listed = staffed
        .call(Method::GET, "/operator/organizations", None)
        .await;
    assert_eq!(listed.status(), 200);
    let app = &staffed.server.test.app;
    flare_observe::flush_request_logs(app).await;
    let rows: Vec<(String, Option<String>, Option<Uuid>, String)> = sqlx::query_as(
        "select path, actor_id, org_id, coalesce(request_body::text, '') || coalesce(response_body::text, '')
         from request_logs where path like '%/operator/%' order by created_at",
    )
    .fetch_all(&app.db)
    .await
    .unwrap();
    assert_eq!(rows.len(), 3);
    for (path, actor, org, text) in rows {
        assert_eq!(actor, Some(staffed.staff.to_string()), "{path}");
        assert_eq!(org, None, "{path}");
        assert!(!text.contains(&secret), "{path} {text}");
        assert!(!text.contains("recovery-code-value"), "{path} {text}");
    }
    staffed.server.stop().await;
}

#[tokio::test]
async fn organization_headers_never_choose_a_tenant() {
    let staffed = Staffed::start().await;
    let own = staffed.call(Method::GET, "/v1/environments", None).await;
    assert_eq!(own.status(), 403, "staff are not members");
    let test = &staffed.server.test;
    let path = format!("/v1/operator/sending-policies/{}", Uuid::new_v4());
    let body = json!({"reason": REASON, "expected_revision": 0, "state": "suspended"});
    let answer = staffed.call(Method::PATCH, &path, Some(body)).await;
    assert_eq!(answer.status(), 404);
    let state: String = sqlx::query_scalar("select state from sending_policies where org_id = $1")
        .bind(test.org_id)
        .fetch_one(&test.app.db)
        .await
        .unwrap();
    assert_eq!(state, "approved");
    staffed.server.stop().await;
}

#[tokio::test]
async fn operator_paths_never_leave_this_server() {
    let staffed = Staffed::start().await;
    for path in [
        "/v1/operator/unknown",
        "/v1/OPERATOR/session",
        "/v1/Operator/step-up",
    ] {
        let answer = staffed.call(Method::GET, path, None).await;
        assert_eq!(answer.status(), 404, "{path}");
    }
    staffed.server.stop().await;
}

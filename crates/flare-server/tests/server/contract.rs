use crate::{
    journey::receiver,
    reference::{description, documented},
    support::Running,
};
use flare_core::auth::Tenant;
use flare_identity::{password, totp};
use jsonschema::Validator;
use reqwest::{Client, Method};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    time::{Duration, SystemTime},
};
use uuid::Uuid;

const NOT_CALLED: &[&str] = &[
    "GET /inbox/stream",
    "GET /internal/metrics",
    "GET /stream",
    "GET /t/{token}",
];
const JSON: &str = "application/json";
const FORM: &str = "application/x-www-form-urlencoded";

struct Api {
    server: Running,
    http: Client,
    inbox_token: String,
    description: Value,
    called: BTreeSet<String>,
    problems: Vec<String>,
}

fn strict(value: &mut Value) {
    if let Value::Object(schema) = value {
        if schema.get("type").is_some_and(|kind| kind == "object")
            && schema.contains_key("properties")
        {
            schema.insert("additionalProperties".into(), false.into());
        }
        schema.values_mut().for_each(strict);
    } else if let Value::Array(items) = value {
        items.iter_mut().for_each(strict);
    }
}

fn validator(description: &Value, schema: &Value) -> Validator {
    let mut schema = schema.clone();
    schema["components"] = description["components"].clone();
    jsonschema::options()
        .should_validate_formats(true)
        .build(&schema)
        .unwrap()
}

fn mismatch(description: &Value, schema: &Value, body: &Value, what: &str) -> Option<String> {
    let errors: Vec<_> = validator(description, schema)
        .iter_errors(body)
        .map(|error| format!("{}: {error}", error.instance_path()))
        .collect();
    (!errors.is_empty()).then(|| format!("{what}\n{errors:#?}\n{body:#}"))
}

fn id(body: &Value) -> String {
    body["id"].as_str().unwrap().to_owned()
}

fn last_segment(url: &Value) -> String {
    url.as_str().unwrap().rsplit('/').next().unwrap().to_owned()
}

impl Api {
    async fn start(settings: &[(&str, &str)]) -> Self {
        let mut description = description();
        strict(&mut description);
        Self {
            server: Running::start(settings).await,
            http: Client::new(),
            inbox_token: String::new(),
            description,
            called: BTreeSet::new(),
            problems: Vec::new(),
        }
    }

    async fn get(&mut self, route: &str, params: &[&str]) -> Value {
        self.call(&format!("GET {route}"), params, Value::Null)
            .await
    }

    async fn call(&mut self, route: &str, params: &[&str], body: Value) -> Value {
        let sent = if body.is_null() {
            String::new()
        } else {
            body.to_string()
        };
        let (path, method) = self.operation(route);
        let expected = &self.description["paths"][&path][&method]["requestBody"];
        if body.is_null() {
            assert_ne!(expected["required"], true, "{route} needs a body");
        } else {
            let schema = &expected["content"][JSON]["schema"];
            assert!(
                !schema.is_null(),
                "{route} has a body that is not described"
            );
            let what = format!("{route} was sent");
            self.problems
                .extend(mismatch(&self.description, schema, &body, &what));
        }
        self.send(route, params, JSON, sent).await
    }

    fn operation(&self, route: &str) -> (String, String) {
        let (method, target) = route.split_once(' ').unwrap();
        let path = target.split('?').next().unwrap();
        (path.to_owned(), method.to_lowercase())
    }

    async fn send(&mut self, route: &str, params: &[&str], kind: &str, body: String) -> Value {
        let (path, method) = self.operation(route);
        let operation = self.description["paths"][&path][&method].clone();
        assert!(operation.is_object(), "{route} is not described");
        let mut url = self.server.url(route.split_once(' ').unwrap().1);
        for param in params {
            let (before, rest) = url.split_once('{').unwrap();
            let (_, after) = rest.split_once('}').unwrap();
            url = format!("{before}{param}{after}");
        }
        assert!(!url.contains('{'), "{route} needs more parameters");
        self.check_query(&operation, &url, route);
        let mut request = self
            .http
            .request(method.to_uppercase().parse::<Method>().unwrap(), &url);
        let test = &self.server.test;
        if operation["security"].is_null() {
            request = request.bearer_auth(&test.key);
        } else if operation["security"][0]["session"].is_array() {
            request = request
                .bearer_auth(test.session_token())
                .header("x-org-id", test.org_id.to_string())
                .header("x-environment-id", test.development.to_string());
        } else if operation["security"][0]["inbox"].is_array() {
            request = request.bearer_auth(&self.inbox_token);
        }
        let parameters = operation["parameters"].as_array().into_iter().flatten();
        if parameters
            .filter(|parameter| parameter["required"] == true)
            .any(|parameter| parameter["name"] == "idempotency-key")
        {
            request = request.header("idempotency-key", Uuid::new_v4().to_string());
        }
        if !body.is_empty() {
            let described = &operation["requestBody"]["content"];
            let media = kind.split(';').next().unwrap();
            assert!(
                described[media].is_object(),
                "{route} does not take {media}"
            );
            request = request.header("content-type", kind).body(body);
        }
        let response = request.send().await.unwrap();
        self.called
            .insert(format!("{} {path}", method.to_uppercase()));
        let status = response.status();
        let media = response
            .headers()
            .get("content-type")
            .map_or(String::new(), |value| {
                let value = value.to_str().unwrap();
                value.split(';').next().unwrap().to_owned()
            });
        let text = response.text().await.unwrap();
        let answer = &operation["responses"][status.as_str()];
        assert!(answer.is_object(), "{route} answered {status}: {text}");
        let schema = &answer["content"][&media]["schema"];
        if media != JSON {
            let binary = answer["content"]["application/octet-stream"].is_object();
            assert!(binary || schema.is_object(), "{route} answered as {media}");
            return text.into();
        }
        let body: Value = serde_json::from_str(&text).unwrap();
        let what = format!("{route} answered {status}");
        self.problems
            .extend(mismatch(&self.description, schema, &body, &what));
        body
    }

    fn check_query(&self, operation: &Value, url: &str, route: &str) {
        let Some((_, query)) = url.split_once('?') else {
            return;
        };
        let parameters = operation["parameters"].as_array().unwrap();
        for name in query.split('&').map(|pair| pair.split('=').next().unwrap()) {
            let known = parameters.iter().any(|parameter| {
                let shared = parameter["$ref"]
                    .as_str()
                    .map(|path| path.trim_start_matches('#'));
                let parameter = shared
                    .and_then(|path| self.description.pointer(path))
                    .unwrap_or(parameter);
                parameter["name"] == name
            });
            assert!(known, "{route} does not describe `{name}`");
        }
    }

    async fn until(
        &mut self,
        route: &str,
        params: &[&str],
        done: impl Fn(&Value) -> bool,
    ) -> Value {
        for _ in 0..200 {
            let body = self.get(route, params).await;
            if done(&body) {
                return body;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("{route} did not reach the expected state");
    }
}

#[test]
fn every_example_fits_its_schema() {
    let mut description = description();
    strict(&mut description);
    let mut examples = 0;
    for (path, methods) in description["paths"].as_object().unwrap() {
        for (method, operation) in methods.as_object().unwrap() {
            let bodies = [
                &operation["requestBody"]["content"][JSON],
                &operation["responses"]["200"]["content"][JSON],
            ];
            for body in bodies {
                if !body["example"].is_null() {
                    let what = format!("{method} {path}");
                    let problem = mismatch(&description, &body["schema"], &body["example"], &what);
                    assert_eq!(problem, None);
                    examples += 1;
                }
            }
        }
    }
    assert!(examples > 20);
}

#[tokio::test]
async fn every_operation_works_as_described() {
    let (origin, hooks) = receiver().await;
    let staff = Uuid::new_v4();
    let mut api = Api::start(&[
        ("WEBHOOK_ALLOWED_ORIGINS", &origin),
        ("FLARE_OPERATOR_USER_IDS", &staff.to_string()),
    ])
    .await;
    sqlx::query("update api_keys set can_manage_keys = true")
        .execute(&api.server.test.app.db)
        .await
        .unwrap();
    let hook = webhooks(&mut api, &format!("{origin}/hook")).await;
    emails(&mut api).await;
    domains(&mut api).await;
    keys_suppressions_and_settings(&mut api).await;
    account(&mut api).await;
    let template = templates(&mut api).await;
    contacts(&mut api).await;
    broadcasts(&mut api).await;
    automations(&mut api, &template).await;
    every_step(&mut api, &template).await;
    receiving(&mut api).await;
    inboxes(&mut api).await;
    notifications(&mut api).await;
    content(&mut api).await;
    reports(&mut api).await;
    webhook_events(&mut api, &hook).await;
    for route in [
        "/health",
        "/livez",
        "/ready",
        "/readyz",
        "/openapi.json",
        "/reference",
    ] {
        api.get(route, &[]).await;
    }
    api.call("DELETE /test-inbox", &[], Value::Null).await;
    operators(&mut api, staff).await;
    let called = std::mem::take(&mut api.called);
    let left: Vec<_> = documented(&api.description)
        .into_iter()
        .filter(|route| !called.contains(route) && !NOT_CALLED.contains(&route.as_str()))
        .collect();
    assert!(api.problems.is_empty(), "{}", api.problems.join("\n"));
    assert!(left.is_empty(), "not called: {left:#?}");
    drop(hooks);
    api.server.stop().await;
}

async fn operators(api: &mut Api, staff: Uuid) {
    let db = api.server.test.app.db.clone();
    let org = api.server.test.org_id.to_string();
    let session: Uuid = sqlx::query_scalar(
        "with staff as (insert into users(id, email, name, mfa_secret)
            values ($1, 'staff@example.com', 'Staff', 'x') returning id)
         insert into sessions(user_id, expires_at, operator_mfa_at)
         select id, now() + interval '1 hour', now() from staff returning id",
    )
    .bind(staff)
    .fetch_one(&db)
    .await
    .unwrap();
    let route: Uuid = sqlx::query_scalar(
        "with route as (insert into mail_routes(id, revision, name, traffic_class, trust_tier,
                transport_instances, instance_snapshot, verified_at, created_by)
            values (gen_random_uuid(), 1, 'Main', 'transactional', 'customer', '[]', '[]', now(), 'test')
            returning id)
         update sending_policies set route_bindings = jsonb_build_object('transactional',
            jsonb_build_object('id', route.id, 'revision', 1)) from route returning route.id",
    )
    .fetch_one(&db)
    .await
    .unwrap();
    (api.server.test.user_id, api.server.test.session_id) = (staff, session);
    let path = "/operator/organizations?search=a&sort=bounce_rate&order=desc&limit=5";
    let found = api.get(path, &[]).await;
    assert_ne!(found["total"], 0);
    let keys = api
        .get("/operator/organizations/{id}/api-keys?limit=50", &[&org])
        .await;
    assert_ne!(keys["data"], json!([]));
    let path = "/operator/mail-routes/{id}/{revision}/organizations";
    let used = api.get(path, &[&route.to_string(), "1"]).await;
    assert_ne!(used["data"], json!([]));
}

async fn webhooks(api: &mut Api, url: &str) -> String {
    let kinds = api.description["components"]["schemas"]["EventType"]["enum"].clone();
    let known = api.get("/webhooks/event-types", &[]).await;
    let known: Vec<&Value> = known["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|event| &event["type"])
        .collect();
    assert_eq!(json!(known), kinds);
    let body = json!({"endpoint": url, "events": kinds, "name": "All", "tags": {"team": "a"},
        "headers": {"X-Team": "mail"}});
    let hook = api.call("POST /webhooks", &[], body).await;
    assert_eq!(hook["warnings"], Value::Null);
    let hook = id(&hook);
    api.get("/webhooks?limit=5", &[]).await;
    api.get("/webhooks/{id}", &[&hook]).await;
    api.call(
        "PATCH /webhooks/{id}",
        &[&hook],
        json!({"tags": {}, "status": "enabled", "headers": {"X-Team": "growth"}}),
    )
    .await;
    api.call("POST /webhooks/{id}/resume", &[&hook], json!({}))
        .await;
    api.call(
        "POST /webhooks/{id}/signing-secret/rotate",
        &[&hook],
        Value::Null,
    )
    .await;
    for kind in kinds.as_array().unwrap() {
        let test = api
            .call("POST /webhooks/{id}/test", &[&hook], json!({"type": kind}))
            .await;
        assert_eq!(test["delivered"], true);
    }
    let other = json!({"endpoint": url, "events": ["*"]});
    let other = id(&api.call("POST /webhooks", &[], other).await);
    api.call("DELETE /webhooks/{id}", &[&other], Value::Null)
        .await;
    hook
}

async fn webhook_events(api: &mut Api, hook: &str) {
    let events = api
        .until(
            "/webhooks/{id}/events?status=success&type=email.delivered",
            &[hook],
            |body| body["data"] != json!([]),
        )
        .await;
    let event = id(&events["data"][0]);
    api.get("/webhooks/{id}/events/{event_id}", &[hook, &event])
        .await;
    let attempts = api
        .get("/webhooks/{id}/events/{event_id}/attempts", &[hook, &event])
        .await;
    assert_eq!(attempts["data"][0]["http_status_code"], 200);
    api.call(
        "POST /webhooks/{id}/events/{event_id}/replay",
        &[hook, &event],
        Value::Null,
    )
    .await;
    let all = json!({"status": "all", "from": "2020-01-01", "events": ["email.*"]});
    api.call("POST /webhooks/{id}/replay", &[hook], all).await;
    api.get("/webhooks/{id}/health", &[hook]).await;
}

fn email() -> Value {
    json!({
        "from": "Acme <team@example.com>", "to": ["ann@example.org"], "cc": "bob@example.org",
        "reply_to": ["help@example.com"], "subject": "Your code", "headers": {"X-Order": "7"},
        "html": "<p>Your verification code is 493021. <a href=\"https://example.com/start\">Start</a></p>",
        "tags": [{"name": "category", "value": "code"}],
    })
}

async fn emails(api: &mut Api) {
    let mut full = email();
    full["attachments"] =
        json!([{"filename": "a.txt", "content": "bnVtYmVycw==", "content_type": "text/plain"}]);
    api.call("POST /emails?dry_run=true", &[], full.clone())
        .await;
    let sent = id(&api.call("POST /emails", &[], full.clone()).await);
    api.call("POST /emails/check", &[], full).await;
    api.call("POST /emails/batch", &[], json!([email()])).await;
    let test = api
        .get("/test-inbox/wait?to=ann@example.org&timeout=20", &[])
        .await;
    assert_eq!(test["codes"], json!(["493021"]));
    api.get("/test-inbox?subject=code", &[]).await;
    api.get("/test-inbox/{id}", &[&sent]).await;
    api.until("/emails/{id}", &[&sent], |body| {
        body["last_event"] == "delivered"
    })
    .await;
    api.get(
        "/emails?limit=1&status=delivered&tag=category:code&q=ann",
        &[],
    )
    .await;
    api.get("/emails/{id}/content", &[&sent]).await;
    api.get("/emails/{id}/timeline", &[&sent]).await;
    let files = api.get("/emails/{id}/attachments", &[&sent]).await;
    let file = &files["data"][0];
    api.get(
        "/emails/{id}/attachments/{attachment_id}",
        &[&sent, &id(file)],
    )
    .await;
    let bytes = api
        .get(
            "/attachments/{token}",
            &[&last_segment(&file["download_url"])],
        )
        .await;
    assert_eq!(bytes, "numbers");
    let shared = api
        .call(
            "POST /emails/{id}/share",
            &[&sent],
            json!({"expires_in": "1 hour"}),
        )
        .await;
    let token = last_segment(&shared["url"]);
    api.get("/shared/{token}", &[&token]).await;
    api.get("/shared/{token}/content", &[&token]).await;
    api.call(
        "POST /emails/{id}/resend",
        &[&sent],
        json!({"to": "eve@example.org"}),
    )
    .await;
    let mut later = email();
    later["scheduled_at"] = "in 1 hour".into();
    let later = id(&api.call("POST /emails", &[], later).await);
    api.call(
        "PATCH /emails/{id}",
        &[&later],
        json!({"scheduled_at": "in 2 hours"}),
    )
    .await;
    api.call("POST /emails/{id}/cancel", &[&later], Value::Null)
        .await;
    api.get("/emails/{id}", &[&later]).await;
    api.call(
        "POST /emails/cancel",
        &[],
        json!({"filter": {"tag": "category:code"}, "limit": 5, "dry_run": true}),
    )
    .await;
    api.call("POST /emails/cancel", &[], json!({"ids": [later]}))
        .await;
    api.call("POST /emails/resend", &[], json!({"ids": [sent]}))
        .await;
    api.get("/emails/export?status=delivered", &[]).await;
    api.get("/emails/export?format=jsonl", &[]).await;
}

async fn domains(api: &mut Api) {
    let new = json!({"name": "mail.example.net", "capabilities": {"receiving": "enabled"}, "click_tracking": true, "tracking_subdomain": "links"});
    let domain = id(&api.call("POST /domains", &[], new).await);
    api.get("/domains", &[]).await;
    api.get("/domains/{id}", &[&domain]).await;
    api.call(
        "PATCH /domains/{id}",
        &[&domain],
        json!({"tls": "enforced"}),
    )
    .await;
    api.call("POST /domains/{id}/verify", &[&domain], Value::Null)
        .await;
    api.get("/domains/{id}/dns", &[&domain]).await;
    api.get("/domains/{id}/zone-file", &[&domain]).await;
    api.get("/domains/{id}/health", &[&domain]).await;
    api.call("POST /domains/{id}/forge", &[&domain], Value::Null)
        .await;
    api.get("/domains/{id}/connect-link", &[&domain]).await;
    api.call("DELETE /domains/{id}", &[&domain], Value::Null)
        .await;
    let verified = api.server.test.domain_id.to_string();
    for _ in 0..2 {
        api.send(
            "POST /domains/{id}/dmarc/reports",
            &[&verified],
            "application/xml",
            dmarc_report(),
        )
        .await;
    }
    let dmarc = api.get("/domains/{id}/dmarc?days=30", &[&verified]).await;
    assert_eq!(dmarc["summary"]["messages"], 3);
    api.call("POST /domains/{id}/dkim/rotate", &[&verified], Value::Null)
        .await;
    let test = &api.server.test;
    let (org_id, environment_id): (Uuid, Uuid) = sqlx::query_as(
        "with other as (insert into organizations(name, slug) values ('Other', 'other') returning id)
         insert into environments(org_id, name) select id, 'Development' from other returning org_id, id",
    )
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    let other = Tenant {
        org_id,
        environment_id,
    };
    test.create_domain(other, "taken.example.net").await;
    let name = json!({"name": "taken.example.net"});
    let claim = api.call("POST /domains/claim", &[], name.clone()).await;
    api.call("POST /domains/claim", &[], name).await;
    let domain = claim["domain_id"].as_str().unwrap();
    api.get("/domains/{id}/claim", &[domain]).await;
    api.call("POST /domains/{id}/claim/verify", &[domain], Value::Null)
        .await;
}

fn dmarc_report() -> String {
    let now = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_secs();
    format!(
        "<feedback><report_metadata><org_name>google.com</org_name><report_id>1</report_id>
         <date_range><begin>{}</begin><end>{now}</end></date_range></report_metadata>
         <policy_published><domain>example.com</domain><p>none</p></policy_published>
         <record><row><source_ip>203.0.113.9</source_ip><count>3</count><policy_evaluated>
         <disposition>none</disposition><dkim>pass</dkim><spf>fail</spf></policy_evaluated></row>
         <identifiers><header_from>example.com</header_from></identifiers></record></feedback>",
        now - 3_600
    )
}

async fn account(api: &mut Api) {
    api.get("/me", &[]).await;
    api.get("/audit-logs?limit=2&action=api_key.*&from=2020-01-01", &[])
        .await;
    api.get("/audit-logs/export?action=api_key.*", &[]).await;
    let other: Uuid = sqlx::query_scalar(
        "insert into sessions(user_id, expires_at) values ($1, now() + interval '1 hour') returning id",
    )
    .bind(api.server.test.user_id)
    .fetch_one(&api.server.test.app.db)
    .await
    .unwrap();
    api.get("/sessions?limit=5", &[]).await;
    api.call("DELETE /sessions/{id}", &[&other.to_string()], Value::Null)
        .await;
    api.call("POST /sessions/revoke-others", &[], Value::Null)
        .await;

    api.call("PATCH /me", &[], json!({"name": "Ada Lovelace"}))
        .await;
    let (user, org) = (api.server.test.user_id, api.server.test.org_id);
    let app = api.server.test.app.clone();
    let current = "the first password";
    let secret = totp::new_secret();
    sqlx::query("update users set password_hash = $2, mfa_secret = $3 where id = $1")
        .bind(user)
        .bind(password::hash(current).await.unwrap())
        .bind(app.cipher.encrypt(&secret, &format!("mfa:{user}")).unwrap())
        .execute(&app.db)
        .await
        .unwrap();
    let now = SystemTime::UNIX_EPOCH.elapsed().unwrap().as_secs();
    let code = totp::code(&secret, (now / 30) as i64).unwrap();
    api.call(
        "POST /me/recovery-codes",
        &[],
        json!({"password": current, "code": code}),
    )
    .await;
    api.call(
        "POST /me/password",
        &[],
        json!({"current_password": current, "new_password": "the second password"}),
    )
    .await;
    let invitation: Uuid = sqlx::query_scalar(
        "insert into invites(org_id, email, role, token_hash, expires_at)
         values ($1, 'grace@example.org', 'developer', 'hash', now() + interval '1 day') returning id",
    )
    .bind(org)
    .fetch_one(&app.db)
    .await
    .unwrap();
    let resent = api
        .call(
            "POST /invitations/{id}/resend",
            &[&invitation.to_string()],
            Value::Null,
        )
        .await;
    api.call("DELETE /invitations/{id}", &[&id(&resent)], Value::Null)
        .await;
}

async fn keys_suppressions_and_settings(api: &mut Api) {
    let body = json!({"name": "sender", "permission": "sending_access", "rate_limit": 5});
    let key = id(&api.call("POST /api-keys", &[], body).await);
    let body = json!({"name": "reader", "permission": "read_only", "allowed_ips": ["10.0.0.0/8"]});
    let reader = id(&api.call("POST /api-keys", &[], body).await);
    api.get("/api-keys/{id}/usage", &[&reader]).await;
    api.get("/api-keys", &[]).await;
    api.call("PATCH /api-keys/{id}", &[&key], json!({"rate_burst": 20}))
        .await;
    let rotated = api
        .call(
            "POST /api-keys/{id}/rotate",
            &[&key],
            json!({"overlap": "1 hour"}),
        )
        .await;
    api.get("/api-keys/{id}", &[&id(&rotated)]).await;
    api.call("DELETE /api-keys/{id}", &[&id(&rotated)], Value::Null)
        .await;
    api.get("/api-keys/{id}", &[&id(&rotated)]).await;
    api.get("/api-keys/{id}/usage", &[&id(&rotated)]).await;
    api.get("/api-keys?status=revoked", &[]).await;
    api.get("/api-keys?status=all&limit=50", &[]).await;

    api.call(
        "POST /suppressions",
        &[],
        json!({"email": "no@example.org"}),
    )
    .await;
    api.get("/suppressions?origin=manual", &[]).await;
    api.get("/suppressions/{suppression}", &["no@example.org"])
        .await;
    api.call(
        "DELETE /suppressions/{suppression}",
        &["no@example.org"],
        Value::Null,
    )
    .await;
    let many = json!({"emails": ["one@example.org", "two@example.org"]});
    api.call("POST /suppressions/batch/add", &[], many.clone())
        .await;
    api.get("/suppressions/export?origin=manual", &[]).await;
    api.get("/suppressions/export?format=jsonl", &[]).await;
    api.call("POST /suppressions/batch/remove", &[], many).await;
    api.send(
        "POST /suppressions/import",
        &[],
        "text/csv",
        "email,reason\nthree@example.org,manual\nnobody,manual\n".into(),
    )
    .await;

    api.get("/settings", &[]).await;
    api.call(
        "PATCH /settings",
        &[],
        json!({"content_retention_days": 30}),
    )
    .await;
}

async fn templates(api: &mut Api) -> String {
    let body = json!({
        "name": "Welcome", "alias": "welcome", "from": "team@example.com", "subject": "Hi {{{NAME}}}",
        "html": "<p>Hello {{{NAME}}}</p>",
        "variables": [{"key": "NAME", "type": "string", "fallback_value": "friend"}],
    });
    let template = id(&api.call("POST /templates", &[], body).await);
    api.call(
        "POST /templates/{template}/publish",
        &["welcome"],
        json!({"note": "First"}),
    )
    .await;
    api.call(
        "PATCH /templates/{template}",
        &["welcome"],
        json!({"text": "Hello {{{NAME}}}"}),
    )
    .await;
    api.get(
        "/templates?search=welc&sort=name&order=asc&include=html",
        &[],
    )
    .await;
    api.get("/templates/{template}/usage", &["welcome"]).await;
    let test = json!({"to": ["ann@example.org"], "variables": {"NAME": "Ann"}});
    api.call("POST /templates/{template}/test", &["welcome"], test)
        .await;
    api.get("/templates/{template}", &["welcome"]).await;
    let variables = json!({"variables": {"NAME": "Ann"}});
    api.call(
        "POST /templates/{template}/preview",
        &["welcome"],
        variables,
    )
    .await;
    let variables = json!({"variables": {"NAME": "Ann"}});
    api.call("POST /templates/{template}/render", &["welcome"], variables)
        .await;
    api.get("/templates/{template}/variables", &["welcome"])
        .await;
    let versions = api
        .get("/templates/{template}/versions", &["welcome"])
        .await;
    let version = versions["data"][0]["version"].to_string();
    let diff = "/templates/{template}/versions/{version}/diff/{other}";
    api.get(diff, &["welcome", &version, &version]).await;
    let route = "POST /templates/{template}/versions/{version}/restore";
    api.call(route, &["welcome", &version], Value::Null).await;
    let copy = id(&api
        .call(
            "POST /templates/{template}/duplicate",
            &["welcome"],
            Value::Null,
        )
        .await);
    api.call("DELETE /templates/{template}", &[&copy], Value::Null)
        .await;
    api.get("/templates?archived=true&status=draft", &[]).await;
    let route = "POST /templates/{template}/unarchive";
    api.call(route, &[&copy], Value::Null).await;
    api.call("DELETE /templates/{template}", &[&copy], Value::Null)
        .await;
    template
}

async fn content(api: &mut Api) {
    let layout = json!({"identifier": "main", "name": "Main", "html": "<main>{{{body}}}</main>"});
    api.call("POST /layouts", &[], layout).await;
    let change = json!({"html": "<div>{{{body}}}</div>"});
    api.call("PATCH /layouts/{layout}", &["main"], change).await;
    let step = json!({"stepId": "mail", "name": "Mail", "type": "email", "controlValues":
        {"subject": "Hi", "body": "<p>Hi</p>", "layoutIdentifier": "main"}});
    let used = json!({"workflowId": "framed", "name": "Framed", "steps": [step]});
    v1(api, Method::POST, "/v1/workflows", used).await;
    let layouts = api.get("/layouts?search=main", &[]).await;
    assert_eq!(layouts["data"][0]["workflows"], 1);
    let layout = api.get("/layouts/{layout}", &["main"]).await;
    assert_eq!(layout["workflows"][0]["id"], "framed");
    api.get("/layouts/{layout}/versions", &["main"]).await;
    let route = "POST /layouts/{layout}/versions/{version}/restore";
    api.call(route, &["main", "1"], Value::Null).await;
    let spare = json!({"identifier": "spare", "name": "Spare", "html": "{{{body}}}"});
    let spare = id(&api.call("POST /layouts", &[], spare).await);
    api.call("DELETE /layouts/{layout}", &[&spare], Value::Null)
        .await;

    let language = "/translations/{workflow}/{locale}";
    let entries = json!({"entries": {"title": "Title", "other": "Other"}});
    for locale in ["en_US", "fr_FR"] {
        let route = format!("PUT {language}");
        api.call(&route, &["framed", locale], entries.clone()).await;
    }
    let french = ["framed", "fr_FR"];
    let change = json!({"entries": {"title": "Titre", "other": null}});
    let changed = api
        .call(&format!("PATCH {language}"), &french, change)
        .await;
    assert_eq!(changed["missing_keys"], json!({"fr_FR": ["other"]}));
    api.get(language, &french).await;
    api.get("/translations", &[]).await;
    let versions = format!("{language}/versions");
    api.get(&versions, &french).await;
    let route = format!("POST {versions}/{{version}}/restore");
    api.call(&route, &["framed", "fr_FR", "1"], Value::Null)
        .await;
    api.call(&format!("DELETE {language}"), &french, Value::Null)
        .await;

    let form = "--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"dot.gif\"\r\n\r\nGIF89a\x01\0\x01\0\r\n--edge--\r\n";
    let kind = "multipart/form-data; boundary=edge";
    let image = api.send("POST /images", &[], kind, form.to_owned()).await;
    assert_eq!(image["content_type"], "image/gif");
    api.get("/images", &[]).await;
    api.get("/images/{id}", &[&id(&image)]).await;
    let showing = format!("/templates?image_id={}", id(&image));
    api.get(&showing, &[]).await;
    api.get("/i/{token}", &[&last_segment(&image["url"])]).await;
    api.call("DELETE /images/{id}", &[&id(&image)], Value::Null)
        .await;
}

async fn contacts(api: &mut Api) {
    let property = json!({"key": "plan", "type": "string", "fallback_value": "free"});
    let property = id(&api.call("POST /contact-properties", &[], property).await);
    api.get("/contact-properties", &[]).await;
    api.get("/contact-properties/{id}", &[&property]).await;
    api.call(
        "PATCH /contact-properties/{id}",
        &[&property],
        json!({"fallback_value": "none"}),
    )
    .await;

    let topic = json!({"name": "News", "default_subscription": "opt_in", "visibility": "public"});
    let topic = id(&api.call("POST /topics", &[], topic).await);
    api.get("/topics", &[]).await;
    api.get("/topics/{id}", &[&topic]).await;
    api.call(
        "PATCH /topics/{id}",
        &[&topic],
        json!({"description": "What is new"}),
    )
    .await;

    let rule = json!({"field": "properties.plan", "op": "eq", "value": "pro"});
    let filter = json!({"mode": "all", "rules": [rule]});
    let body = json!({"name": "Pro", "filter": filter.clone()});
    let segment = id(&api.call("POST /segments", &[], body.clone()).await);
    let list = id(&api
        .call("POST /segments", &[], json!({"name": "By hand"}))
        .await);
    api.get("/segments", &[]).await;
    api.get("/segments/{id}", &[&segment]).await;
    api.call("PATCH /segments/{id}", &[&segment], body).await;

    let ann = json!({
        "email": "ann@example.org", "first_name": "Ann", "properties": {"plan": "pro"},
        "segments": [{"id": list}], "topics": [{"id": topic, "subscription": "opt_in"}],
    });
    let ann = id(&api.call("POST /contacts", &[], ann).await);
    api.get("/contacts?search=ann&unsubscribed=false", &[])
        .await;
    let rows =
        json!([{"email": "ann@example.org"}, {"email": "abe@example.org"}, {"email": "abe"}]);
    api.call("POST /contacts/batch", &[], rows).await;
    let filters =
        format!("topic_id={topic}&list_id={list}&created_after=2026-01-01&sort=email&order=asc");
    api.get(&format!("/contacts?{filters}"), &[]).await;
    api.get("/contacts?sort=last_activity_at", &[]).await;
    api.get("/contacts?include=total,properties", &[]).await;
    api.get("/contacts/growth?from=2026-01-01&to=2026-01-07", &[])
        .await;
    let mut bulk = json!({
        "action": "add_to_segment", "segment_id": list, "filter": {"search": "example.org"}, "dry_run": true,
    });
    api.call("POST /contacts/bulk", &[], bulk.clone()).await;
    bulk["dry_run"] = false.into();
    api.call("POST /contacts/bulk", &[], bulk).await;
    let missing = json!({"action": "unsubscribe", "ids": [Uuid::new_v4()]});
    api.call("POST /contacts/bulk", &[], missing).await;
    api.get("/contacts/export?columns=email,properties.plan", &[])
        .await;
    api.get("/contacts/export?format=jsonl&email_contains=ann", &[])
        .await;
    api.call("POST /segments/preview", &[], json!({"filter": filter}))
        .await;
    api.get("/contacts/{contact}", &["ann@example.org"]).await;
    api.call(
        "PATCH /contacts/{contact}",
        &[&ann],
        json!({"last_name": "Lee"}),
    )
    .await;
    api.get("/segments/{id}/contacts", &[&segment]).await;
    api.get("/contacts/{contact}/segments", &[&ann]).await;
    let member = "/contacts/{contact}/segments/{segment}";
    api.call(&format!("DELETE {member}"), &[&ann, &list], Value::Null)
        .await;
    api.call(&format!("POST {member}"), &[&ann, &list], Value::Null)
        .await;
    api.get("/contacts/{contact}/topics", &[&ann]).await;
    let choice = json!([{"id": topic, "subscription": "opt_out"}]);
    api.call("PATCH /contacts/{contact}/topics", &[&ann], choice)
        .await;
    api.get("/contacts/{contact}/activity", &[&ann]).await;
    api.call(
        "POST /contacts/{contact}/erase",
        &["abe@example.org"],
        Value::Null,
    )
    .await;
    api.call("DELETE /segments/{id}", &[&list], Value::Null)
        .await;

    let audience = id(&api
        .call("POST /audiences", &[], json!({"name": "Readers"}))
        .await);
    api.get("/audiences", &[]).await;
    api.get("/audiences/{id}", &[&audience]).await;
    api.call(
        "PATCH /audiences/{id}",
        &[&audience],
        json!({"name": "Subscribers"}),
    )
    .await;
    let new = json!({"email": "bob@example.org"});
    let bob = id(&api
        .call("POST /audiences/{audience}/contacts", &[&audience], new)
        .await);
    api.get("/audiences/{audience}/contacts", &[&audience])
        .await;
    let member = "/audiences/{audience}/contacts/{contact}";
    api.get(member, &[&audience, &bob]).await;
    let change = json!({"first_name": "Bob"});
    api.call(&format!("PATCH {member}"), &[&audience, &bob], change)
        .await;
    api.call(&format!("DELETE {member}"), &[&audience, &bob], Value::Null)
        .await;
    api.call("DELETE /audiences/{id}", &[&audience], Value::Null)
        .await;

    let file = "--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"people.csv\"\r\n\r\n\
        email,first_name\nzoe@example.org,Zoe\nnot an address,Nobody\n\r\n--edge--\r\n";
    let kind = "multipart/form-data; boundary=edge";
    let import = id(&api
        .send("POST /contacts/imports", &[], kind, file.into())
        .await);
    let done = api
        .until("/contacts/imports/{id}", &[&import], |body| {
            body["status"] == "completed"
        })
        .await;
    assert_eq!(done["counts"]["failed"], 1);
    api.get("/contacts/imports?status=completed", &[]).await;
    api.get("/contacts/imports/{id}/errors", &[&import]).await;
    let rows: String = (0..50_000)
        .map(|n| format!("person-{n}@example.org,{}\n", "x".repeat(40)))
        .collect();
    let file = format!(
        "--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"many.csv\"\r\n\r\n\
        email,first_name\n{rows}\r\n--edge--\r\n"
    );
    let long = id(&api.send("POST /contacts/imports", &[], kind, file).await);
    api.call("POST /contacts/imports/{id}/cancel", &[&long], Value::Null)
        .await;
    api.call(
        "DELETE /contacts/{contact}",
        &["zoe@example.org"],
        Value::Null,
    )
    .await;

    api.call("DELETE /segments/{id}", &[&segment], Value::Null)
        .await;
    api.call("DELETE /topics/{id}", &[&topic], Value::Null)
        .await;
    api.call("DELETE /contact-properties/{id}", &[&property], Value::Null)
        .await;
}

async fn broadcasts(api: &mut Api) {
    let segment = id(&api
        .call("POST /segments", &[], json!({"name": "Launch"}))
        .await);
    let member = "POST /contacts/{contact}/segments/{segment}";
    api.call(member, &["ann@example.org", &segment], Value::Null)
        .await;
    let draft = json!({
        "name": "Launch", "segment_id": segment, "from": "Acme <news@example.com>", "subject": "New",
        "html": "<p>Hi {{{FIRST_NAME|there}}}</p><a href=\"{{{RESEND_UNSUBSCRIBE_URL}}}\">Stop</a>",
    });
    let broadcast = id(&api.call("POST /broadcasts", &[], draft).await);
    api.get("/broadcasts", &[]).await;
    api.call(
        "PATCH /broadcasts/{id}",
        &[&broadcast],
        json!({"preview_text": "Look"}),
    )
    .await;
    api.get("/broadcasts/{id}/preflight", &[&broadcast]).await;
    let to = json!({"to": "me@example.com"});
    api.call("POST /broadcasts/{id}/test", &[&broadcast], to)
        .await;
    let copy = id(&api
        .call(
            "POST /broadcasts/{id}/duplicate",
            &[&broadcast],
            Value::Null,
        )
        .await);
    let later = json!({"scheduled_at": "in 1 hour"});
    api.call("POST /broadcasts/{id}/send", &[&copy], later)
        .await;
    api.get("/broadcasts?status=scheduled&q=launch", &[]).await;
    api.call("POST /broadcasts/{id}/cancel", &[&copy], Value::Null)
        .await;
    api.call("DELETE /broadcasts/{id}", &[&copy], Value::Null)
        .await;

    let test = json!({
        "segment_id": segment, "from": "news@example.com", "html": "<p>Hi</p>", "rate_per_second": 10,
        "variants": [{"name": "A", "subject": "Short"}, {"name": "B", "subject": "Longer", "weight": 2}],
        "test_percent": 20, "winner_metric": "open", "decide_after": "4 hours",
        "utm": {"source": "flare", "campaign": "launch"},
    });
    let test = id(&api.call("POST /broadcasts", &[], test).await);
    api.get("/broadcasts/{id}", &[&test]).await;
    let bulk = json!({"action": "duplicate", "ids": [test]});
    let copies = api.call("POST /broadcasts/bulk", &[], bulk).await;
    let bulk = json!({"action": "delete", "ids": [copies["data"][0]["new_id"]]});
    api.call("POST /broadcasts/bulk", &[], bulk).await;

    api.call("POST /broadcasts/{id}/send", &[&broadcast], Value::Null)
        .await;
    api.until("/broadcasts/{id}", &[&broadcast], |body| {
        body["status"] == "sent"
    })
    .await;
    let delivered = "/broadcasts/{id}/recipients?type=delivered";
    api.until(delivered, &[&broadcast], |body| body["data"] != json!([]))
        .await;
    api.get(
        "/broadcasts/{id}/recipients?link=https://example.com&reason=none",
        &[&broadcast],
    )
    .await;
    api.get("/broadcasts/{id}/clicked-links?limit=5", &[&broadcast])
        .await;
    api.get("/broadcasts?include=results", &[]).await;
    api.get(
        "/broadcasts?status=sent,failed&include=results,total,statuses&sort=open_rate&order=asc",
        &[],
    )
    .await;
    api.get("/broadcasts?segment_id=all&sort=date&include=statuses", &[])
        .await;
    api.get("/contacts/{contact}/activity", &["ann@example.org"])
        .await;
    api.get("/broadcasts/{id}/statistics", &[&broadcast]).await;
    api.get("/broadcasts/{id}/timeseries?interval=day", &[&broadcast])
        .await;
    api.get("/broadcasts/{id}/devices", &[&broadcast]).await;
    api.get("/broadcasts/{id}/comparison", &[&broadcast]).await;
    let quiet = json!({"when": "not_clicked", "subject": "Again"});
    let follow_up = id(&api
        .call("POST /broadcasts/{id}/follow-up", &[&broadcast], quiet)
        .await);
    api.get("/broadcasts/{id}", &[&follow_up]).await;

    let found = api
        .get("/test-inbox?subject=New&to=ann@example.org", &[])
        .await;
    let email = api.get("/test-inbox/{id}", &[&id(&found["data"][0])]).await;
    let link = email["links"]
        .as_array()
        .unwrap()
        .iter()
        .find(|link| link["text"] == "Stop")
        .unwrap();
    let token = last_segment(&link["url"]);
    api.get("/unsubscribe/{token}", &[&token]).await;
    api.send(
        "POST /unsubscribe/{token}",
        &[&token],
        FORM,
        "unsubscribed=on".into(),
    )
    .await;
    api.get("/v1/preferences/{token}", &[&token]).await;
    let click = "List-Unsubscribe=One-Click".to_owned();
    api.send(
        "POST /v1/preferences/{token}/unsubscribe",
        &[&token],
        FORM,
        click,
    )
    .await;
    let back = json!({"unsubscribed": false});
    api.call("PATCH /v1/preferences/{token}", &[&token], back)
        .await;
}

async fn automations(api: &mut Api, template: &str) {
    let event = json!({"name": "user.created", "schema": {"plan": "string"}});
    api.call("POST /events", &[], event).await;
    api.get("/events", &[]).await;
    api.get("/events/{identifier}", &["user.created"]).await;
    let schema = json!({"schema": {"plan": "string", "seats": "number"}});
    api.call("PATCH /events/{identifier}", &["user.created"], schema)
        .await;

    let rule = json!({"type": "rule", "field": "event.plan", "operator": "eq", "value": "pro"});
    let flow = json!({
        "name": "Welcome", "status": "enabled",
        "steps": [
            {"key": "start", "type": "trigger", "config": {"event_name": "user.created"}},
            {"key": "pro", "type": "condition", "config": {"type": "and", "rules": [rule]}},
            {"key": "welcome", "type": "send_email", "config": {"template": {"id": template}}},
            {"key": "later", "type": "delay", "config": {"duration": "1 day"}},
        ],
        "connections": [
            {"from": "start", "to": "pro"},
            {"from": "pro", "to": "welcome", "type": "condition_met"},
            {"from": "welcome", "to": "later"},
        ],
        "settings": {"quiet_hours": null, "goal_events": ["user.paid"]},
    });
    let automation = id(&api.call("POST /automations", &[], flow).await);
    api.get("/automations?status=enabled", &[]).await;
    api.get("/automations/{id}", &[&automation]).await;
    let rename = json!({"name": "Welcome to pro"});
    api.call("PATCH /automations/{id}", &[&automation], rename)
        .await;
    let payload = json!({"payload": {"plan": "pro"}, "email": "ann@example.org"});
    let tried = api
        .call("POST /automations/{id}/simulate", &[&automation], payload)
        .await;
    assert_eq!(tried["emails"][0]["to"], "ann@example.org");

    let happened =
        json!({"event": "user.created", "email": "ann@example.org", "payload": {"plan": "pro"}});
    api.call("POST /events/send", &[], happened).await;
    api.get("/events/received?limit=5", &[]).await;
    let runs = "/automations/{id}/runs?status=running&q=ann";
    let runs = api
        .until(runs, &[&automation], |body| body["data"] != json!([]))
        .await;
    let run = id(&runs["data"][0]);
    let one = "/automations/{id}/runs/{run_id}";
    api.until(one, &[&automation, &run], |body| {
        body["steps"][3]["status"] == "waiting"
    })
    .await;
    api.get("/automations/{id}/stats", &[&automation]).await;
    api.call(
        &format!("POST {one}/cancel"),
        &[&automation, &run],
        Value::Null,
    )
    .await;
    api.call(
        "POST /automations/{id}/stop",
        &[&automation],
        json!({"drain": true}),
    )
    .await;

    let copy = id(&api
        .call(
            "POST /automations/{id}/duplicate",
            &[&automation],
            Value::Null,
        )
        .await);
    api.call("DELETE /automations/{id}", &[&copy], Value::Null)
        .await;
    sqlx::raw_sql(
        "update messages set automation_run_id = null;
         update automation_runs set status = 'failed', status_reason = 'internal_error'",
    )
    .execute(&api.server.test.app.db)
    .await
    .unwrap();
    api.call(
        "PATCH /automations/{id}",
        &[&automation],
        json!({"status": "enabled"}),
    )
    .await;
    api.call(
        &format!("POST {one}/retry"),
        &[&automation, &run],
        Value::Null,
    )
    .await;
    api.call("DELETE /automations/{id}", &[&automation], Value::Null)
        .await;
    api.call(
        "DELETE /events/{identifier}",
        &["user.created"],
        Value::Null,
    )
    .await;
}

async fn every_step(api: &mut Api, template: &str) {
    let topic = json!({"name": "Tips", "default_subscription": "opt_out"});
    let topic = id(&api.call("POST /topics", &[], topic).await);
    let segment = id(&api
        .call("POST /segments", &[], json!({"name": "Active"}))
        .await);
    let rule = json!({"type": "rule", "field": "event.amount", "operator": "gt", "value": 5});
    let email = json!({
        "template": {"id": template, "variables": {"NAME": "you"}}, "from": "team@example.com",
        "subject": "Hello", "reply_to": "help@example.com", "topic_id": topic, "traffic_class": "marketing",
    });
    let steps = json!([
        {"key": "a", "type": "trigger", "config": {"event_name": "order.paid"}},
        {"key": "b", "type": "skip_repeats", "config": {"skip": "for", "duration": "1 day"}},
        {"key": "c", "type": "wait_for_event", "config": {"event_name": "order.sent", "timeout": "2 days", "filter_rule": rule}},
        {"key": "d", "type": "add_to_segment", "config": {"segment_id": segment}},
        {"key": "e", "type": "contact_update", "config": {"first_name": "Ann", "unsubscribed": false}},
        {"key": "f", "type": "topic_update", "config": {"topic_id": topic, "subscription": "opt_in"}},
        {"key": "g", "name": "Tell them", "type": "send_email", "config": email},
        {"key": "h", "type": "webhook", "config": {"url": "https://1.1.1.1/order"}},
        {"key": "i", "type": "contact_delete", "config": {}},
    ]);
    let keys = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    let links: Vec<_> = keys
        .windows(2)
        .map(|pair| match pair {
            ["c", next] => json!({"from": "c", "to": next, "type": "event_received"}),
            pair => json!({"from": pair[0], "to": pair[1]}),
        })
        .collect();
    let settings = json!({
        "re_entry": {"rule": "once_per_interval", "interval": "30 days"}, "exit_events": ["order.refunded"],
        "quiet_hours": {"start": "22:00", "end": "08:00", "time_zone": "Europe/Paris"},
    });
    let flow = json!({"name": "Order", "steps": steps, "connections": links, "settings": settings});
    let automation = id(&api.call("POST /automations", &[], flow).await);
    let saved = api.get("/automations/{id}", &[&automation]).await;
    assert_eq!(saved["steps"], steps);
}

async fn receiving(api: &mut Api) {
    let rule = json!({"recipient": "sales@example.com", "forward": {"from": "team@example.com", "to": "boss@example.org"}});
    let rule = id(&api.call("POST /emails/receiving/rules", &[], rule).await);
    api.get("/emails/receiving/rules", &[]).await;
    api.get("/emails/receiving/rules/{id}", &[&rule]).await;
    api.call(
        "POST /emails/receiving/rules/{id}/test",
        &[&rule],
        json!({"raw": "From: ann@example.org\r\nTo: sales@example.com\r\nSubject: Price\r\n\r\nHello"}),
    )
    .await;
    api.call(
        "PATCH /emails/receiving/rules/{id}",
        &[&rule],
        json!({"enabled": false}),
    )
    .await;
    api.call("DELETE /emails/receiving/rules/{id}", &[&rule], Value::Null)
        .await;
    let arrived = json!({
        "from": "Ann <ann@example.org>", "to": "hello@example.com", "subject": "Question",
        "text": "How much?", "attachments": [{"filename": "a.txt", "content": "bnVtYmVycw=="}],
    });
    let email = api
        .call("POST /emails/receiving/simulate", &[], arrived)
        .await;
    let file = id(&email["attachments"][0]);
    let email = id(&email);
    api.get("/emails/receiving?limit=10", &[]).await;
    api.get("/emails/receiving/{id}?html_format=cid", &[&email])
        .await;
    api.get("/emails/receiving/{id}/attachments", &[&email])
        .await;
    let one = "/emails/receiving/{id}/attachments/{attachment_id}";
    let file = api.get(one, &[&email, &file]).await;
    let bytes = api
        .get(
            "/inbound/files/{token}",
            &[&last_segment(&file["download_url"])],
        )
        .await;
    assert_eq!(bytes, "numbers");
    let reply = json!({"from": "hello@example.com", "text": "Not much."});
    api.call("POST /emails/receiving/{id}/reply", &[&email], reply)
        .await;
}

async fn inboxes(api: &mut Api) {
    let new = json!({"email_address": "support@example.com", "name": "Support"});
    let inbox = id(&api.call("POST /inboxes", &[], new).await);
    let inbox = inbox.as_str();
    api.call(
        "PATCH /inboxes/{inbox}",
        &[inbox],
        json!({"from_name": "Acme support"}),
    )
    .await;
    let arrived = json!({"from": "ann@example.org", "to": "support@example.com", "subject": "Help", "text": "Hello"});
    api.call("POST /emails/receiving/simulate", &[], arrived)
        .await;
    api.get("/inboxes", &[]).await;
    api.get("/inboxes?limit=1&include=unread_total", &[]).await;
    api.get("/inboxes/{inbox}", &[inbox]).await;

    let label = json!({"name": "Billing", "color": "#F76B15"});
    let label = id(&api
        .call("POST /inboxes/{inbox}/labels", &[inbox], label)
        .await);
    api.get("/inboxes/{inbox}/labels", &[inbox]).await;
    let rename = json!({"name": "Invoices"});
    api.call(
        "PATCH /inboxes/{inbox}/labels/{label}",
        &[inbox, &label],
        rename,
    )
    .await;

    let threads = api
        .get("/inboxes/{inbox}/threads?folders=inbox", &[inbox])
        .await;
    let thread = id(&threads["data"][0]);
    let labels = "/inboxes/{inbox}/threads/{thread}/labels";
    let chosen = json!({"labels": [label]});
    api.call(&format!("POST {labels}"), &[inbox, &thread], chosen.clone())
        .await;
    api.get(
        "/inboxes/{inbox}/threads/search?query=help&has_attachment=false&assignee=none",
        &[inbox],
    )
    .await;
    api.get("/inboxes/{inbox}/threads/{thread}", &[inbox, &thread])
        .await;
    api.call(
        &format!("DELETE {labels}/{{label}}"),
        &[inbox, &thread, &label],
        Value::Null,
    )
    .await;
    api.call(&format!("PUT {labels}"), &[inbox, &thread], chosen)
        .await;
    let read = json!({"read": true, "folder": "archive"});
    api.call(
        "PATCH /inboxes/{inbox}/threads/{thread}",
        &[inbox, &thread],
        read,
    )
    .await;
    let owner = json!({"assignee": "owner@example.com"});
    api.call(
        "PATCH /inboxes/{inbox}/threads/{thread}",
        &[inbox, &thread],
        owner,
    )
    .await;
    api.get("/inboxes/{inbox}/threads?folders=archive", &[inbox])
        .await;
    let emails = "/inboxes/{inbox}/threads/{thread}/emails";
    let email = id(&api.get(emails, &[inbox, &thread]).await["data"][0]);
    let one = format!("{emails}/{{email}}");
    api.get(&one, &[inbox, &thread, &email]).await;
    let forward = json!({"to": "boss@example.org", "text": "Look"});
    api.call(
        &format!("POST {one}/forward"),
        &[inbox, &thread, &email],
        forward,
    )
    .await;

    let drafts = "/inboxes/{inbox}/drafts";
    let reply = json!({"thread_id": thread, "reply_to_email_id": email, "text": "Soon"});
    let draft = id(&api
        .call(&format!("POST {drafts}"), &[inbox], reply.clone())
        .await);
    api.call(&format!("POST {drafts}"), &[inbox], reply).await;
    api.get(drafts, &[inbox]).await;
    let one_draft = format!("{drafts}/{{draft}}");
    api.get(&one_draft, &[inbox, &draft]).await;
    api.get(&format!("{drafts}?thread_id={thread}"), &[inbox])
        .await;
    let files = format!("{one_draft}/attachments");
    let file = json!({"filename": "b.txt", "content": "bnVtYmVycw=="});
    let file = id(&api
        .call(&format!("POST {files}"), &[inbox, &draft], file)
        .await);
    let one_file = format!("{files}/{{attachment}}");
    api.get(&one_file, &[inbox, &draft, &file]).await;
    api.call(
        &format!("DELETE {one_file}"),
        &[inbox, &draft, &file],
        Value::Null,
    )
    .await;
    let better = json!({"text": "Very soon", "attachments": [{"filename": "a.txt", "content": "bnVtYmVycw=="}]});
    api.call(&format!("PATCH {one_draft}"), &[inbox, &draft], better)
        .await;
    api.get(&one_draft, &[inbox, &draft]).await;
    api.call(
        &format!("POST {one_draft}/send"),
        &[inbox, &draft],
        Value::Null,
    )
    .await;
    let alone = json!({"to": "ann@example.org", "subject": "News"});
    let alone = id(&api.call(&format!("POST {drafts}"), &[inbox], alone).await);
    api.call(
        &format!("DELETE {one_draft}"),
        &[inbox, &alone],
        Value::Null,
    )
    .await;
    let reply = json!({"html": "<p>Done</p>"});
    api.call(
        &format!("POST {one}/reply"),
        &[inbox, &thread, &email],
        reply,
    )
    .await;
    api.get(emails, &[inbox, &thread]).await;

    agent(api, inbox).await;
    api.call(
        "DELETE /inboxes/{inbox}/threads/{thread}",
        &[inbox, &thread],
        Value::Null,
    )
    .await;
    api.call(
        "DELETE /inboxes/{inbox}/labels/{label}",
        &[inbox, &label],
        Value::Null,
    )
    .await;
    api.call("DELETE /inboxes/{inbox}", &[inbox], Value::Null)
        .await;
}

async fn agent(api: &mut Api, inbox: &str) {
    let claim = "POST /inboxes/{inbox}/agent/claim";
    let settings = json!({"instructions": "Be kind", "tone": "concise_casual", "actions": ["draft_reply", "archive"], "auto_send": false, "include_read": true});
    api.call("PATCH /inboxes/{inbox}/agent", &[inbox], settings)
        .await;
    api.get("/inboxes/{inbox}/agent", &[inbox]).await;
    let arrived = json!({"from": "eve@example.org", "to": "support@example.com", "subject": "Price", "text": "How much?"});
    api.call("POST /emails/receiving/simulate", &[], arrived)
        .await;
    let work = api.call(claim, &[inbox], Value::Null).await;
    let answer = json!({"claim_id": work["claim_id"], "text": "Not much."});
    api.call("POST /inboxes/{inbox}/agent/drafts", &[inbox], answer)
        .await;
    let arrived = json!({"from": "bob@example.org", "to": "support@example.com", "subject": "Thanks", "text": "Bye"});
    api.call("POST /emails/receiving/simulate", &[], arrived)
        .await;
    let work = api.call(claim, &[inbox], Value::Null).await;
    let done = json!({"claim_id": work["claim_id"], "folder": "archive"});
    api.call("POST /inboxes/{inbox}/agent/drafts", &[inbox], done)
        .await;
    let nothing = api.call(claim, &[inbox], Value::Null).await;
    assert_eq!(nothing["claim_id"], Value::Null);
}

async fn v1(api: &Api, method: Method, path: &str, body: Value) -> Value {
    let response = api
        .http
        .request(method, api.server.url(path))
        .bearer_auth(&api.server.test.key)
        .json(&body)
        .send()
        .await
        .unwrap();
    let status = response.status();
    let answer = response.json().await.unwrap();
    assert!(status.is_success(), "{path}: {answer}");
    answer
}

async fn members(api: &mut Api) {
    let eve = json!({"subscribers": [{"subscriber_id": "eve"}]});
    api.call("POST /subscribers/batch", &[], eve).await;
    let topic = json!({"key": "releases", "name": "Releases"});
    v1(api, Method::POST, "/v1/topics", topic).await;
    let rows = json!({"subscribers": [
        {"subscriber_id": "ada", "context": {"site": "west"}, "condition": {"==": [1, 1]}},
        {"subscriber_id": "eve"},
        {"subscriber_id": "nobody"},
        {"subscriber_id": "bob", "action": "remove"},
    ]});
    let batch = "POST /topics/{key}/subscribers/batch";
    let done = api.call(batch, &["releases"], rows).await;
    assert_eq!(done["data"][0]["status"], "added");
    assert_eq!(done["data"][2]["status"], "failed");
    let people = api
        .get(
            "/subscribers?search=ada&topic=releases&turned_off=sms&limit=5",
            &[],
        )
        .await;
    assert_eq!(people["total"], 0);
    assert_eq!(api.get("/subscribers", &[]).await["total"], 2);
    let members = "/topics/{key}/subscribers?search=ada";
    assert_eq!(api.get(members, &["releases"]).await["total"], 1);
    api.get("/subscribers/{id}/topics", &["ada"]).await;
    let listed = "/workflow-topics?search=rel&include=total&limit=5";
    let topics = api.get(listed, &[]).await;
    assert_eq!(topics["total"], 1);
    assert_eq!(topics["data"][0]["subscribers"], 2);
    let quiet = api.get("/subscribers/{id}", &["eve"]).await;
    assert_eq!(quiet["last_run"], Value::Null);
    let change = json!({"phone": "+2250102030405", "last_name": null, "data": {"plan": "pro"}});
    api.call("PATCH /subscribers/{id}", &["eve"], change).await;
    api.call("DELETE /subscribers/{id}", &["eve"], Value::Null)
        .await;
    let name = json!({"name": "Product releases"});
    api.call("PATCH /workflow-topics/{key}", &["releases"], name)
        .await;
    api.call("DELETE /workflow-topics/{key}", &["releases"], Value::Null)
        .await;
}

async fn integrations(api: &mut Api) {
    let new = json!({"identifier": "chat", "name": "Chat", "provider": "slack", "channel": "chat"});
    let chat = id(&v1(api, Method::POST, "/v1/integrations", new).await);
    let change = json!({"name": "Team chat", "priority": 3, "condition": {"==": [1, 1]}});
    let changed = api.call("PATCH /integrations/{id}", &[&chat], change).await;
    assert_eq!(changed["credentials"], json!([]));
    let to = json!({"to": "http://127.0.0.1:9/hook"});
    let test = "POST /integrations/{id}/test";
    let tested = api.call(test, &[&chat], to).await;
    assert_eq!(tested["status"], "failed");
    let new = json!({"identifier": "mail", "name": "Mail", "provider": "smtp", "channel": "email",
        "credentials": {"from": "Acme <hello@example.com>"}});
    let mail = id(&v1(api, Method::POST, "/v1/integrations", new).await);
    let to = json!({"to": "integration@example.org"});
    let tested = api.call(test, &[&mail], to).await;
    assert_eq!(tested["status"], "queued");
    let path = format!("/v1/integrations/{mail}");
    v1(api, Method::DELETE, &path, Value::Null).await;
}

async fn notifications(api: &mut Api) {
    let people = json!({"subscribers": [
        {"subscriber_id": "ada", "first_name": "Ada", "email": "ada@example.org"},
        {"subscriber_id": "bob", "email": "bob"},
    ]});
    let people = api.call("POST /subscribers/batch", &[], people).await;
    assert_eq!(people["data"][0]["status"], "created");
    assert_eq!(people["data"][1]["status"], "failed");
    let button = json!({"label": "Track", "redirect": {"url": "https://example.com/track"}});
    let bell =
        json!({"subject": "Shipped", "body": "Order {{payload.order}}", "primaryAction": button});
    let steps = json!([
        {"stepId": "bell", "name": "Bell", "type": "in_app", "controlValues": bell},
        {"stepId": "later", "name": "Later", "type": "delay", "controlValues": {"amount": 1, "unit": "days"}},
        {"stepId": "end", "name": "End", "type": "in_app", "controlValues": {"body": "Arrived?"}},
    ]);
    for (id, steps) in [
        ("order-shipped", steps.clone()),
        ("order-short", json!([steps[0]])),
    ] {
        let body = json!({"workflowId": id, "name": id, "steps": steps});
        v1(api, Method::POST, "/v1/workflows", body).await;
    }
    api.get("/workflows/signing-secret", &[]).await;
    members(api).await;
    integrations(api).await;
    let sample = json!({"subscriber_id": "ada", "payload": {"order": 7}});
    let tried = api
        .call("POST /workflows/{id}/simulate", &["order-shipped"], sample)
        .await;
    assert_eq!(tried["steps"][0]["status"], "would_send");

    let event = json!({"name": "order-shipped", "to": "ada", "payload": {"order": 7}});
    v1(api, Method::POST, "/v1/events/trigger", event).await;
    let event = json!({"name": "order-short", "to": "ada"});
    v1(api, Method::POST, "/v1/events/trigger", event).await;
    let one = "/workflows/{id}/runs/{run_id}";
    let running = "/workflows/{id}/runs?status=running&subscriber_id=ada";
    let runs = api
        .until(running, &["order-shipped"], |body| {
            body["data"][0]["next_step_at"].is_string()
        })
        .await;
    let run = id(&runs["data"][0]);
    api.get(one, &["order-shipped", &run]).await;
    api.call(
        &format!("POST {one}/cancel"),
        &["order-shipped", &run],
        Value::Null,
    )
    .await;
    let every = "/workflows/runs?workflow_id=order-shipped&subscriber_id=ada&status=cancelled&channel=in_app&limit=5";
    api.get(every, &[]).await;
    api.get("/workflows/runs?topic=none&integration=none", &[])
        .await;
    api.get(
        "/workflows/{id}/runs?topic=none&integration=none",
        &["order-short"],
    )
    .await;
    api.get("/workflows/health?days=30", &[]).await;
    let failed = "/workflows/{id}/runs?status=failed";
    let runs = api
        .until(failed, &["order-short"], |body| body["data"] != json!([]))
        .await;
    let run = id(&runs["data"][0]);
    let detail = api.get(one, &["order-short", &run]).await;
    assert_eq!(detail["steps"][0]["error"]["code"], "render_failed");
    api.call(
        &format!("POST {one}/retry"),
        &["order-short", &run],
        Value::Null,
    )
    .await;

    let ada = api.get("/subscribers/{id}", &["ada"]).await;
    assert_eq!(ada["last_run"]["subscriber_id"], "ada");
    let runs = api
        .get("/subscribers/{id}/runs?status=cancelled&limit=5", &["ada"])
        .await;
    assert_eq!(runs["data"][0]["workflow_id"], "order-shipped");
    let access = v1(
        api,
        Method::GET,
        "/v1/subscribers/ada/inbox-token",
        Value::Null,
    )
    .await;
    api.inbox_token = access["token"].as_str().unwrap().to_owned();
    let list = api
        .get("/inbox/notifications?status=unread&limit=5", &[])
        .await;
    assert_eq!(list["data"][0]["body"], "Order 7");
    let notification = id(&list["data"][0]);
    api.get("/inbox/unread-count", &[]).await;
    api.call(
        "POST /inbox/notifications/{id}/actions/{action}",
        &[&notification, "primary"],
        Value::Null,
    )
    .await;
    api.call(
        "PATCH /inbox/notifications/{id}",
        &[&notification],
        json!({"read": false, "archived": true}),
    )
    .await;
    api.call("POST /inbox/notifications/read", &[], Value::Null)
        .await;
    let choice = json!({"workflow_id": "order-shipped", "channels": {"email": false}});
    api.call("PATCH /inbox/preferences", &[], choice).await;
    api.get("/inbox/preferences", &[]).await;
}

async fn replays(api: &mut Api) {
    let test = &api.server.test;
    let key = "contract-replay";
    let refused = api
        .http
        .post(api.server.url("/emails"))
        .bearer_auth(&test.key)
        .header("idempotency-key", key)
        .json(
            &json!({"from": "Acme <hello@example.com>", "to": "ada@example.org",
            "html": "<p>Thanks</p>"}),
        )
        .send()
        .await
        .unwrap();
    assert_eq!(refused.status(), 422);
    let failed = api
        .until(
            "/logs?method=POST&status=422&endpoint=/emails&limit=1",
            &[],
            |body| body["data"] != json!([]),
        )
        .await;
    let failed = id(&failed["data"][0]);
    let errors = api.get("/logs/errors?limit=5", &[]).await;
    assert_ne!(errors["data"], json!([]));
    let fixed = json!({"body": {"subject": "Receipt", "html": "<p>Thanks</p>"}});
    let done = api.call("POST /logs/{id}/replay", &[&failed], fixed).await;
    assert_eq!(done["succeeded"], true, "{done}");
    assert_eq!(done["idempotency_key"], key);
    let sent: i64 = sqlx::query_scalar("select count(*) from messages where id::text = $1")
        .bind(done["response"]["id"].as_str())
        .fetch_one(&api.server.test.app.db)
        .await
        .unwrap();
    assert_eq!(sent, 1);
}

async fn reports(api: &mut Api) {
    api.get("/activity?types=email.*,domain.created&limit=100", &[])
        .await;
    let logs = api
        .until(
            "/logs?method=POST&status=200&endpoint=/emails",
            &[],
            |body| body["data"] != json!([]),
        )
        .await;
    let sent = id(&logs["data"][0]);
    api.get("/logs/{id}", &[&sent]).await;
    api.get("/logs/{id}/curl", &[&sent]).await;
    replays(api).await;
    api.get(
        "/emails/metrics?include_sandbox=true&dimensions=period,domain,tag,template",
        &[],
    )
    .await;
    api.get("/emails/metrics?include_sandbox=true&dimensions=email", &[])
        .await;
    api.get(
        "/metrics/timeseries?include_sandbox=true&granularity=hourly&timezone=Europe/Paris",
        &[],
    )
    .await;
    api.get(
        "/metrics/breakdown?include_sandbox=true&by=provider,transport,broadcast,api_key",
        &[],
    )
    .await;
    api.get(
        "/metrics/latency?include_sandbox=true&granularity=daily",
        &[],
    )
    .await;
    let one_key = "/metrics?api_key_id=00000000-0000-4000-8000-000000000000&metrics=sent";
    api.get(one_key, &[]).await;
    api.get("/metrics?include_sandbox=true&timezone=Europe/Paris", &[])
        .await;
    api.get("/metrics/heatmap?include_sandbox=true&metric=sent", &[])
        .await;
    sqlx::raw_sql(
        "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
         select org_id, environment_id, message_id, 'test', gen_random_uuid(), 'bounced', address,
            '{\"classification\": \"hard_bounce\", \"diagnostic\": \"550 5.1.1 No such user\"}' from message_recipients limit 1;
         insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
         select org_id, environment_id, message_id, 'test', gen_random_uuid(), 'clicked', address, '{\"click\": {\"link\": \"https://example.com\"}}'
         from message_recipients;
         update message_recipients set bounced_at = now(), clicked_at = now(), click_count = 1;",
    )
    .execute(&api.server.test.app.db)
    .await
    .unwrap();
    let bounces = api.get("/metrics/bounces?include_sandbox=true", &[]).await;
    assert_eq!(bounces["data"][0]["code"], "5.1.1");
    let links = api
        .get("/metrics/links?include_sandbox=true&limit=5", &[])
        .await;
    assert_eq!(links["data"][0]["link"], "https://example.com");
    api.get("/usage", &[]).await;
    api.get("/health/deliverability?days=7", &[]).await;
    sqlx::raw_sql(
        "update messages set sandbox = false where id in (select message_id from delivery_events where source = 'test')",
    )
    .execute(&api.server.test.app.db)
    .await
    .unwrap();
    let destinations = api.get("/metrics/destinations", &[]).await;
    assert_ne!(destinations["data"], json!([]));
    let rule = json!({"metric": "bounce_rate", "threshold": 1, "minimum_sent": 1,
        "emails": ["ops@example.com"]});
    api.call("POST /alerts/rules/test", &[], rule.clone()).await;
    let rule = id(&api.call("POST /alerts/rules", &[], rule).await);
    api.get("/alerts/rules", &[]).await;
    api.get("/alerts/rules/{id}", &[&rule]).await;
    api.call("POST /alerts/rules/{id}/test", &[&rule], Value::Null)
        .await;
    api.call(
        "PATCH /alerts/rules/{id}",
        &[&rule],
        json!({"threshold": 2.5}),
    )
    .await;
    api.call("DELETE /alerts/rules/{id}", &[&rule], Value::Null)
        .await;
    api.get("/alerts?status=open", &[]).await;
    let ruled = "/alerts?kind=queue_depth&rule_id=00000000-0000-4000-8000-000000000000";
    api.get(ruled, &[]).await;
}

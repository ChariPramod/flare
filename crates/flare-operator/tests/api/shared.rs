use axum::Router;
use chrono::Utc;
use flare_core::{
    Tenant,
    testing::{TestApp, TestResponse},
};
use flare_identity::totp;
use serde_json::{Value, json};
use sqlx::AssertSqlSafe;
use std::time::Duration;
use uuid::Uuid;

pub const REASON: &str = "Checked with the customer";
pub const NONE: &str = "00000000-0000-4000-8000-000000000000";

pub struct Api {
    pub test: TestApp,
    pub router: Router,
    pub staff: Uuid,
    pub session: Uuid,
    pub secret: String,
}

fn transport(id: &str, pool: &str) -> Value {
    json!({"id": id, "kind": "smtp", "server_id": "server", "pool_id": pool, "credential_version": "v1",
        "host": "127.0.0.1", "port": 1025, "secure": false, "delivery_tls_required": false})
}

pub fn transports() -> Value {
    json!([
        transport("relay", "main"),
        transport("relay-news", "news"),
        {"id": "ses-main", "kind": "ses", "server_id": "aws", "pool_id": "ses", "credential_version": "v1",
         "region": "eu-west-1", "configuration_set": "flare", "access_key_id_env": "SES_ID",
         "secret_access_key_env": "SES_SECRET", "sns_topic_arn": "arn:aws:sns:eu-west-1:1:flare"},
    ])
}

pub fn token(app: &TestApp, user: Uuid, session: Uuid) -> String {
    token_with(app, json!({"sub": user, "jti": session}))
}

pub fn token_with(app: &TestApp, claims: Value) -> String {
    let mut all = json!({"iss": "flare", "aud": "flare-dashboard",
        "exp": Utc::now().timestamp() + 3600});
    let given = claims.as_object().unwrap().clone();
    all.as_object_mut().unwrap().extend(given);
    let key = jsonwebtoken::EncodingKey::from_secret(app.app.config.jwt_secret.as_bytes()).unwrap();
    jsonwebtoken::encode(&jsonwebtoken::Header::default(), &all, &key).unwrap()
}

impl Api {
    pub async fn new() -> Self {
        Self::with_env(&[]).await
    }

    pub async fn with_env(overrides: &[(&str, &str)]) -> Self {
        let staff = Uuid::new_v4();
        let (allowed, transports) = (staff.to_string(), transports().to_string());
        let mut env = vec![
            ("FLARE_OPERATOR_USER_IDS", allowed.as_str()),
            ("MAIL_TRANSPORTS", transports.as_str()),
            ("SES_ID", "AKID"),
            ("SES_SECRET", "secret"),
        ];
        env.extend_from_slice(overrides);
        let test = TestApp::with_env(&env).await;
        let secret = totp::new_secret();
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
        let session = sqlx::query_scalar(
            "insert into sessions(user_id, expires_at, operator_mfa_at)
             values ($1, now() + interval '1 day', now()) returning id",
        )
        .bind(staff)
        .fetch_one(&test.app.db)
        .await
        .unwrap();
        let router = flare_operator::public_router(&test.app).with_state(test.app.clone());
        Self {
            test,
            router,
            staff,
            session,
            secret,
        }
    }

    pub fn org(&self) -> Uuid {
        self.test.org_id
    }

    pub fn code(&self, step: i64) -> String {
        totp::code(&self.secret, Utc::now().timestamp() / 30 + step).unwrap()
    }

    pub async fn call_as(
        &self,
        bearer: &str,
        method: &str,
        path: &str,
        body: Option<Value>,
    ) -> TestResponse {
        let headers = [("authorization", bearer)];
        self.test
            .call_with(&self.router, method, path, body, &headers)
            .await
    }

    pub async fn call(&self, method: &str, path: &str, body: Option<Value>) -> TestResponse {
        self.execute("delete from rate_buckets").await;
        let bearer = format!("Bearer {}", token(&self.test, self.staff, self.session));
        self.call_as(&bearer, method, path, body).await
    }

    pub async fn get(&self, path: &str) -> TestResponse {
        self.call("GET", path, None).await
    }

    pub async fn post(&self, path: &str, body: Value) -> TestResponse {
        self.call("POST", path, Some(body)).await
    }

    pub async fn patch(&self, path: &str, body: Value) -> TestResponse {
        self.call("PATCH", path, Some(body)).await
    }

    pub async fn execute(&self, sql: &str) -> u64 {
        sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
            .execute(&self.test.app.db)
            .await
            .unwrap()
            .rows_affected()
    }

    pub async fn value<T>(&self, sql: &str) -> T
    where
        T: for<'r> sqlx::Decode<'r, sqlx::Postgres> + sqlx::Type<sqlx::Postgres> + Send + Unpin,
    {
        sqlx::query_scalar(AssertSqlSafe(sql.to_owned()))
            .fetch_one(&self.test.app.db)
            .await
            .unwrap()
    }

    pub async fn records(&self) -> i64 {
        self.value(
            "select (select count(*) from audit_logs where action like 'operator.%')
                + (select count(*) from mail_route_audit)",
        )
        .await
    }

    pub async fn last_record(&self) -> (String, Value) {
        sqlx::query_as(
            "select action, metadata from audit_logs where action like 'operator.%'
                and actor_id = $1 and resource_id = org_id::text order by created_at desc limit 1",
        )
        .bind(self.staff.to_string())
        .fetch_one(&self.test.app.db)
        .await
        .unwrap()
    }

    pub async fn revision(&self) -> i32 {
        let org = self.org();
        self.value(&format!(
            "select revision from sending_policies where org_id = '{org}'"
        ))
        .await
    }

    pub async fn expire_proof_when(&self, table: &str) {
        self.execute(&format!(
            "create function test_expire() returns trigger language plpgsql as $$ begin
                update sessions set operator_mfa_at = operator_mfa_at - interval '16 minutes';
                return new; end $$;
             create trigger test_expire after insert on {table} for each row execute function test_expire()"
        ))
        .await;
    }

    pub async fn wait_for_blocked(&self) {
        for _ in 0..500 {
            let blocked: bool = self
                .value(
                    "select exists(select 1 from pg_stat_activity where datname = current_database()
                        and wait_event_type = 'Lock')",
                )
                .await;
            if blocked {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("nothing waits for a lock");
    }

    pub async fn stranger(&self) -> Tenant {
        let org_id: Uuid = self
            .value("insert into organizations(name, slug) values ('Globex', 'globex') returning id")
            .await;
        let environment_id = self
            .value(&format!(
                "insert into environments(org_id, name) values ('{org_id}', 'Production') returning id"
            ))
            .await;
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        self.test.create_domain(tenant, "globex.com").await;
        tenant
    }

    pub async fn message(&self, tenant: Tenant, status: &str, domain: Option<Uuid>) -> Uuid {
        let id: Uuid = sqlx::query_scalar(
            "insert into messages(id, org_id, environment_id, domain_id, status, request, envelope_from, next_attempt_at)
             values (gen_random_uuid(), $1, $2, coalesce($3, (select id from domains where org_id = $1 limit 1)),
                $4, '{\"subject\": \"Hello\"}', 'a@example.com', now() + interval '1 hour') returning id",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(domain)
        .bind(status)
        .fetch_one(&self.test.app.db)
        .await
        .unwrap();
        sqlx::query(
            "insert into message_recipients(org_id, environment_id, message_id, address, kind)
             values ($1, $2, $3, 'ada@example.org', 'to')",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(id)
        .execute(&self.test.app.db)
        .await
        .unwrap();
        id
    }

    pub async fn sent(&self, tenant: Tenant, ago: &str) -> Uuid {
        let id = self.message(tenant, "sent", None).await;
        sqlx::query(
            "insert into sending_quota(org_id, environment_id, message_id, recipient, state, consumed_at)
             values ($1, $2, $3, 'ada@example.org', 'consumed', now() - $4::interval)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(id)
        .bind(ago)
        .execute(&self.test.app.db)
        .await
        .unwrap();
        id
    }

    pub async fn event(
        &self,
        tenant: Tenant,
        message: Uuid,
        kind: &str,
        class: &str,
        source: &str,
    ) {
        sqlx::query(
            "insert into delivery_events(org_id, environment_id, message_id, source, source_id, type, recipient, data)
             values ($1, $2, $3, $4, gen_random_uuid()::text, $5, 'ada@example.org',
                jsonb_build_object('classification', $6::text))",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(message)
        .bind(source)
        .bind(kind)
        .bind(class)
        .execute(&self.test.app.db)
        .await
        .unwrap();
    }

    pub async fn route(&self, class: &str, transport: &str, address: &str) -> Value {
        self.post(
            "/v1/operator/mail-routes",
            new_route(class, transport, address),
        )
        .await
        .expect(201)
    }
}

pub fn new_route(class: &str, transport: &str, address: &str) -> Value {
    json!({"expected_revision": 0, "name": format!("{class} route"), "traffic_class": class,
        "trust_tier": "customer", "critical": false, "transport_instances": [transport],
        "physical_ips": [address], "proof_reference": "ticket-1234567", "verified": true,
        "reason": REASON})
}

pub fn evidence(transport: &str, domain: &str) -> Value {
    json!({"kind": "received_headers", "provenance": "operator_attested_receiver_headers",
        "transport_instance": transport, "proof_reference": "mailbox/1", "checked_at": seconds_ago(60),
        "header_from_domain": domain, "dkim_domain": domain, "dkim_pass": true,
        "mail_from_domain": format!("bounce.{domain}"), "spf_pass": true, "dmarc_pass": true})
}

pub fn seconds_ago(seconds: i64) -> String {
    (Utc::now() - chrono::Duration::seconds(seconds))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

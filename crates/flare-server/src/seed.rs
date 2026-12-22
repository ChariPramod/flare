use crate::router;
use anyhow::{Context, Result, bail, ensure};
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header},
};
use flare_core::{App, config::Config, crypto::sha256_hex, db};
use flare_identity::password;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;
use uuid::Uuid;

const ORGANIZATION: &str = "Pareto Labs";
const DOMAIN: &str = "notifications.example.com";
const SUBSCRIBER: &str = "demo-subscriber";
const SUBSCRIBER_EMAIL: &str = "demo@example.com";
const SHORTEST_KEY: usize = 40;
const LARGEST_ANSWER: usize = 1024 * 1024;

pub async fn run() -> Result<()> {
    let app = App::connect(Config::from_env()?).await?;
    ensure!(
        db::pending_migrations(&app.db).await?.is_empty(),
        "run `flare-server migrate` first"
    );
    for line in seed(&app).await? {
        println!("{line}");
    }
    Ok(())
}

pub async fn seed(app: &App) -> Result<Vec<String>> {
    let setting = |name: &str| {
        app.config
            .env
            .get(name)
            .map(|value| value.trim().to_owned())
    };
    let name = setting("SEED_ORG_NAME").unwrap_or_else(|| ORGANIZATION.into());
    let key = setting("SEED_API_KEY")
        .filter(|key| key.starts_with("fl_") && key.len() >= SHORTEST_KEY && key.is_ascii())
        .context("set SEED_API_KEY to a random key; `flare-server setup` writes one")?;
    let (Some(email), Some(secret)) = (setting("SEED_OWNER_EMAIL"), setting("SEED_OWNER_PASSWORD"))
    else {
        bail!("set SEED_OWNER_EMAIL and SEED_OWNER_PASSWORD");
    };
    let created = identity(app, &name, &email.to_lowercase(), &secret, &key).await?;
    let mut lines = vec![if created {
        format!("Created {name}, its owner, two environments and a development API key.")
    } else {
        format!("{name} already exists, so its people, environments and keys were left alone.")
    }];
    let api = Api {
        router: router::router(app.clone(), CancellationToken::new())?,
        key,
    };
    if api.call(Method::GET, "/me", None).await?.0 != StatusCode::OK {
        lines.push(format!(
            "SEED_API_KEY does not open {name}, so the demo data was not checked."
        ));
        return Ok(lines);
    }
    let domain = setting("SEED_DOMAIN").unwrap_or_else(|| DOMAIN.into());
    let person = setting("SEED_SUBSCRIBER_EMAIL").unwrap_or_else(|| SUBSCRIBER_EMAIL.into());
    let mut added = Vec::new();
    if api.add_domain(&domain).await? {
        added.push(format!("the domain {domain}"));
    }
    for template in templates() {
        if api.add_template(&template).await? {
            added.push(format!("the template {}", template["name"]));
        }
    }
    if flare_notify::is_native(&app.config) {
        let profile = json!({
            "subscriberId": SUBSCRIBER, "firstName": "Alex", "lastName": "Morgan", "email": person,
        });
        if api.add("/v1/subscribers", SUBSCRIBER, &profile).await? {
            added.push(format!("the subscriber {SUBSCRIBER}"));
        }
        if api.add("/v1/workflows", "welcome", &workflow()).await? {
            added.push("the workflow welcome".into());
        }
    } else {
        lines.push("The demo workflow needs FLARE_NOTIFY_ENGINE=native and was not added.".into());
    }
    lines.push(if added.is_empty() {
        "The demo data was already there.".into()
    } else {
        format!("Added {}.", added.join(", "))
    });
    lines.push(format!(
        "Sign in as {email} with SEED_OWNER_PASSWORD. Publish the DNS records of {domain} before you send."
    ));
    Ok(lines)
}

fn slug(name: &str) -> String {
    let lower = name.to_lowercase();
    let words = lower
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty());
    words.collect::<Vec<_>>().join("-")
}

async fn identity(app: &App, name: &str, email: &str, secret: &str, key: &str) -> Result<bool> {
    let slug = slug(name);
    ensure!(
        !slug.is_empty(),
        "SEED_ORG_NAME needs letters or digits from A to Z"
    );
    let password_hash = password::hash(secret).await?;
    let mut tx = app.db.begin().await?;
    db::advisory_lock(&mut tx, "flare-seed").await?;
    let exists: bool =
        sqlx::query_scalar("select exists(select 1 from organizations where slug = $1)")
            .bind(&slug)
            .fetch_one(&mut *tx)
            .await?;
    if exists {
        return Ok(false);
    }
    let org_id: Uuid =
        sqlx::query_scalar("insert into organizations(name, slug) values ($1, $2) returning id")
            .bind(name)
            .bind(&slug)
            .fetch_one(&mut *tx)
            .await?;
    let user_id: Uuid = sqlx::query_scalar(
        "insert into users(email, name, password_hash) values ($1, $2, $3)
         on conflict (email) do update set email = excluded.email returning id",
    )
    .bind(email)
    .bind(format!("{name} owner"))
    .bind(password_hash)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query("insert into memberships(org_id, user_id, role) values ($1, $2, 'owner')")
        .bind(org_id)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "insert into environments(org_id, name) values ($1, 'Development'), ($1, 'Production')",
    )
    .bind(org_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, created_by)
         select $1, id, 'Development seed key', $2, $3, 'full_access', $4
         from environments where org_id = $1 and name = 'Development'",
    )
    .bind(org_id)
    .bind(sha256_hex(key))
    .bind(&key[..11])
    .bind(user_id)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

fn templates() -> [Value; 2] {
    let text = json!({"type": "string", "key": "name", "fallback_value": "there"});
    [
        json!({
            "name": "Welcome",
            "alias": "welcome",
            "subject": "Welcome, {{{name}}}",
            "html": include_str!("seed/welcome.html"),
            "variables": [text, {"type": "string", "key": "start_url"}],
        }),
        json!({
            "name": "Password reset",
            "alias": "password-reset",
            "subject": "Reset your password",
            "html": include_str!("seed/password-reset.html"),
            "variables": [text, {"type": "string", "key": "reset_url"}],
        }),
    ]
}

fn workflow() -> Value {
    json!({
        "workflowId": "welcome",
        "name": "Welcome",
        "description": "A first notification for a new subscriber.",
        "steps": [{
            "stepId": "inbox",
            "name": "Welcome",
            "type": "in_app",
            "controlValues": {"body": "Welcome, {{subscriber.firstName}}!"},
        }],
    })
}

struct Api {
    router: Router,
    key: String,
}

impl Api {
    async fn call(
        &self,
        method: Method,
        path: &str,
        body: Option<&Value>,
    ) -> Result<(StatusCode, Value)> {
        let request = Request::builder()
            .method(method)
            .uri(path)
            .header(header::AUTHORIZATION, format!("Bearer {}", self.key))
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))?;
        let response = self.router.clone().oneshot(request).await?;
        let status = response.status();
        let content = to_bytes(response.into_body(), LARGEST_ANSWER).await?;
        Ok((status, serde_json::from_slice(&content).unwrap_or_default()))
    }

    async fn create(&self, path: &str, body: Option<&Value>) -> Result<()> {
        let (status, answer) = self.call(Method::POST, path, body).await?;
        ensure!(
            status.is_success(),
            "{path} answered {status}: {}",
            answer["message"].as_str().unwrap_or("no reason given")
        );
        Ok(())
    }

    async fn add(&self, path: &str, id: &str, body: &Value) -> Result<bool> {
        let (status, _) = self
            .call(Method::GET, &format!("{path}/{id}"), None)
            .await?;
        match status {
            StatusCode::OK => Ok(false),
            StatusCode::NOT_FOUND => {
                self.create(path, Some(body)).await?;
                Ok(true)
            }
            other => bail!("{path}/{id} answered {other}"),
        }
    }

    async fn add_domain(&self, name: &str) -> Result<bool> {
        let (_, domains) = self.call(Method::GET, "/domains?limit=100", None).await?;
        let mut known = domains["data"].as_array().into_iter().flatten();
        if known.any(|domain| domain["name"] == name) {
            return Ok(false);
        }
        self.create("/domains", Some(&json!({"name": name})))
            .await?;
        Ok(true)
    }

    async fn add_template(&self, template: &Value) -> Result<bool> {
        let alias = template["alias"].as_str().unwrap_or_default();
        let added = self.add("/templates", alias, template).await?;
        if added {
            self.create(&format!("/templates/{alias}/publish"), None)
                .await?;
        }
        Ok(added)
    }
}

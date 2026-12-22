use flare_core::{App, Principal, Result, config::Config};
use flare_delivery::request::MAX_RECIPIENTS;
use serde_json::{Value, json};

const SMTP_USER: &str = "flare";

pub async fn add(app: &App, principal: &Principal, view: &mut Value) -> Result<()> {
    let tenant = principal.tenant;
    let (organization, environment): (String, String) = sqlx::query_as(
        "select o.name, coalesce(e.label, e.name) from organizations o
         join environments e on e.org_id = o.id where o.id = $1 and e.id = $2",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .fetch_one(&app.db)
    .await?;
    let config = &app.config;
    view["organization"] = json!({"id": tenant.org_id, "name": organization});
    view["environment"] = json!({
        "id": tenant.environment_id,
        "name": environment,
        "production": principal.production,
    });
    view["api"] = json!({
        "url": config.public_api_url,
        "region": config.region,
        "requests_per_second": config.rate_limit,
        "burst": config.rate_burst,
        "max_request_bytes": config.body_limit_bytes,
        "max_email_bytes": config.mime_max_bytes,
        "max_attachment_bytes": config.attachment_max_bytes,
        "log_retention_days": config.log_retention_days,
    });
    view["smtp"] = smtp(config);
    view["webhooks"] = json!({
        "signature": "HMAC-SHA256",
        "headers": ["svix-id", "svix-timestamp", "svix-signature"],
        "signed_content": "{svix-id}.{svix-timestamp}.{body}",
        "secret_prefix": "whsec_",
    });
    Ok(())
}

fn smtp(config: &Config) -> Value {
    let Some(port) = config.submission_smtp_port else {
        return Value::Null;
    };
    json!({
        "host": config.helo_name,
        "port": port,
        "tls": if config.smtp_tls_cert.is_some() { "starttls" } else { "none" },
        "username": SMTP_USER,
        "max_recipients": MAX_RECIPIENTS,
        "max_message_bytes": config.mime_max_bytes,
    })
}

use flare_core::{App, Tenant, config::DeliveryMode, db::Tx};

#[derive(Clone, Debug)]
pub struct EnvironmentSettings {
    pub delivery_mode: DeliveryMode,
    pub redirect_to: Option<String>,
    pub store_content: bool,
    pub content_retention_days: Option<i32>,
    pub default_from: Option<String>,
    pub default_reply_to: Option<String>,
    pub log_bodies: bool,
    pub log_retention_days: Option<i32>,
}

#[derive(sqlx::FromRow)]
struct SettingsRow {
    delivery_mode: Option<String>,
    redirect_to: Option<String>,
    store_content: bool,
    content_retention_days: Option<i32>,
    default_from: Option<String>,
    default_reply_to: Option<String>,
    log_bodies: bool,
    log_retention_days: Option<i32>,
}

impl EnvironmentSettings {
    pub async fn load(app: &App, tx: &mut Tx, tenant: Tenant) -> anyhow::Result<Self> {
        let row: Option<SettingsRow> = sqlx::query_as(
            "select delivery_mode, redirect_to, store_content, content_retention_days,
                default_from, default_reply_to, log_bodies, log_retention_days
             from environment_settings where org_id = $1 and environment_id = $2",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .fetch_optional(&mut **tx)
        .await?;
        let row = row.unwrap_or(SettingsRow {
            delivery_mode: None,
            redirect_to: None,
            store_content: true,
            content_retention_days: None,
            default_from: None,
            default_reply_to: None,
            log_bodies: true,
            log_retention_days: None,
        });
        Ok(Self {
            delivery_mode: match row.delivery_mode {
                Some(mode) => mode.parse()?,
                None => app.config.default_delivery_mode,
            },
            redirect_to: row.redirect_to,
            store_content: row.store_content,
            content_retention_days: row.content_retention_days,
            default_from: row.default_from,
            default_reply_to: row.default_reply_to,
            log_bodies: row.log_bodies,
            log_retention_days: row.log_retention_days,
        })
    }
}

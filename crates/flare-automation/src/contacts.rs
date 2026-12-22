use chrono::{DateTime, Utc};
use flare_core::{App, Result, Tenant, consent, db::Tx, opt_outs, outbox};
use serde_json::{Map, Value, json};
use uuid::Uuid;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Contact {
    pub id: Uuid,
    pub email: String,
    pub first_name: String,
    pub last_name: String,
    pub properties: Value,
    pub unsubscribed: bool,
    pub deleted_at: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

impl Contact {
    pub fn sample(email: &str) -> Self {
        Self {
            id: Uuid::nil(),
            email: email.to_owned(),
            first_name: String::new(),
            last_name: String::new(),
            properties: json!({}),
            unsubscribed: false,
            deleted_at: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        }
    }

    pub fn properties(&self, fallbacks: &Map<String, Value>) -> Map<String, Value> {
        let mut merged = fallbacks.clone();
        let own = self.properties.as_object().into_iter().flatten();
        merged.extend(
            own.filter(|(_, value)| !value.is_null())
                .map(|(name, value)| (name.clone(), value.clone())),
        );
        merged
    }

    pub fn describe(&self, fallbacks: &Map<String, Value>) -> Value {
        json!({
            "id": self.id,
            "email": self.email,
            "first_name": self.first_name,
            "last_name": self.last_name,
            "unsubscribed": self.unsubscribed,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "properties": self.properties(fallbacks),
        })
    }
}

pub async fn load(tx: &mut Tx, id: Uuid) -> sqlx::Result<Option<Contact>> {
    sqlx::query_as("select id, email, first_name, last_name, properties, unsubscribed, deleted_at, created_at, updated_at from contacts where id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await
}

pub async fn load_for_update(tx: &mut Tx, id: Uuid) -> sqlx::Result<Option<Contact>> {
    sqlx::query("select id from contacts where id = $1 for no key update")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    load(tx, id).await
}

pub async fn load_by_email(tx: &mut Tx, email: &str) -> sqlx::Result<Option<Contact>> {
    let id: Option<Uuid> = sqlx::query_scalar(
        "select id from contacts where email = lower($1) and deleted_at is null",
    )
    .bind(email)
    .fetch_optional(&mut **tx)
    .await?;
    match id {
        Some(id) => load(tx, id).await,
        None => Ok(None),
    }
}

pub async fn fallbacks(tx: &mut Tx) -> sqlx::Result<Map<String, Value>> {
    let rows: Vec<(String, Value)> =
        sqlx::query_as("select name, fallback from contact_properties where fallback is not null")
            .fetch_all(&mut **tx)
            .await?;
    Ok(rows.into_iter().collect())
}

pub async fn find_or_create(
    app: &App,
    tx: &mut Tx,
    tenant: Tenant,
    email: &str,
    source: impl Into<consent::Source>,
) -> Result<Uuid> {
    if let Some(contact) = load_by_email(tx, email).await? {
        return Ok(contact.id);
    }
    consent::given_by(tx, source).await?;
    let opted_out = opt_outs::is_remembered(app, tx, tenant, email).await?;
    let created: Option<Uuid> = sqlx::query_scalar(
        "insert into contacts(org_id, environment_id, email, unsubscribed) values ($1, $2, lower($3), $4)
         on conflict (org_id, environment_id, email) do update
            set first_name = '', last_name = '', properties = '{}', deleted_at = null,
                unsubscribed = contacts.unsubscribed or excluded.unsubscribed, created_at = now(), updated_at = now()
            where contacts.deleted_at is not null
         returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(email)
    .bind(opted_out)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(id) = created else {
        return Ok(
            sqlx::query_scalar("select id from contacts where email = lower($1)")
                .bind(email)
                .fetch_one(&mut **tx)
                .await?,
        );
    };
    emit(tx, tenant, "contact.created", id, None).await?;
    Ok(id)
}

pub async fn emit(
    tx: &mut Tx,
    tenant: Tenant,
    kind: &str,
    id: Uuid,
    run_id: Option<Uuid>,
) -> sqlx::Result<()> {
    let data: Value = sqlx::query_scalar(
        "select jsonb_build_object(
            'id', c.id, 'audience_id', s.ids -> 0, 'segment_ids', s.ids,
            'created_at', c.created_at, 'updated_at', c.updated_at, 'email', c.email,
            'first_name', nullif(c.first_name, ''), 'last_name', nullif(c.last_name, ''),
            'unsubscribed', c.unsubscribed)
            || case when $2::uuid is null then '{}' else jsonb_build_object('automation_run_id', $2) end
         from contacts c cross join lateral (
            select coalesce(jsonb_agg(m.list_id order by m.created_at, m.list_id), '[]') as ids
            from contact_list_members m join contact_lists l on l.id = m.list_id where m.contact_id = c.id) s
         where c.id = $1",
    )
    .bind(id)
    .bind(run_id)
    .fetch_one(&mut **tx)
    .await?;
    outbox::emit(tx, tenant, kind, data).await.map(|_| ())
}

use crate::{
    events::{self, Source},
    input::{Segments, nullable},
    threading::bare,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Listing, Page, Params, Principal, Result,
    config::DeliveryMode,
    crypto::random_bytes,
    db::Tx,
    error::violates,
    input::included,
    page::{Cursor, PageQuery},
};
use flare_delivery::EnvironmentSettings;
use flare_mail::address::{Mailbox, domain_of};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_NAME: usize = 64;
const MAX_FROM_NAME: usize = 78;

#[derive(Clone, Debug, sqlx::FromRow)]
pub struct Inbox {
    pub id: Uuid,
    pub email_address: String,
    pub receiving_address: Option<String>,
    pub from_name: Option<String>,
    pub agent_id: Uuid,
    pub agent_instructions: Option<String>,
    pub agent_tone: Option<String>,
    pub agent_actions: Vec<String>,
    pub agent_auto_send: bool,
    pub agent_include_read: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Overview {
    id: Uuid,
    name: String,
    email_address: String,
    #[serde(skip_serializing)]
    domain_id: Uuid,
    #[serde(skip_serializing)]
    receiving_address: Option<String>,
    from_name: Option<String>,
    unread: i64,
    #[serde(skip_serializing)]
    drafts: i64,
    last_received: Option<DateTime<Utc>>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

const OVERVIEW: &str = "select inboxes.id, inboxes.name, inboxes.email_address, inboxes.domain_id,
    inboxes.receiving_address, inboxes.from_name, inboxes.created_at, inboxes.updated_at,
    (select count(*) from inbox_threads t where t.inbox_id = inboxes.id and t.folder = 'inbox'
        and exists(select 1 from inbox_emails e where e.thread_id = t.id and not e.read)) as unread,
    (select count(*) from inbox_drafts d where d.inbox_id = inboxes.id and d.email_id is null) as drafts,
    (select max(e.received_at) from inbox_emails e join inbox_threads t on t.id = e.thread_id
        where e.inbox_id = inboxes.id and e.direction = 'inbound' and t.folder = 'inbox') as last_received
    from inboxes where true";

impl Overview {
    fn full(self) -> Value {
        json!({
            "object": "inbox",
            "id": self.id,
            "name": self.name,
            "email_address": self.email_address,
            "domain_id": self.domain_id,
            "receiving_address": self.receiving_address,
            "from_name": self.from_name,
            "unread": self.unread,
            "drafts": self.drafts,
            "last_received": self.last_received,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        })
    }
}

impl Inbox {
    pub fn sender(&self) -> String {
        crate::message::display(self.from_name.as_deref(), &self.email_address)
    }

    pub fn is_me(&self, address: &str) -> bool {
        let address = bare(address);
        address == self.email_address || self.receiving_address.as_ref() == Some(&address)
    }
}

pub async fn describe(tx: &mut Tx, id: Uuid) -> sqlx::Result<Option<Value>> {
    let mut query = QueryBuilder::new(OVERVIEW);
    query.push(" and inboxes.id = ").push_bind(id);
    let overview: Option<Overview> = query.build_query_as().fetch_optional(&mut **tx).await?;
    Ok(overview.map(Overview::full))
}

pub async fn find(tx: &mut Tx, principal: &Principal, reference: &str) -> Result<Inbox> {
    let (id, address) = if reference.contains('@') {
        let address = Mailbox::parse(reference)
            .map_err(|_| ApiError::validation("The inbox email address is invalid."))?;
        (None, Some(address.address))
    } else {
        let id = reference.parse::<Uuid>().map_err(|_| {
            ApiError::validation("The `inbox_id` must be a valid UUID or an email address.")
        })?;
        (Some(id), None)
    };
    sqlx::query_as(
        "select id, email_address, receiving_address, from_name, agent_id,
            agent_instructions, agent_tone, agent_actions, agent_auto_send, agent_include_read
         from inboxes where (id = $1 or email_address = $2) and ($3::uuid is null or domain_id = $3)",
    )
    .bind(id)
    .bind(address)
    .bind(principal.domain_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Inbox"))
}

#[derive(Debug, Deserialize)]
pub struct Create {
    email_address: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    from_name: Option<String>,
    #[serde(default)]
    forwarding: bool,
}

fn inbox_address(value: &str) -> Result<String> {
    let value = value.trim().to_lowercase();
    let local = value.rsplit_once('@').map_or("", |(local, _)| local);
    let allowed = local
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"._%-".contains(&byte));
    match Mailbox::parse(&value) {
        Ok(mailbox) if allowed && mailbox.name.is_none() => Ok(mailbox.address),
        _ => Err(ApiError::validation(
            "The `email_address` must be an address such as `support@example.com`, using only letters, numbers and `. _ % -` before the `@`.",
        )),
    }
}

fn inbox_name(value: &str) -> Result<String> {
    let name = value.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.contains(char::is_control) {
        return Err(ApiError::validation(
            "The `name` must have between 1 and 64 characters.",
        ));
    }
    Ok(name.to_owned())
}

async fn from_name(tx: &mut Tx, value: &str) -> Result<Option<String>> {
    let name = value.trim();
    if name.chars().count() > MAX_FROM_NAME
        || name.contains([':', '<', '>'])
        || name.contains(char::is_control)
    {
        return Err(ApiError::validation(
            "The `from_name` must be a plain name of at most 78 characters without a colon, `<` or `>`.",
        ));
    }
    for word in name.split_whitespace().filter(|word| word.contains('@')) {
        let domain = domain_of(word)
            .trim_matches(|c: char| !c.is_alphanumeric())
            .to_lowercase();
        let verified: bool = sqlx::query_scalar(
            "select exists(select 1 from domains where name = $1 and status = 'verified' and sending)",
        )
        .bind(domain)
        .fetch_one(&mut **tx)
        .await?;
        if !verified {
            return Err(ApiError::validation(
                "An email address inside the `from_name` must be on a domain you have verified for sending.",
            ));
        }
    }
    Ok((!name.is_empty()).then(|| name.to_owned()))
}

async fn owning_domain(
    tx: &mut Tx,
    principal: &Principal,
    address: &str,
    forwarding: bool,
    captured: bool,
) -> Result<Uuid> {
    let name = domain_of(address);
    let domain: Option<(Uuid, bool, bool)> = sqlx::query_as(
        "select id, status = 'verified' and sending, receiving from domains where name = $1 for share",
    )
    .bind(name)
    .fetch_optional(&mut **tx)
    .await?;
    let (id, sending, receiving) = domain.ok_or_else(|| {
        ApiError::validation(format!("The `{name}` domain is not one of your domains."))
            .hint("Add it with POST /domains and publish its DNS records.")
    })?;
    principal.require_send(id)?;
    if captured {
        return Ok(id);
    }
    if !sending {
        return Err(ApiError::validation(format!(
            "The `{name}` domain is not verified for sending."
        ))
        .hint("Publish its DNS records, then call POST /domains/{id}/verify. To try inboxes without DNS, set the environment's delivery mode to `capture`."));
    }
    if !receiving && !forwarding {
        return Err(ApiError::validation(format!(
            "The `{name}` domain does not have receiving enabled."
        ))
        .hint("Enable receiving on the domain, or set `forwarding` to true to get an address you can forward mail to."));
    }
    Ok(id)
}

async fn new_receiving_address(tx: &mut Tx, captured: bool) -> Result<String> {
    let domain: Option<String> = sqlx::query_scalar(
        "select name from domains where $1 or (status = 'verified' and receiving)
         order by status = 'verified' and receiving desc, created_at, id limit 1",
    )
    .bind(captured)
    .fetch_optional(&mut **tx)
    .await?;
    let domain = domain.ok_or_else(|| {
        ApiError::validation("Forwarding needs a verified domain with receiving enabled.").hint(
            "Enable receiving on any of your domains, for example a subdomain used only for this.",
        )
    })?;
    let local = Uuid::from_bytes(random_bytes()).simple().to_string();
    Ok(format!("in-{local}@{domain}"))
}

pub async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    let tenant = principal.tenant;
    let address = inbox_address(&body.email_address)?;
    let name = match body.name.as_deref() {
        Some(name) => inbox_name(name)?,
        None => address.clone(),
    };
    let mut tx = app.tenant(tenant).await?;
    let settings = EnvironmentSettings::load(&app, &mut tx, tenant).await?;
    let captured = settings.delivery_mode == DeliveryMode::Capture;
    let domain_id = owning_domain(&mut tx, &principal, &address, body.forwarding, captured).await?;
    let from_name = from_name(&mut tx, body.from_name.as_deref().unwrap_or_default()).await?;
    let receiving_address = if body.forwarding {
        Some(new_receiving_address(&mut tx, captured).await?)
    } else {
        None
    };
    let inserted: sqlx::Result<Uuid> = sqlx::query_scalar(
        "insert into inboxes(org_id, environment_id, domain_id, email_address, receiving_address, name, from_name)
         values ($1, $2, $3, $4, $5, $6, $7) returning id",
    )
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(domain_id)
    .bind(&address)
    .bind(receiving_address)
    .bind(name)
    .bind(from_name)
    .fetch_one(&mut *tx)
    .await;
    let id = inserted.map_err(|error| {
        if violates(&error, "inboxes_email_address") {
            ApiError::conflict(
                "validation_error",
                format!("An inbox for `{address}` already exists."),
            )
        } else {
            error.into()
        }
    })?;
    events::inbox(&mut tx, tenant, "inbox.created", Source::of(&principal), id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "inbox", "id": id})),
    ))
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    include: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Found {
    #[serde(flatten)]
    listing: Listing<Overview>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unread_total: Option<i64>,
}

async fn unread_total(tx: &mut Tx, domain_id: Option<Uuid>) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "select count(*) from inbox_threads t join inboxes i on i.id = t.inbox_id
         where t.folder = 'inbox' and ($1::uuid is null or i.domain_id = $1)
            and exists(select 1 from inbox_emails e where e.thread_id = t.id and not e.read)",
    )
    .bind(domain_id)
    .fetch_one(&mut **tx)
    .await
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<ListQuery>,
) -> Result<Json<Found>> {
    let include = included(query.include.as_deref(), &["unread_total"])?;
    let page = Page::try_from(PageQuery {
        limit: query.limit,
        after: query.after,
        before: query.before,
    })?;
    let mut tx = app.tenant(principal.tenant).await?;
    if let Cursor::After(id) | Cursor::Before(id) = page.cursor {
        find(&mut tx, &principal, &id.to_string()).await?;
    }
    let mut query = QueryBuilder::new(OVERVIEW);
    if let Some(domain_id) = principal.domain_id {
        query.push(" and inboxes.domain_id = ").push_bind(domain_id);
    }
    page.push(&mut query, "inboxes");
    let rows = query.build_query_as().fetch_all(&mut *tx).await?;
    let unread_total = match include.is_empty() {
        true => None,
        false => Some(unread_total(&mut tx, principal.domain_id).await?),
    };
    tx.commit().await?;
    Ok(Json(Found {
        listing: page.finish(rows),
        unread_total,
    }))
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = find(&mut tx, &principal, &inbox).await?;
    let described = describe(&mut tx, inbox.id).await?;
    tx.commit().await?;
    described
        .map(Json)
        .ok_or_else(|| ApiError::not_found("Inbox"))
}

#[derive(Debug, Deserialize)]
pub struct Update {
    #[serde(default)]
    name: Option<String>,
    #[serde(default, deserialize_with = "nullable")]
    from_name: Option<Option<String>>,
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    if body.name.is_none() && body.from_name.is_none() {
        return Err(ApiError::validation("Provide `name` or `from_name`."));
    }
    let name = body.name.as_deref().map(inbox_name).transpose()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = find(&mut tx, &principal, &inbox).await?;
    let sender_name = match &body.from_name {
        Some(value) => from_name(&mut tx, value.as_deref().unwrap_or_default()).await?,
        None => inbox.from_name,
    };
    sqlx::query(
        "update inboxes set name = coalesce($2, name), from_name = $3, updated_at = now() where id = $1",
    )
    .bind(inbox.id)
    .bind(name)
    .bind(sender_name)
    .execute(&mut *tx)
    .await?;
    let source = Source::of(&principal);
    events::inbox(&mut tx, principal.tenant, "inbox.updated", source, inbox.id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(json!({"object": "inbox", "id": inbox.id})))
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = find(&mut tx, &principal, &inbox).await?;
    sqlx::query("delete from inboxes where id = $1")
        .bind(inbox.id)
        .execute(&mut *tx)
        .await?;
    let source = Source::of(&principal);
    events::inbox(&mut tx, principal.tenant, "inbox.deleted", source, inbox.id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "inbox", "id": inbox.id, "deleted": true}),
    ))
}

use crate::{audit, contacts, input::Reference};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::post,
};
use flare_core::{ApiError, App, Principal, Result, db::Tx, opt_outs};
use flare_delivery::{purge, submit::change_schedule};
use serde_json::{Value, json};
use uuid::Uuid;

const PURGE: usize = 200;
const DOMAIN: &str = "erased.invalid";

pub fn router() -> Router<App> {
    Router::new().route("/contacts/{contact}/erase", post(erase))
}

struct Person {
    id: Uuid,
    addresses: Vec<String>,
    active: bool,
    opted_out: bool,
}

impl Person {
    async fn find(tx: &mut Tx, contact: &Reference) -> Result<Self> {
        let (id, email) = match contact {
            Reference::Id(id) => (Some(id), None),
            Reference::Email(email) => (None, Some(email)),
        };
        let found: Option<(Uuid, String, bool, bool)> = sqlx::query_as(
            "select id, email, deleted_at is null, unsubscribed from contacts
             where (id = $1 or email = $2) and email <> 'erased-' || id || '@' || $3 for update",
        )
        .bind(id)
        .bind(email)
        .bind(DOMAIN)
        .fetch_optional(&mut **tx)
        .await?;
        let (id, email, active, opted_out) = found.ok_or_else(|| ApiError::not_found("Contact"))?;
        let addresses = sqlx::query_scalar(
            "select $2 union select r.address from messages m
             join message_recipients r on r.org_id = m.org_id and r.environment_id = m.environment_id and r.message_id = m.id
             where m.contact_id = $1",
        )
        .bind(id)
        .bind(email)
        .fetch_all(&mut **tx)
        .await?;
        Ok(Self {
            id,
            addresses,
            active,
            opted_out,
        })
    }

    fn placeholder(&self) -> String {
        format!("erased-{}@{DOMAIN}", self.id)
    }

    fn pattern(&self) -> String {
        let addresses: Vec<String> = self.addresses.iter().map(|text| literal(text)).collect();
        format!(
            r"(?<![a-z0-9._%+-])(?:{})(?![a-z0-9-]|\.[a-z0-9])",
            addresses.join("|")
        )
    }
}

fn literal(address: &str) -> String {
    let mut pattern = String::new();
    for letter in address.chars() {
        match letter {
            '@' => pattern.push_str("(?:@|%40)"),
            '+' => pattern.push_str(r"(?:\+|%2B)"),
            _ if letter.is_alphanumeric() || letter == '_' => pattern.push(letter),
            _ => {
                pattern.push('\\');
                pattern.push(letter);
            }
        }
    }
    pattern
}

#[derive(sqlx::FromRow)]
struct Email {
    id: Uuid,
    finished: bool,
    purged: bool,
    cancelable: bool,
}

async fn emails(tx: &mut Tx, person: &Person) -> Result<Vec<Email>> {
    Ok(sqlx::query_as(
        "select m.id, m.delivery_finished_at is not null as finished, m.content_purged_at is not null as purged,
            m.delivery_started_at is null and not exists (select 1 from message_recipients o
                where o.org_id = m.org_id and o.environment_id = m.environment_id and o.message_id = m.id
                    and o.address <> all($1)) as cancelable
         from messages m where m.id in (select message_id from message_recipients where address = any($1))",
    )
    .bind(&person.addresses)
    .fetch_all(&mut **tx)
    .await?)
}

fn busy(count: usize) -> ApiError {
    ApiError::conflict(
        "emails_in_progress",
        format!("{count} emails to this contact are being delivered right now."),
    )
    .hint("Nothing was erased. Send the request again when they are delivered.")
}

async fn withdraw(app: &App, principal: &Principal, contact: &Reference) -> Result<()> {
    let mut tx = app.tenant(principal.tenant).await?;
    let person = Person::find(&mut tx, contact).await?;
    let emails = emails(&mut tx, &person).await?;
    tx.commit().await?;
    let blocking = emails
        .iter()
        .filter(|email| !email.finished && !email.cancelable)
        .count();
    if blocking > 0 {
        return Err(busy(blocking));
    }
    for email in emails.iter().filter(|email| !email.finished) {
        change_schedule(app, principal, email.id, None).await?;
    }
    let kept: Vec<Uuid> = emails
        .iter()
        .filter(|email| !email.purged)
        .map(|email| email.id)
        .collect();
    for ids in kept.chunks(PURGE) {
        purge(app, ids).await.map_err(ApiError::internal)?;
    }
    Ok(())
}

async fn scrub_emails(tx: &mut Tx, person: &Person, ids: &[Uuid]) -> Result<()> {
    let placeholder = person.placeholder();
    let pattern = person.pattern();
    for statement in [
        "update messages m set subject = '[erased]', error = regexp_replace(error, $2, $3, 'gi'),
            request = (request - array['headers', 'template', 'variables']) || '{\"subject\": \"[erased]\"}' || coalesce(
                (select jsonb_object_agg(field.key, (select coalesce(jsonb_agg(case when entry ~* $2 then $3 else entry end), '[]')
                    from jsonb_array_elements_text(field.value) as entry))
                 from jsonb_each(m.request) as field
                 where field.key in ('to', 'cc', 'bcc') and jsonb_typeof(field.value) = 'array'), '{}')
         where id = any($1)",
        "update transport_attempts set recipients = regexp_replace(recipients::text, $2, $3, 'gi')::jsonb,
            provider_ids = regexp_replace(provider_ids::text, $2, $3, 'gi')::jsonb,
            diagnostics = regexp_replace(diagnostics::text, $2, $3, 'gi')::jsonb,
            error = regexp_replace(error, $2, $3, 'gi')
         where message_id = any($1)",
        "update smtp_exchanges set reply = regexp_replace(reply, $2, $3, 'gi'),
            steps = regexp_replace(steps::text, $2, $3, 'gi')::jsonb
         where message_id = any($1)",
    ] {
        sqlx::query(statement)
            .bind(ids)
            .bind(&pattern)
            .bind(&placeholder)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query(
        "insert into message_recipients(org_id, environment_id, message_id, address, kind, status, sent_at, delivered_at,
            opened_at, clicked_at, bounced_at, complained_at, open_count, click_count, error)
         select org_id, environment_id, message_id, $3, kind, status, sent_at, delivered_at,
            opened_at, clicked_at, bounced_at, complained_at, open_count, click_count, regexp_replace(error, $4, $3, 'gi')
         from message_recipients where message_id = any($1) and address = any($2) on conflict do nothing",
    )
    .bind(ids)
    .bind(&person.addresses)
    .bind(&placeholder)
    .bind(&pattern)
    .execute(&mut **tx)
    .await?;
    for statement in [
        "update sending_quota set recipient = $3 where message_id = any($1) and recipient = any($2)",
        "update delivery_events set recipient = $3, data = data #- '{open,ipAddress}' #- '{open,userAgent}'
            #- '{click,ipAddress}' #- '{click,userAgent}'
         where message_id = any($1) and recipient = any($2)",
    ] {
        sqlx::query(statement)
            .bind(ids)
            .bind(&person.addresses)
            .bind(&placeholder)
            .execute(&mut **tx)
            .await?;
    }
    for statement in [
        "delete from message_recipients where message_id = any($1) and address = any($2)",
        "delete from soft_bounces where message_id = any($1) and address = any($2)",
    ] {
        sqlx::query(statement)
            .bind(ids)
            .bind(&person.addresses)
            .execute(&mut **tx)
            .await?;
    }
    sqlx::query(
        "update delivery_events set data = regexp_replace(data::text, $2, $3, 'gi')::jsonb,
            source_id = regexp_replace(source_id, $2, $3, 'gi')
         where message_id = any($1) and (data::text ~* $2 or source_id ~* $2)",
    )
    .bind(ids)
    .bind(&pattern)
    .bind(&placeholder)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn scrub_webhooks(tx: &mut Tx, person: &Person, ids: &[Uuid]) -> Result<u64> {
    let ids: Vec<String> = ids.iter().map(Uuid::to_string).collect();
    let events: Vec<Uuid> = sqlx::query_scalar(
        "update event_outbox set data = jsonb_strip_nulls(jsonb_build_object('id', data -> 'id', 'email_id', data -> 'email_id'))
         where data ->> 'email_id' = any($1) or data ->> 'email' = any($2) or (type like 'contact.%' and data ->> 'id' = $3)
         returning id",
    )
    .bind(&ids)
    .bind(&person.addresses)
    .bind(person.id.to_string())
    .fetch_all(&mut **tx)
    .await?;
    for statement in [
        "update webhook_deliveries set payload = jsonb_build_object('type', payload::jsonb -> 'type',
            'created_at', payload::jsonb -> 'created_at', 'data', jsonb_strip_nulls(jsonb_build_object(
                'id', payload::jsonb #> '{data,id}', 'email_id', payload::jsonb #> '{data,email_id}')))::text
         where event_id = any($1)",
        "update webhook_attempts a set response_excerpt = null from webhook_deliveries d
         where d.id = a.delivery_id and d.event_id = any($1)",
    ] {
        sqlx::query(statement)
            .bind(&events)
            .execute(&mut **tx)
            .await?;
    }
    Ok(events.len() as u64)
}

async fn scrub_logs(tx: &mut Tx, person: &Person) -> Result<u64> {
    let pattern = person.pattern();
    let logs = sqlx::query(
        "update request_logs set path = regexp_replace(path, $1, $3, 'gi'),
            request_body = '{\"body\": \"[ERASED]\", \"query\": {}}', response_body = '\"[ERASED]\"'
         where path ~* $2 or request_body::text ~* $2 or response_body::text ~* $2",
    )
    .bind(&pattern)
    .bind(format!("{pattern}|{}", person.id))
    .bind(person.placeholder())
    .execute(&mut **tx)
    .await?;
    Ok(logs.rows_affected())
}

async fn scrub_contact(tx: &mut Tx, person: &Person) -> Result<(u64, u64)> {
    let lines = sqlx::query(
        "update contact_import_errors set email = null, message = '[erased]' where lower(email) = any($1)",
    )
    .bind(&person.addresses)
    .execute(&mut **tx)
    .await?;
    for statement in [
        "update automation_steps set output = null, error = null
         where run_id in (select id from automation_runs where contact_id = $1)",
        "update automation_runs set error = null where contact_id = $1",
        "update broadcast_recipients set error = null where contact_id = $1",
        "delete from contact_list_members where contact_id = $1",
        "delete from contact_topic_preferences where contact_id = $1",
    ] {
        sqlx::query(statement)
            .bind(person.id)
            .execute(&mut **tx)
            .await?;
    }
    let events = sqlx::query("update automation_events set data = '{}' where contact_id = $1")
        .bind(person.id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "update contacts set email = $2, first_name = '', last_name = '', properties = '{}', unsubscribed = true,
            deleted_at = coalesce(deleted_at, now()), updated_at = now()
         where id = $1",
    )
    .bind(person.id)
    .bind(person.placeholder())
    .execute(&mut **tx)
    .await?;
    Ok((lines.rows_affected(), events.rows_affected()))
}

async fn kept(tx: &mut Tx, person: &Person) -> Result<Value> {
    Ok(sqlx::query_scalar(
        "select jsonb_build_object(
            'suppression', (select reason from suppressions where address = any($1) limit 1),
            'audit_logs', (select count(*) from audit_logs where metadata ->> 'email' = any($1)),
            'received_emails', (select count(*) from inbound_messages where lower(sender_address) = any($1)),
            'subscribers', (select count(*) from subscribers where lower(profile ->> 'email') = any($1)))",
    )
    .bind(&person.addresses)
    .fetch_one(&mut **tx)
    .await?)
}

async fn erase(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
) -> Result<Json<Value>> {
    let contact = Reference::parse(&contact)?;
    withdraw(&app, &principal, &contact).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let person = Person::find(&mut tx, &contact).await?;
    let emails = emails(&mut tx, &person).await?;
    let blocking = emails.iter().filter(|email| !email.purged).count();
    if blocking > 0 {
        return Err(busy(blocking));
    }
    let ids: Vec<Uuid> = emails.iter().map(|email| email.id).collect();
    let mut kept = kept(&mut tx, &person).await?;
    kept["opt_out"] = person.opted_out.into();
    if person.opted_out {
        opt_outs::remember(&app, &mut tx, principal.tenant, &person.addresses).await?;
    }
    scrub_emails(&mut tx, &person, &ids).await?;
    let webhook_events = scrub_webhooks(&mut tx, &person, &ids).await?;
    let request_logs = scrub_logs(&mut tx, &person).await?;
    let (import_errors, automation_events) = scrub_contact(&mut tx, &person).await?;
    if person.active {
        contacts::emit(&mut tx, principal.tenant, "contact.deleted", &[person.id]).await?;
    }
    audit::record(&mut tx, &principal, "contact.erased", person.id, json!({})).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "contact_erasure",
        "id": person.id,
        "removed": {
            "emails": ids.len(), "webhook_events": webhook_events, "request_logs": request_logs,
            "import_errors": import_errors, "automation_events": automation_events,
        },
        "kept": kept,
    })))
}

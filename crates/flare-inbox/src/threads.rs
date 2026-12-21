use crate::{
    events::{self, Source},
    inboxes::{self, Inbox},
    input::{Period, Segments, like, list as values, period},
    labels,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Body, Job, Listing, Page, Params, Principal, Result, Tenant,
    db::Tx,
    page::{Cursor, PageQuery},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder, types::Json as Stored};
use std::{collections::BTreeSet, time::Duration};
use uuid::Uuid;

const FOLDERS: [&str; 5] = ["inbox", "archive", "spam", "sent", "trash"];
const MAX_QUERY: usize = 256;
const MAX_WORDS: usize = 32;
const MAX_LABELS: usize = 50;
const PURGE_BATCH: i64 = 100;

const EMAIL_FOLDER: &str =
    "case when m.direction = 'outbound' and inbox_threads.folder in ('inbox', 'archive', 'sent')
    then 'sent' else inbox_threads.folder end";

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Thread {
    pub id: Uuid,
    subject: Option<String>,
    from: Option<String>,
    to: Vec<String>,
    cc: Vec<String>,
    bcc: Vec<String>,
    labels: Stored<Value>,
    email_count: i64,
    has_attachment: bool,
    has_draft: bool,
    read: bool,
    received_at: DateTime<Utc>,
    folder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    matched_email_id: Option<Uuid>,
}

#[derive(Debug, Default, Deserialize)]
pub struct Query {
    folders: Option<String>,
    labels: Option<String>,
    read: Option<bool>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
    query: Option<String>,
    from: Option<String>,
    to: Option<String>,
    cc: Option<String>,
    bcc: Option<String>,
    has_attachment: Option<bool>,
    start_date: Option<String>,
    end_date: Option<String>,
}

struct Filter {
    folders: Vec<String>,
    labels: BTreeSet<Uuid>,
    read: Option<bool>,
    email: Option<EmailFilter>,
}

#[derive(Default, PartialEq)]
struct EmailFilter {
    query: Option<String>,
    people: Vec<(&'static str, Vec<String>)>,
    has_attachment: Option<bool>,
    period: Period,
}

impl Filter {
    fn read(query: &Query) -> Result<Self> {
        let labels = parse_labels(query.labels.as_deref())?;
        Ok(Self {
            folders: parse_folders(query.folders.as_deref(), !labels.is_empty())?,
            labels,
            read: query.read,
            email: None,
        })
    }

    fn search(query: &Query) -> Result<Self> {
        let mut people = Vec::new();
        for (field, column, value) in [
            ("from", "array[m.sender]", &query.from),
            ("to", "m.to_addresses", &query.to),
            ("cc", "m.cc_addresses", &query.cc),
            ("bcc", "m.bcc_addresses", &query.bcc),
        ] {
            let wanted = values(field, value.as_deref())?;
            if !wanted.is_empty() {
                people.push((column, wanted.iter().map(|value| like(value)).collect()));
            }
        }
        let email = EmailFilter {
            query: query
                .query
                .as_deref()
                .map(search_text)
                .transpose()?
                .flatten(),
            people,
            has_attachment: query.has_attachment,
            period: period(query.start_date.as_deref(), query.end_date.as_deref())?,
        };
        Ok(Self {
            email: Some(email),
            ..Self::read(query)?
        })
    }
}

fn parse_folders(value: Option<&str>, labelled: bool) -> Result<Vec<String>> {
    let folders = values("folders", value)?;
    if folders.is_empty() {
        let default: &[&str] = if labelled {
            &["inbox", "archive", "sent"]
        } else {
            &["inbox"]
        };
        return Ok(default.iter().map(|folder| (*folder).to_owned()).collect());
    }
    if folders
        .iter()
        .any(|folder| !FOLDERS.contains(&folder.as_str()))
    {
        return Err(ApiError::validation(
            "The `folders` must be any of inbox, archive, spam, sent and trash.",
        ));
    }
    Ok(folders)
}

fn parse_labels(value: Option<&str>) -> Result<BTreeSet<Uuid>> {
    let labels = value
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(str::parse)
        .collect::<Result<BTreeSet<Uuid>, _>>()
        .map_err(|_| ApiError::validation("The `labels` must be valid UUIDs."))?;
    if labels.len() > MAX_LABELS {
        return Err(ApiError::validation("The `labels` take at most 50 IDs."));
    }
    Ok(labels)
}

fn search_text(value: &str) -> Result<Option<String>> {
    let words: Vec<&str> = value.split_whitespace().collect();
    if value.chars().count() > MAX_QUERY || words.len() > MAX_WORDS {
        return Err(ApiError::validation(
            "The `query` can have at most 256 characters and 32 words.",
        ));
    }
    let words: Vec<String> = words
        .into_iter()
        .map(|word| match word {
            word if word.eq_ignore_ascii_case("or") => format!("\"{word}\""),
            word => word.replace('\0', ""),
        })
        .collect();
    Ok((!words.is_empty()).then(|| words.join(" ")))
}

fn push_folders(query: &mut QueryBuilder<Postgres>, folders: &[String]) {
    query.push(" and (inbox_threads.folder = any(");
    query.push_bind(folders.to_vec());
    query.push(")");
    if folders.iter().any(|folder| folder == "sent") {
        query.push(
            " or (inbox_threads.folder in ('inbox', 'archive') and exists(select 1 from inbox_emails s
                where s.thread_id = inbox_threads.id and s.direction = 'outbound'))",
        );
    }
    query.push(")");
}

fn push_email_filter(query: &mut QueryBuilder<Postgres>, filter: &EmailFilter, folders: &[String]) {
    if *filter != EmailFilter::default() {
        query.push(" and ").push(EMAIL_FOLDER).push(" = any(");
        query.push_bind(folders.to_vec()).push(")");
    }
    if let Some(text) = &filter.query {
        query.push(" and m.search @@ websearch_to_tsquery('simple', ");
        query.push_bind(text.clone()).push(")");
    }
    for (column, patterns) in &filter.people {
        query
            .push(" and exists(select 1 from unnest(")
            .push(*column);
        query.push(") as person where person ilike any(");
        query.push_bind(patterns.clone()).push("))");
    }
    if let Some(has_attachment) = filter.has_attachment {
        query
            .push(" and m.has_attachment = ")
            .push_bind(has_attachment);
    }
    if let Some(from) = filter.period.from {
        query.push(" and m.received_at >= ").push_bind(from);
    }
    if let Some(until) = filter.period.until {
        query.push(" and m.received_at <= ").push_bind(until);
    }
}

fn push_thread_filter(query: &mut QueryBuilder<Postgres>, inbox_id: Uuid, filter: &Filter) {
    query
        .push(" where inbox_threads.inbox_id = ")
        .push_bind(inbox_id);
    push_folders(query, &filter.folders);
    if !filter.labels.is_empty() {
        let labels: Vec<Uuid> = filter.labels.iter().copied().collect();
        query.push(
            " and exists(select 1 from inbox_thread_labels a where a.thread_id = inbox_threads.id and a.label_id = any(",
        );
        query.push_bind(labels).push("))");
    }
    if let Some(read) = filter.read {
        query.push(
            " and not exists(select 1 from inbox_emails u where u.thread_id = inbox_threads.id and not u.read) = ",
        );
        query.push_bind(read);
    }
}

async fn page_of(
    tx: &mut Tx,
    inbox: &Inbox,
    filter: &Filter,
    page: Page,
) -> Result<Listing<Thread>> {
    labels::check(tx, inbox.id, &filter.labels).await?;
    let mut query = QueryBuilder::new(
        "select inbox_threads.id, inbox_threads.subject, inbox_threads.folder,
            inbox_threads.last_activity_at as received_at,
            e.sender as from, coalesce(e.to_addresses, '{}') as to, coalesce(e.cc_addresses, '{}') as cc,
            coalesce(e.bcc_addresses, '{}') as bcc, coalesce(e.has_attachment, false) as has_attachment,
            (select count(*) from inbox_emails c where c.thread_id = inbox_threads.id) as email_count,
            not exists(select 1 from inbox_emails u where u.thread_id = inbox_threads.id and not u.read) as read,
            exists(select 1 from inbox_drafts d where d.thread_id = inbox_threads.id and d.email_id is null) as has_draft,
            (select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'color', l.color)
                order by l.created_at, l.id), '[]') from inbox_thread_labels a
                join inbox_labels l on l.id = a.label_id where a.thread_id = inbox_threads.id) as labels, ",
    );
    query.push(match filter.email {
        Some(_) => "matched.id as matched_email_id",
        None => "null::uuid as matched_email_id",
    });
    query.push(
        " from inbox_threads left join lateral (select * from inbox_emails e
            where e.thread_id = inbox_threads.id order by e.received_at desc, e.id desc limit 1) e on true",
    );
    if let Some(email) = &filter.email {
        query.push(
            " join lateral (select m.id from inbox_emails m where m.thread_id = inbox_threads.id",
        );
        push_email_filter(&mut query, email, &filter.folders);
        query.push(" order by ");
        if let Some(text) = &email.query {
            query.push("ts_rank(m.search, websearch_to_tsquery('simple', ");
            query.push_bind(text.clone()).push(")) desc, ");
        }
        query.push("m.received_at desc, m.id desc limit 1) matched on true");
    }
    push_thread_filter(&mut query, inbox.id, filter);
    push_cursor(tx, &mut query, inbox.id, filter, page).await?;
    let rows = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok(page.finish(rows))
}

async fn push_cursor(
    tx: &mut Tx,
    query: &mut QueryBuilder<Postgres>,
    inbox_id: Uuid,
    filter: &Filter,
    page: Page,
) -> Result<()> {
    let (id, comparison, direction) = match page.cursor {
        Cursor::Start => (None, "<", "desc"),
        Cursor::After(id) => (Some(id), "<", "desc"),
        Cursor::Before(id) => (Some(id), ">", "asc"),
    };
    if let Some(id) = id {
        let mut lookup = QueryBuilder::new("select last_activity_at from inbox_threads");
        push_thread_filter(
            &mut lookup,
            inbox_id,
            &Filter {
                folders: filter.folders.clone(),
                labels: BTreeSet::new(),
                read: None,
                email: None,
            },
        );
        lookup.push(" and id = ").push_bind(id);
        let at: Option<DateTime<Utc>> = lookup
            .build_query_scalar()
            .fetch_optional(&mut **tx)
            .await?;
        let at = at.ok_or_else(unknown_thread)?;
        query.push(" and (inbox_threads.last_activity_at, inbox_threads.id) ");
        query.push(comparison).push(" (").push_bind(at);
        query.push(", ").push_bind(id).push(")");
    }
    query
        .push(" order by inbox_threads.last_activity_at ")
        .push(direction);
    query.push(", inbox_threads.id ").push(direction);
    query.push(" limit ").push_bind(page.limit + 1);
    Ok(())
}

pub fn unknown_thread() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "Thread not found.")
}

fn page(query: &Query) -> Result<Page> {
    Page::try_from(PageQuery {
        limit: query.limit,
        after: query.after,
        before: query.before,
    })
}

async fn respond(
    app: &App,
    principal: &Principal,
    inbox: &str,
    filter: Filter,
    page: Page,
) -> Result<Json<Listing<Thread>>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, principal, inbox).await?;
    let listing = page_of(&mut tx, &inbox, &filter, page).await?;
    tx.commit().await?;
    Ok(Json(listing))
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Params(query): Params<Query>,
) -> Result<Json<Listing<Thread>>> {
    let filter = Filter::read(&query)?;
    respond(&app, &principal, &inbox, filter, page(&query)?).await
}

pub async fn search(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Params(query): Params<Query>,
) -> Result<Json<Listing<Thread>>> {
    let filter = Filter::search(&query)?;
    respond(&app, &principal, &inbox, filter, page(&query)?).await
}

pub async fn lock(tx: &mut Tx, inbox_id: Uuid, id: Uuid) -> Result<String> {
    sqlx::query_scalar(
        "select folder from inbox_threads where id = $1 and inbox_id = $2 for update",
    )
    .bind(id)
    .bind(inbox_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(unknown_thread)
}

pub async fn summary(tx: &mut Tx, id: Uuid) -> sqlx::Result<Option<Value>> {
    let thread: Option<(Option<String>, String, bool)> = sqlx::query_as(
        "select subject, folder,
            not exists(select 1 from inbox_emails e where e.thread_id = t.id and not e.read)
         from inbox_threads t where t.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((subject, folder, read)) = thread else {
        return Ok(None);
    };
    Ok(Some(json!({
        "object": "inbox_thread",
        "id": id,
        "subject": subject,
        "folder": folder,
        "labels": labels::applied(tx, id).await?,
        "read": read,
    })))
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let known: bool = sqlx::query_scalar(
        "select exists(select 1 from inbox_threads where id = $1 and inbox_id = $2)",
    )
    .bind(id)
    .bind(inbox.id)
    .fetch_one(&mut *tx)
    .await?;
    let summary = if known {
        summary(&mut tx, id).await?
    } else {
        None
    };
    tx.commit().await?;
    summary.map(Json).ok_or_else(unknown_thread)
}

#[derive(Debug, Deserialize)]
pub struct Update {
    #[serde(default)]
    read: Option<bool>,
    #[serde(default)]
    folder: Option<String>,
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    if body.read.is_none() && body.folder.is_none() {
        return Err(ApiError::validation("Provide `read` or `folder`."));
    }
    if let Some(folder) = body.folder.as_deref()
        && (folder == "sent" || !FOLDERS.contains(&folder))
    {
        return Err(ApiError::validation(
            "The `folder` must be one of inbox, archive, spam and trash.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let folder = lock(&mut tx, inbox.id, id).await?;
    if let Some(read) = body.read {
        sqlx::query("update inbox_emails set read = $2 where thread_id = $1 and read <> $2")
            .bind(id)
            .bind(read)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(wanted) = &body.folder {
        let source = Source::of(&principal);
        move_to(
            &mut tx,
            principal.tenant,
            source,
            inbox.id,
            id,
            &folder,
            wanted,
        )
        .await?;
    }
    let summary = summary(&mut tx, id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    summary.map(Json).ok_or_else(unknown_thread)
}

async fn move_to(
    tx: &mut Tx,
    tenant: Tenant,
    source: Source,
    inbox_id: Uuid,
    id: Uuid,
    from: &str,
    to: &str,
) -> sqlx::Result<bool> {
    if from == to {
        return Ok(false);
    }
    sqlx::query(
        "update inbox_threads set folder = $2,
            delete_after = case when $2 = 'trash' then now() + interval '30 days' end
         where id = $1",
    )
    .bind(id)
    .bind(to)
    .execute(&mut **tx)
    .await?;
    let from = if from == "sent" { "inbox" } else { from };
    if from != to {
        let change = json!({"from": from, "to": to});
        let kind = "inbox.thread.folder.updated";
        events::thread(tx, tenant, kind, source, inbox_id, id, change).await?;
    }
    Ok(true)
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let folder = lock(&mut tx, inbox.id, id).await?;
    let source = Source::of(&principal);
    let moved = move_to(
        &mut tx,
        principal.tenant,
        source,
        inbox.id,
        id,
        &folder,
        "trash",
    )
    .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "inbox_thread", "id": id, "deleted": moved}),
    ))
}

async fn purge(app: App) -> anyhow::Result<u64> {
    let expired: Vec<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        "select org_id, environment_id, id from inbox_threads
         where delete_after <= now() order by delete_after limit $1",
    )
    .bind(PURGE_BATCH)
    .fetch_all(&app.db)
    .await?;
    let mut purged = 0;
    for (org_id, environment_id, id) in expired {
        let tenant = Tenant {
            org_id,
            environment_id,
        };
        let mut tx = app.tenant(tenant).await?;
        let deleted =
            sqlx::query("delete from inbox_threads where id = $1 and delete_after <= now()")
                .bind(id)
                .execute(&mut *tx)
                .await?;
        tx.commit().await?;
        purged += deleted.rows_affected();
    }
    Ok(purged)
}

pub fn purge_job() -> Job {
    Job::new("inbox.trash", Duration::from_secs(300), purge)
}

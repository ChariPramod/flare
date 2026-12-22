use crate::{
    events::{self, Source},
    inboxes::{self, Inbox},
    input::{Period, Segments, like, list as values, nullable, period},
    labels,
    people::{self, Assigned, Member},
    search::Words,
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
const MAX_LABELS: usize = 50;
const PURGE_BATCH: i64 = 100;

const EMAIL_FOLDER: &str =
    "case when m.direction = 'outbound' and inbox_threads.folder in ('inbox', 'archive', 'sent')
    then 'sent' else inbox_threads.folder end";

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Thread {
    pub id: Uuid,
    subject: Option<String>,
    snippet: Option<String>,
    #[serde(skip_serializing)]
    assignee_id: Option<Uuid>,
    #[sqlx(skip)]
    assignee: Option<Member>,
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
    assignee: Option<String>,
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
    assigned: Option<Assigned>,
    has_attachment: Option<bool>,
    email: Option<EmailFilter>,
}

#[derive(Default, PartialEq)]
struct EmailFilter {
    query: Option<Words>,
    people: Vec<(&'static str, Vec<String>)>,
    period: Period,
}

impl Filter {
    fn read(query: &Query) -> Result<Self> {
        let labels = parse_labels(query.labels.as_deref())?;
        Ok(Self {
            folders: parse_folders(query.folders.as_deref(), !labels.is_empty())?,
            labels,
            read: query.read,
            assigned: None,
            has_attachment: None,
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
                .map(Words::parse)
                .transpose()?
                .flatten(),
            people,
            period: period(query.start_date.as_deref(), query.end_date.as_deref())?,
        };
        Ok(Self {
            email: Some(email),
            has_attachment: query.has_attachment,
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
    if let Some(words) = &filter.query {
        words.push_match(query);
    }
    for (column, patterns) in &filter.people {
        query
            .push(" and exists(select 1 from unnest(")
            .push(*column);
        query.push(") as person where person ilike any(");
        query.push_bind(patterns.clone()).push("))");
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
    match &filter.assigned {
        Some(Assigned::To(member)) => {
            query
                .push(" and inbox_threads.assignee_id = ")
                .push_bind(*member);
        }
        Some(Assigned::Nobody(team)) => {
            query.push(" and (inbox_threads.assignee_id = any(");
            query.push_bind(team.clone()).push(")) is not true");
        }
        None => {}
    }
    if let Some(has_attachment) = filter.has_attachment {
        query.push(
            " and exists(select 1 from inbox_emails h where h.thread_id = inbox_threads.id and h.has_attachment) = ",
        );
        query.push_bind(has_attachment);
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
            inbox_threads.assignee_id, latest.snippet,
            e.sender as from, coalesce(e.to_addresses, '{}') as to, coalesce(e.cc_addresses, '{}') as cc,
            coalesce(e.bcc_addresses, '{}') as bcc, coalesce(emails.has_attachment, false) as has_attachment,
            emails.email_count, coalesce(emails.read, true) as read,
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
            where e.thread_id = inbox_threads.id and not e.forwarded
            order by e.received_at desc, e.id desc limit 1) e on true
         left join lateral (select nullif(s.snippet, '') as snippet from inbox_emails s
            where s.thread_id = inbox_threads.id order by s.received_at desc, s.id desc limit 1) latest on true
         left join lateral (select count(*) as email_count, bool_and(c.read) as read,
                bool_or(c.has_attachment) as has_attachment
            from inbox_emails c where c.thread_id = inbox_threads.id) emails on true",
    );
    if let Some(email) = &filter.email {
        query.push(
            " join lateral (select m.id from inbox_emails m where m.thread_id = inbox_threads.id",
        );
        push_email_filter(&mut query, email, &filter.folders);
        query.push(" order by ");
        if let Some(words) = &email.query {
            words.push_rank(&mut query);
        }
        if filter.has_attachment == Some(true) {
            query.push("m.has_attachment desc, ");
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
                assigned: None,
                has_attachment: None,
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
    mut filter: Filter,
    query: &Query,
) -> Result<Json<Listing<Thread>>> {
    let page = page(query)?;
    if let Some(assignee) = &query.assignee {
        filter.assigned = Some(people::assigned(app, principal.tenant.org_id, assignee).await?);
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, principal, inbox).await?;
    let mut listing = page_of(&mut tx, &inbox, &filter, page).await?;
    tx.commit().await?;
    let assignees: Vec<Uuid> = listing
        .data
        .iter()
        .filter_map(|thread| thread.assignee_id)
        .collect();
    let members = people::members(app, principal.tenant.org_id, &assignees).await?;
    for thread in &mut listing.data {
        thread.assignee = thread.assignee_id.and_then(|id| members.get(&id)).cloned();
    }
    Ok(Json(listing))
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Params(query): Params<Query>,
) -> Result<Json<Listing<Thread>>> {
    let filter = Filter::read(&query)?;
    respond(&app, &principal, &inbox, filter, &query).await
}

pub async fn search(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Params(query): Params<Query>,
) -> Result<Json<Listing<Thread>>> {
    let filter = Filter::search(&query)?;
    respond(&app, &principal, &inbox, filter, &query).await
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

pub async fn detail(app: &App, tx: &mut Tx, tenant: Tenant, id: Uuid) -> Result<Option<Value>> {
    let Some(mut view) = summary(tx, id).await? else {
        return Ok(None);
    };
    let assignee: Option<Uuid> =
        sqlx::query_scalar("select assignee_id from inbox_threads where id = $1")
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    let ids: Vec<Uuid> = assignee.into_iter().collect();
    let member = people::members(app, tenant.org_id, &ids).await?;
    view["assignee"] = json!(member.into_values().next());
    Ok(Some(view))
}

pub async fn touch(tx: &mut Tx, principal: &Principal, id: Uuid) -> sqlx::Result<()> {
    sqlx::query(
        "update inbox_threads set claim_touched = true
         where id = $1 and claim_id is not null and claimed_by <> $2 and not claim_touched",
    )
    .bind(id)
    .bind(principal.actor_id().to_string())
    .execute(&mut **tx)
    .await?;
    Ok(())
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
        detail(&app, &mut tx, principal.tenant, id).await?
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
    #[serde(default, deserialize_with = "nullable")]
    assignee: Option<Option<String>>,
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    if body.read.is_none() && body.folder.is_none() && body.assignee.is_none() {
        return Err(ApiError::validation(
            "Provide `read`, `folder` or `assignee`.",
        ));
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
    let source = Source::of(&principal);
    let mut changed = false;
    if let Some(wanted) = &body.folder {
        changed |= move_to(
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
    if let Some(wanted) = &body.assignee {
        let member = match wanted {
            Some(email) => Some(people::member(&app, principal.tenant.org_id, email).await?),
            None => None,
        };
        changed |= assign(
            &app,
            &mut tx,
            &principal,
            source,
            inbox.id,
            id,
            member.as_ref(),
        )
        .await?;
    }
    if changed {
        touch(&mut tx, &principal, id).await?;
    }
    let summary = detail(&app, &mut tx, principal.tenant, id).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    summary.map(Json).ok_or_else(unknown_thread)
}

pub async fn assign(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    source: Source,
    inbox_id: Uuid,
    id: Uuid,
    to: Option<&Member>,
) -> Result<bool> {
    let before: Option<Uuid> =
        sqlx::query_scalar("select assignee_id from inbox_threads where id = $1")
            .bind(id)
            .fetch_one(&mut **tx)
            .await?;
    let after = to.map(|member| member.id);
    if before == after {
        return Ok(false);
    }
    sqlx::query("update inbox_threads set assignee_id = $2 where id = $1")
        .bind(id)
        .bind(after)
        .execute(&mut **tx)
        .await?;
    let actor = principal.actor_id();
    let known: Vec<Uuid> = before.into_iter().chain([actor]).collect();
    let known = people::members(app, principal.tenant.org_id, &known).await?;
    let email = |id: Uuid| known.get(&id).map(|member| member.email.as_str());
    let mut change = json!({"previous_assignee_email": before.and_then(email)});
    let kind = match to {
        Some(member) => {
            change["assignee_email"] = member.email.as_str().into();
            change["assigned_by_email"] = email(actor).into();
            "inbox.thread.assigned"
        }
        None => "inbox.thread.unassigned",
    };
    events::thread(tx, principal.tenant, kind, source, inbox_id, id, change).await?;
    Ok(true)
}

pub async fn move_to(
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
    if moved {
        touch(&mut tx, &principal, id).await?;
    }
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

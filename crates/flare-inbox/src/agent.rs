use crate::{
    drafts::{self, Draft, Fields, New},
    events::Source,
    inboxes::{self, Inbox},
    input::{Segments, nullable},
    labels::{self, Change},
    people,
    thread_emails::{self, Email},
    threads,
};
use axum::{Json, extract::State, http::StatusCode};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Body, Principal, Result, db::Tx};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;
use uuid::Uuid;

const MAX_INSTRUCTIONS: usize = 4000;

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    DraftReply,
    ForwardThread,
    AddLabels,
    AssignThread,
    MarkAsSpam,
    Archive,
    MoveToTrash,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Tone {
    ConciseProfessional,
    ConciseCasual,
    ExpandedProfessional,
    ExpandedCasual,
}

#[derive(Debug, Deserialize)]
pub struct Update {
    #[serde(default, deserialize_with = "nullable")]
    instructions: Option<Option<String>>,
    #[serde(default, deserialize_with = "nullable")]
    tone: Option<Option<Tone>>,
    #[serde(default)]
    actions: Option<BTreeSet<Action>>,
    #[serde(default)]
    auto_send: Option<bool>,
    #[serde(default)]
    include_read: Option<bool>,
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "inbox_agent",
        "id": inbox.agent_id,
        "instructions": inbox.agent_instructions,
        "tone": inbox.agent_tone,
        "actions": inbox.agent_actions,
        "auto_send": inbox.agent_auto_send,
        "include_read": inbox.agent_include_read,
    })))
}

fn check_instructions(value: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > MAX_INSTRUCTIONS || value.contains('\0') {
        return Err(ApiError::validation(
            "The `instructions` must have between 1 and 4000 characters.",
        ));
    }
    Ok(value.to_owned())
}

pub async fn update(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    if body.instructions.is_none()
        && body.tone.is_none()
        && body.actions.is_none()
        && body.auto_send.is_none()
        && body.include_read.is_none()
    {
        return Err(ApiError::validation(
            "Provide at least one of `instructions`, `tone`, `actions`, `auto_send` or `include_read`.",
        ));
    }
    let instructions = body
        .instructions
        .map(|value| value.as_deref().map(check_instructions).transpose())
        .transpose()?;
    let tone = body
        .tone
        .map(|tone| json!(tone).as_str().map(str::to_owned));
    let actions: Option<Vec<String>> = body
        .actions
        .map(|actions| serde_json::from_value(json!(actions)))
        .transpose()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    sqlx::query(
        "update inboxes set agent_instructions = case when $2 then $3 else agent_instructions end,
            agent_tone = case when $4 then $5 else agent_tone end,
            agent_actions = coalesce($6, agent_actions), agent_auto_send = coalesce($7, agent_auto_send),
            agent_include_read = coalesce($8, agent_include_read)
         where id = $1",
    )
    .bind(inbox.id)
    .bind(instructions.is_some())
    .bind(instructions.flatten())
    .bind(tone.is_some())
    .bind(tone.flatten())
    .bind(actions)
    .bind(body.auto_send)
    .bind(body.include_read)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(json!({"object": "inbox_agent", "id": inbox.agent_id})))
}

async fn latest(tx: &mut Tx, inbox_id: Uuid, thread_id: Uuid) -> Result<Email> {
    let id: Option<Uuid> = sqlx::query_scalar(
        "select id from inbox_emails where inbox_id = $1 and thread_id = $2 and direction = 'inbound'
         order by received_at desc, id desc limit 1",
    )
    .bind(inbox_id)
    .bind(thread_id)
    .fetch_optional(&mut **tx)
    .await?;
    let id = id.ok_or_else(thread_emails::unknown_email)?;
    thread_emails::find(tx, inbox_id, thread_id, id).await
}

pub async fn claim(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let claimed: Option<(Uuid, Uuid, DateTime<Utc>)> = sqlx::query_as(
        "with next as materialized (select t.id from inbox_threads t
            join lateral (select e.id, e.direction, e.read from inbox_emails e where e.thread_id = t.id
                order by e.received_at desc, e.id desc limit 1) last on true
            where t.inbox_id = $1 and t.folder = 'inbox' and last.direction = 'inbound'
                and (not last.read or $3) and t.handled_email_id is distinct from last.id
                and (t.claimed_until is null or t.claimed_until <= now())
                and not exists(select 1 from inbox_drafts d where d.thread_id = t.id and d.email_id is null)
            order by t.last_activity_at, t.id limit 1 for update of t skip locked)
         update inbox_threads set claim_id = gen_random_uuid(), claimed_by = $2,
            claimed_until = now() + interval '10 minutes', claim_touched = false
         where id in (select id from next)
         returning id, claim_id, claimed_until",
    )
    .bind(inbox.id)
    .bind(principal.actor_id().to_string())
    .bind(inbox.agent_include_read)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((thread, claim_id, claimed_until)) = claimed else {
        tx.commit().await?;
        return Ok(Json(json!({
            "object": "inbox_agent_claim",
            "claim_id": null,
            "claimed_until": null,
            "thread": null,
            "email": null,
            "instructions": null,
            "tone": null,
            "actions": null,
        })));
    };
    let summary = threads::detail(&app, &mut tx, principal.tenant, thread).await?;
    let email = latest(&mut tx, inbox.id, thread).await?;
    let source = thread_emails::source(&mut tx, &email).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "inbox_agent_claim",
        "claim_id": claim_id,
        "claimed_until": claimed_until,
        "thread": summary,
        "email": thread_emails::full(&app, email, source).await?,
        "instructions": inbox.agent_instructions,
        "tone": inbox.agent_tone,
        "actions": inbox.agent_actions,
    })))
}

impl Action {
    fn name(self) -> &'static str {
        match self {
            Self::DraftReply => "draft_reply",
            Self::ForwardThread => "forward_thread",
            Self::AddLabels => "add_labels",
            Self::AssignThread => "assign_thread",
            Self::MarkAsSpam => "mark_as_spam",
            Self::Archive => "archive",
            Self::MoveToTrash => "move_to_trash",
        }
    }

    fn require(self, inbox: &Inbox) -> Result<()> {
        let name = self.name();
        if inbox.agent_actions.iter().any(|action| action == name) {
            return Ok(());
        }
        let message = match self {
            Self::DraftReply => {
                "The agent of this inbox is not allowed to draft replies.".to_owned()
            }
            _ => format!("The agent of this inbox is not allowed to use `{name}`."),
        };
        Err(
            ApiError::forbidden("agent_action_disabled", message).hint(format!(
                "Add `{name}` to its `actions` with PATCH /inboxes/{{id}}/agent."
            )),
        )
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Folder {
    Archive,
    Spam,
    Trash,
}

impl Folder {
    fn name(self) -> &'static str {
        match self {
            Self::Archive => "archive",
            Self::Spam => "spam",
            Self::Trash => "trash",
        }
    }

    fn action(self) -> Action {
        match self {
            Self::Archive => Action::Archive,
            Self::Spam => Action::MarkAsSpam,
            Self::Trash => Action::MoveToTrash,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct Reply {
    claim_id: Uuid,
    #[serde(default)]
    labels: Option<BTreeSet<Uuid>>,
    #[serde(default)]
    assignee: Option<String>,
    #[serde(default)]
    folder: Option<Folder>,
    #[serde(flatten)]
    fields: Fields,
}

impl Reply {
    fn actions(&self) -> Vec<Action> {
        let labels = self.labels.as_ref().map(|_| Action::AddLabels);
        let assign = self.assignee.as_ref().map(|_| Action::AssignThread);
        let folder = self.folder.map(Folder::action);
        labels.into_iter().chain(assign).chain(folder).collect()
    }
}

async fn claimed_thread(tx: &mut Tx, inbox_id: Uuid, claim_id: Uuid) -> Result<(Uuid, bool)> {
    sqlx::query_as(
        "update inbox_threads set claim_id = null, claimed_by = null, claimed_until = null
         where inbox_id = $1 and claim_id = $2 and claimed_until > now() returning id, claim_touched",
    )
    .bind(inbox_id)
    .bind(claim_id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| {
        ApiError::conflict(
            "claim_expired",
            "This claim expired, or the thread received a new email since it was claimed.",
        )
        .hint("Claim the thread again with POST /inboxes/{id}/agent/claim.")
    })
}

async fn act(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    inbox_id: Uuid,
    thread: Uuid,
    body: &Reply,
) -> Result<()> {
    let tenant = principal.tenant;
    let source = Source::Agent;
    if let Some(labels) = &body.labels {
        let change = Change::Add(labels.clone());
        labels::apply(tx, tenant, source, inbox_id, thread, change).await?;
    }
    if let Some(email) = &body.assignee {
        let member = people::member(app, tenant.org_id, email).await?;
        let to = Some(&member);
        threads::assign(app, tx, principal, source, inbox_id, thread, to).await?;
    }
    if let Some(folder) = body.folder {
        let from = threads::lock(tx, inbox_id, thread).await?;
        threads::move_to(tx, tenant, source, inbox_id, thread, &from, folder.name()).await?;
    }
    Ok(())
}

pub async fn draft(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Body(mut body): Body<Reply>,
) -> Result<(StatusCode, Json<Value>)> {
    body.fields.check()?;
    let html = body.fields.html.take().flatten();
    let text = body.fields.text.take().flatten();
    let subject = body.fields.subject.take().flatten();
    let answers = crate::compose::has_body(html.as_deref(), text.as_deref());
    let actions = body.actions();
    if !answers && actions.is_empty() {
        return Err(ApiError::validation(
            "Provide `html` or `text`, or at least one of `labels`, `assignee` and `folder`.",
        ));
    }
    let has_files = body
        .fields
        .attachments
        .iter()
        .flatten()
        .any(|files| !files.is_empty());
    if !answers && (subject.is_some() || has_files) {
        return Err(ApiError::validation(
            "A `subject` or `attachments` need an answer in `html` or `text`.",
        ));
    }
    if let Some(labels) = &body.labels
        && (labels.is_empty() || labels.len() > labels::MAX_ADDED)
    {
        return Err(ApiError::validation("Send between 1 and 10 `labels`."));
    }
    let wanted: Vec<Action> = answers
        .then_some(Action::DraftReply)
        .into_iter()
        .chain(actions.iter().copied())
        .collect();
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    tx.commit().await?;
    for action in &wanted {
        action.require(&inbox)?;
    }
    let files = body.fields.take_files(&app).await?.unwrap_or_default();
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox.id.to_string()).await?;
    for action in &wanted {
        action.require(&inbox)?;
    }
    let (thread, touched) = claimed_thread(&mut tx, inbox.id, body.claim_id).await?;
    if touched && !actions.is_empty() {
        return Err(ApiError::conflict(
            "thread_changed",
            "Someone else changed this thread since it was claimed, so nothing was done.",
        )
        .hint("The claim is still valid. Hand in the answer without `labels`, `assignee` and `folder`, or leave the thread to them."));
    }
    let email = latest(&mut tx, inbox.id, thread).await?;
    sqlx::query("update inbox_threads set handled_email_id = $2 where id = $1")
        .bind(thread)
        .bind(email.id)
        .execute(&mut *tx)
        .await?;
    let draft = if answers {
        let target = (thread, email.id);
        let new = New {
            reply_to: Some(target),
            to: drafts::reply_recipients(&app, &mut tx, &principal, &inbox, target).await?,
            subject,
            html,
            text,
            by_agent: true,
            needs_approval: true,
            ..New::default()
        };
        let draft = drafts::insert(&mut tx, &principal, inbox.id, new, &files)
            .await?
            .ok_or_else(|| {
                ApiError::conflict(
                    "validation_error",
                    "This email already has an unsent draft.",
                )
            })?;
        Some(draft)
    } else {
        None
    };
    act(&app, &mut tx, &principal, inbox.id, thread, &body).await?;
    let automated: bool =
        sqlx::query_scalar("select automated from inbound_messages where id = $1")
            .bind(email.id)
            .fetch_one(&mut *tx)
            .await?;
    let summary = threads::detail(&app, &mut tx, principal.tenant, thread).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let sent = match &draft {
        Some(draft) if inbox.agent_auto_send && !automated && !touched => {
            send(&app, &principal, &inbox, draft).await
        }
        _ => Ok(None),
    };
    let (email_id, send_error) = match sent {
        Ok(email_id) => (email_id, None),
        Err(error) => (None, Some(error.message)),
    };
    let status = match draft {
        Some(_) => StatusCode::CREATED,
        None => StatusCode::OK,
    };
    Ok((
        status,
        Json(json!({
            "object": "inbox_draft",
            "id": draft.as_ref().map(|draft| draft.id),
            "thread_id": thread,
            "needs_approval": draft.is_some() && email_id.is_none(),
            "email_id": email_id,
            "send_error": send_error,
            "thread": summary,
        })),
    ))
}

async fn send(
    app: &App,
    principal: &Principal,
    inbox: &Inbox,
    draft: &Draft,
) -> Result<Option<Value>> {
    let mut headers = Map::new();
    headers.insert("Auto-Submitted".into(), "auto-replied".into());
    let sent = drafts::deliver(app, principal, inbox, draft, headers, None, Source::Agent).await?;
    Ok(Some(sent["id"].clone()))
}

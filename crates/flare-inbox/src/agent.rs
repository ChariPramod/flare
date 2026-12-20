use crate::{
    drafts::{self, Draft, Fields, New},
    events::Source,
    inboxes,
    input::{Segments, nullable},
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
const DRAFT_REPLY: &str = "draft_reply";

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
    {
        return Err(ApiError::validation(
            "Provide at least one of `instructions`, `tone` or `actions`.",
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
            agent_actions = coalesce($6, agent_actions), agent_auto_send = coalesce($7, agent_auto_send)
         where id = $1",
    )
    .bind(inbox.id)
    .bind(instructions.is_some())
    .bind(instructions.flatten())
    .bind(tone.is_some())
    .bind(tone.flatten())
    .bind(actions)
    .bind(body.auto_send)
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
            join lateral (select e.direction, e.read from inbox_emails e where e.thread_id = t.id
                order by e.received_at desc, e.id desc limit 1) last on true
            where t.inbox_id = $1 and t.folder = 'inbox' and last.direction = 'inbound' and not last.read
                and (t.claimed_until is null or t.claimed_until <= now())
                and not exists(select 1 from inbox_drafts d where d.thread_id = t.id and d.email_id is null)
            order by t.last_activity_at, t.id limit 1 for update of t skip locked)
         update inbox_threads set claim_id = gen_random_uuid(), claimed_by = $2,
            claimed_until = now() + interval '10 minutes'
         where id in (select id from next)
         returning id, claim_id, claimed_until",
    )
    .bind(inbox.id)
    .bind(principal.actor_id().to_string())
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
        })));
    };
    let summary = threads::summary(&mut tx, thread).await?;
    let email = latest(&mut tx, inbox.id, thread).await?;
    let source = thread_emails::source(&mut tx, &email).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "inbox_agent_claim",
        "claim_id": claim_id,
        "claimed_until": claimed_until,
        "thread": summary,
        "email": thread_emails::full(&app, email, source).await?,
    })))
}

#[derive(Debug, Deserialize)]
pub struct Reply {
    claim_id: Uuid,
    #[serde(flatten)]
    fields: Fields,
}

async fn claimed_thread(tx: &mut Tx, inbox_id: Uuid, claim_id: Uuid) -> Result<Uuid> {
    sqlx::query_scalar(
        "update inbox_threads set claim_id = null, claimed_by = null, claimed_until = null
         where inbox_id = $1 and claim_id = $2 and claimed_until > now() returning id",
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

pub async fn draft(
    State(app): State<App>,
    principal: Principal,
    Segments(inbox): Segments<String>,
    Body(mut body): Body<Reply>,
) -> Result<(StatusCode, Json<Value>)> {
    body.fields.check()?;
    let html = body.fields.html.take().flatten();
    let text = body.fields.text.take().flatten();
    if !crate::compose::has_body(html.as_deref(), text.as_deref()) {
        return Err(ApiError::validation("Provide `html` or `text`."));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    tx.commit().await?;
    if !inbox
        .agent_actions
        .iter()
        .any(|action| action == DRAFT_REPLY)
    {
        return Err(ApiError::forbidden(
            "agent_action_disabled",
            "The agent of this inbox is not allowed to draft replies.",
        )
        .hint("Add `draft_reply` to its `actions` with PATCH /inboxes/{id}/agent."));
    }
    let files = body.fields.take_files(&app).await?.unwrap_or_default();
    let mut tx = app.tenant(principal.tenant).await?;
    let thread = claimed_thread(&mut tx, inbox.id, body.claim_id).await?;
    let email = latest(&mut tx, inbox.id, thread).await?;
    let target = (thread, email.id);
    let new = New {
        reply_to: Some(target),
        to: drafts::reply_recipients(&app, &mut tx, &principal, &inbox, target).await?,
        subject: body.fields.subject.take().flatten(),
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
    let automated: bool =
        sqlx::query_scalar("select automated from inbound_messages where id = $1")
            .bind(email.id)
            .fetch_one(&mut *tx)
            .await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    let sent = if inbox.agent_auto_send && !automated {
        send(&app, &principal, &inbox, &draft).await
    } else {
        Ok(None)
    };
    let (email_id, send_error) = match sent {
        Ok(email_id) => (email_id, None),
        Err(error) => (None, Some(error.message)),
    };
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "object": "inbox_draft",
            "id": draft.id,
            "thread_id": thread,
            "needs_approval": email_id.is_none(),
            "email_id": email_id,
            "send_error": send_error,
        })),
    ))
}

async fn send(
    app: &App,
    principal: &Principal,
    inbox: &inboxes::Inbox,
    draft: &Draft,
) -> Result<Option<Value>> {
    let mut headers = Map::new();
    headers.insert("Auto-Submitted".into(), "auto-replied".into());
    let sent = drafts::deliver(app, principal, inbox, draft, headers, None, Source::Agent).await?;
    Ok(Some(sent["id"].clone()))
}

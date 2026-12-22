use crate::{
    drafts::{self, FileInfo, FileInput, MAX_FILES},
    events::{self, Source},
    files::{self, File},
    inboxes,
    input::Segments,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use flare_core::{
    ApiError, App, Body, Principal, Result,
    db::Tx,
    extract::parse_value,
    idempotency::{self, Request},
};
use serde_json::{Value, json};
use uuid::Uuid;

fn unknown_file() -> ApiError {
    ApiError::not_found("Attachment")
}

fn described(file: &FileInfo) -> Result<Value> {
    let mut view = serde_json::to_value(file)?;
    view["object"] = "attachment".into();
    Ok(view)
}

async fn changed(tx: &mut Tx, principal: &Principal, draft: &drafts::Draft) -> Result<()> {
    let draft = drafts::touch(tx, draft).await?;
    let source = Source::of(principal);
    events::draft(tx, principal.tenant, "inbox.draft.updated", source, &draft).await?;
    Ok(())
}

pub async fn add(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id)): Segments<(String, Uuid)>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let input: FileInput = parse_value(body.clone())?;
    let tenant = principal.tenant;
    let mut tx = app.tenant(tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let draft = drafts::find(&mut tx, inbox.id, id, false).await?;
    tx.commit().await?;
    let identity = json!({"draft": id, "body": body});
    let claim = match idempotency::begin(
        &app,
        &principal,
        &headers,
        "inbox.draft.attachment",
        &identity,
    )
    .await?
    {
        Request::Replayed(response) => return Ok(response),
        Request::Fresh(claim) => claim,
    };
    draft.require_unsent()?;
    let files = drafts::load_files(&app, vec![input]).await?;
    let mut tx = app.tenant(tenant).await?;
    let draft = drafts::find(&mut tx, inbox.id, id, true).await?;
    draft.require_unsent()?;
    let (count, stored): (i64, i64) = sqlx::query_as(
        "select count(*), coalesce(sum(size), 0) from inbox_draft_files where draft_id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if count as usize + files.len() > MAX_FILES {
        return Err(drafts::too_many_files());
    }
    let added: usize = files.iter().map(|file| file.content.len()).sum();
    if stored as usize + added > app.config.attachment_max_bytes {
        return Err(drafts::files_too_large(&app));
    }
    drafts::insert_files(&mut tx, tenant, id, &files).await?;
    let file = drafts::files(&mut tx, &[id])
        .await?
        .pop()
        .ok_or_else(unknown_file)?;
    changed(&mut tx, &principal, &draft).await?;
    let response = described(&file)?;
    idempotency::finish(&mut tx, &principal, claim, StatusCode::CREATED, &response).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok((StatusCode::CREATED, Json(response)).into_response())
}

pub async fn get(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id, file)): Segments<(String, Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let draft = drafts::find(&mut tx, inbox.id, id, false).await?;
    let found = drafts::files(&mut tx, &[id])
        .await?
        .into_iter()
        .find(|stored| stored.id == file)
        .ok_or_else(unknown_file)?;
    tx.commit().await?;
    if draft.email_id.is_some() {
        return Err(unknown_file()
            .hint("The draft was sent. Its files are with the sent email of the conversation."));
    }
    let mut view = described(&found)?;
    let download = files::link(&app, principal.tenant, File::Draft(file))?;
    view["download_url"] = download.download_url.into();
    view["expires_at"] = json!(download.expires_at);
    Ok(Json(view))
}

pub async fn remove(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, id, file)): Segments<(String, Uuid, Uuid)>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let draft = drafts::find(&mut tx, inbox.id, id, true).await?;
    draft.require_unsent()?;
    let deleted = sqlx::query("delete from inbox_draft_files where id = $1 and draft_id = $2")
        .bind(file)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if deleted.rows_affected() == 0 {
        return Err(unknown_file());
    }
    changed(&mut tx, &principal, &draft).await?;
    tx.commit().await?;
    app.events_ready.notify_waiters();
    Ok(Json(
        json!({"object": "attachment", "id": file, "deleted": true}),
    ))
}

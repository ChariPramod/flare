use crate::{
    events::Source,
    inboxes::{self, Inbox},
    input::{Segments, addresses, check_addresses},
    message::display,
    outgoing, received,
    reply_text::plain_text,
    thread_emails::{self, Email},
    threading::{Placement, bare},
    threads,
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{
    ApiError, App, Body, Id, Principal, Result,
    db::Tx,
    extract::parse_value,
    idempotency::{self, Request},
};
use flare_delivery::{Prepared, Submission, commit, prepare};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use uuid::Uuid;

const MAX_SUBJECT: usize = 2000;
const MAX_REFERENCES: usize = 900;
const THREADING_HEADERS: [&str; 3] = ["in-reply-to", "references", "reply-to"];

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Reply {
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default, deserialize_with = "addresses")]
    pub cc: Option<Vec<String>>,
    #[serde(default, deserialize_with = "addresses")]
    pub bcc: Option<Vec<String>>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub html: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub reply_all: Option<bool>,
    #[serde(default)]
    pub attachments: Option<Vec<Value>>,
    #[serde(default)]
    pub headers: Option<Map<String, Value>>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Forward {
    #[serde(default, deserialize_with = "addresses")]
    to: Option<Vec<String>>,
    #[serde(flatten)]
    rest: Reply,
}

#[derive(Clone, Debug, Default)]
pub struct Original {
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub message_id: Option<String>,
    pub references: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub struct Outgoing {
    pub from: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub html: Option<String>,
    pub text: Option<String>,
    pub attachments: Vec<Value>,
    pub headers: Map<String, Value>,
}

impl Outgoing {
    pub fn request(self) -> Value {
        let mut request = json!({
            "from": self.from,
            "to": self.to,
            "cc": self.cc,
            "bcc": self.bcc,
            "subject": self.subject,
            "attachments": self.attachments,
            "headers": self.headers,
        });
        for (field, body) in [("html", self.html), ("text", self.text)] {
            if let Some(body) = body {
                request[field] = body.into();
            }
        }
        request
    }
}

pub fn prefixed(prefix: &str, subject: Option<&str>) -> String {
    let subject = subject.unwrap_or_default().trim();
    let starts = subject
        .get(..prefix.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(prefix));
    if starts {
        subject.to_owned()
    } else {
        format!("{prefix} {subject}").trim().to_owned()
    }
}

pub fn check_subject(subject: &str) -> Result<()> {
    if subject.trim().is_empty()
        || subject.chars().count() > MAX_SUBJECT
        || subject.contains(['\r', '\n'])
    {
        return Err(ApiError::validation(
            "The `subject` must be one line of 1 to 2000 characters.",
        ));
    }
    Ok(())
}

pub fn has_body(html: Option<&str>, text: Option<&str>) -> bool {
    [html, text]
        .into_iter()
        .flatten()
        .any(|body| !body.trim().is_empty())
}

pub fn custom_headers(headers: Option<Map<String, Value>>) -> Result<Map<String, Value>> {
    let headers = headers.unwrap_or_default();
    for name in headers.keys() {
        if THREADING_HEADERS.contains(&name.trim().to_ascii_lowercase().as_str()) {
            return Err(ApiError::validation(format!(
                "The header `{name}` is set automatically and cannot be changed."
            )));
        }
    }
    Ok(headers)
}

impl Original {
    pub fn thread_headers(&self, headers: &mut Map<String, Value>) {
        let Some(message_id) = &self.message_id else {
            return;
        };
        let mut length = message_id.len();
        let mut references: Vec<&str> = self
            .references
            .iter()
            .rev()
            .filter(|id| *id != message_id)
            .take_while(|id| {
                length += id.len() + 1;
                length <= MAX_REFERENCES
            })
            .map(String::as_str)
            .collect();
        references.reverse();
        references.push(message_id);
        headers.insert("In-Reply-To".into(), message_id.clone().into());
        headers.insert("References".into(), references.join(" ").into());
    }

    fn addressed(to: Vec<String>, others: Vec<String>, is_me: impl Fn(&str) -> bool) -> Self {
        let without_me: Vec<String> = to.iter().filter(|to| !is_me(to)).cloned().collect();
        let to = if without_me.is_empty() {
            to
        } else {
            without_me
        };
        let mut seen: Vec<String> = to.iter().map(|address| bare(address)).collect();
        let mut cc = Vec::new();
        for address in others {
            let key = bare(&address);
            if !is_me(&address) && !seen.contains(&key) {
                seen.push(key);
                cc.push(address);
            }
        }
        Self {
            to,
            cc,
            ..Self::default()
        }
    }
}

fn answer_received(
    received: &received::Received,
    reply_all: bool,
    is_me: impl Fn(&str) -> bool,
) -> Original {
    let to = if !received.reply_to_addresses.is_empty() {
        received.reply_to_addresses.clone()
    } else if received.sender().is_empty() {
        Vec::new()
    } else {
        vec![display(received.sender_name.as_deref(), received.sender())]
    };
    let others = if reply_all {
        [&received.to_addresses[..], &received.cc_addresses[..]].concat()
    } else {
        Vec::new()
    };
    Original {
        message_id: received.message_id.clone(),
        references: received.reference_ids.clone(),
        ..Original::addressed(to, others, is_me)
    }
}

pub async fn original(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    inbox: &Inbox,
    email: &Email,
    reply_all: bool,
) -> Result<Original> {
    if email.is_inbound() {
        let received = received::load(app, tx, principal, email.id).await?;
        return Ok(answer_received(&received, reply_all, |address| {
            inbox.is_me(address)
        }));
    }
    let request: Option<Value> = sqlx::query_scalar("select request from messages where id = $1")
        .bind(email.id)
        .fetch_optional(&mut **tx)
        .await?;
    let elsewhere = !email.reply_to_addresses.is_empty()
        && !email.reply_to_addresses.iter().any(|to| inbox.is_me(to));
    let (to, others) = match (reply_all, elsewhere) {
        (true, true) => (&email.reply_to_addresses, email.cc_addresses.clone()),
        (true, false) => (&email.to_addresses, email.cc_addresses.clone()),
        (false, _) => (&email.to_addresses, Vec::new()),
    };
    Ok(Original {
        message_id: email.message_id.clone(),
        references: request
            .as_ref()
            .map(outgoing::references)
            .unwrap_or_default(),
        ..Original::addressed(to.clone(), others, |address| inbox.is_me(address))
    })
}

fn reply_request(
    body: Reply,
    original: &Original,
    from: String,
    subject: Option<&str>,
) -> Result<Value> {
    let mut outgoing = outgoing(body, from, "Re:", subject)?;
    if !has_body(outgoing.html.as_deref(), outgoing.text.as_deref()) {
        return Err(ApiError::validation("Provide `html` or `text`."));
    }
    if original.to.is_empty() {
        return Err(ApiError::validation(
            "No recipient could be found for the reply.",
        ));
    }
    let mut cc = original.cc.clone();
    for address in outgoing.cc {
        let known = cc
            .iter()
            .chain(&original.to)
            .any(|other| bare(other) == bare(&address));
        if !known {
            cc.push(address);
        }
    }
    outgoing.cc = cc;
    outgoing.to = original.to.clone();
    original.thread_headers(&mut outgoing.headers);
    Ok(outgoing.request())
}

fn outgoing(body: Reply, from: String, prefix: &str, subject: Option<&str>) -> Result<Outgoing> {
    let subject = match body.subject {
        Some(subject) => {
            check_subject(&subject)?;
            subject
        }
        None => prefixed(prefix, subject),
    };
    let cc = body.cc.unwrap_or_default();
    let bcc = body.bcc.unwrap_or_default();
    check_addresses("cc", &cc)?;
    check_addresses("bcc", &bcc)?;
    Ok(Outgoing {
        from,
        to: Vec::new(),
        cc,
        bcc,
        subject,
        html: body.html,
        text: body.text,
        attachments: body.attachments.unwrap_or_default(),
        headers: custom_headers(body.headers)?,
    })
}

pub async fn send(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    inbox_id: Uuid,
    prepared: Prepared,
    placement: Placement,
    source: Source,
) -> Result<Email> {
    let id = commit_one(app, tx, principal, prepared).await?;
    outgoing::file(tx, principal.tenant, inbox_id, id, placement, source)
        .await?
        .ok_or_else(|| ApiError::internal(anyhow::anyhow!("the sent email was already filed")))
}

async fn commit_one(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    prepared: Prepared,
) -> Result<Uuid> {
    let outcome = commit(app, tx, principal, prepared).await?;
    outcome
        .data
        .first()
        .map(|accepted| accepted.id)
        .ok_or_else(|| ApiError::internal(anyhow::anyhow!("the email was not accepted")))
}

pub fn announce(app: &App) {
    app.mail_ready.notify_waiters();
    app.events_ready.notify_waiters();
}

async fn deliver(
    app: &App,
    principal: &Principal,
    inbox: &Inbox,
    thread: Uuid,
    request: Value,
    forwarded: bool,
    claim: Option<idempotency::Claim>,
) -> Result<Response> {
    let prepared = prepare(app, principal, vec![request], Submission::default()).await?;
    let source = Source::of(principal);
    let placement = Placement::Thread(thread);
    let mut tx = app.tenant(principal.tenant).await?;
    let email = send(
        app, &mut tx, principal, inbox.id, prepared, placement, source,
    )
    .await?;
    if forwarded {
        sqlx::query("update inbox_emails set forwarded = true where inbox_id = $1 and id = $2")
            .bind(inbox.id)
            .bind(email.id)
            .execute(&mut *tx)
            .await?;
    }
    threads::touch(&mut tx, principal, email.thread_id).await?;
    let response = json!({"id": email.id});
    idempotency::finish(&mut tx, principal, claim, StatusCode::OK, &response).await?;
    tx.commit().await?;
    announce(app);
    Ok(Json(response).into_response())
}

pub async fn reply(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread, id)): Segments<(String, Uuid, Uuid)>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let email = thread_emails::find(&mut tx, inbox.id, thread, id).await?;
    let subject = thread_subject(&mut tx, inbox.id, thread).await?;
    let parsed: Reply = parse_value(body.clone())?;
    let reply_all = parsed.reply_all.unwrap_or_default();
    let original = original(&app, &mut tx, &principal, &inbox, &email, reply_all).await?;
    tx.commit().await?;
    let identity = json!({"email": id, "body": body});
    let claim =
        match idempotency::begin(&app, &principal, &headers, "inbox.reply", &identity).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let request = reply_request(parsed, &original, inbox.sender(), subject.as_deref())?;
    deliver(&app, &principal, &inbox, thread, request, false, claim).await
}

pub async fn thread_subject(tx: &mut Tx, inbox_id: Uuid, thread: Uuid) -> Result<Option<String>> {
    sqlx::query_scalar("select subject from inbox_threads where id = $1 and inbox_id = $2")
        .bind(thread)
        .bind(inbox_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(threads::unknown_thread)
}

pub async fn reply_to_received(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let parsed: Reply = parse_value(body.clone())?;
    let mut tx = app.tenant(principal.tenant).await?;
    let received = received::load(&app, &mut tx, &principal, id).await?;
    tx.commit().await?;
    let identity = json!({"email": id, "body": body});
    let claim =
        match idempotency::begin(&app, &principal, &headers, "received.reply", &identity).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let from = parsed
        .from
        .clone()
        .unwrap_or_else(|| received.rcpt_to.clone());
    let sender = bare(&from);
    let original = answer_received(&received, parsed.reply_all.unwrap_or_default(), |address| {
        let address = bare(address);
        address == received.rcpt_to || address == sender
    });
    let request = reply_request(parsed, &original, from, received.subject.as_deref())?;
    let prepared = prepare(&app, &principal, vec![request], Submission::default()).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    let sent = commit_one(&app, &mut tx, &principal, prepared).await?;
    let response = json!({"id": sent});
    idempotency::finish(&mut tx, &principal, claim, StatusCode::OK, &response).await?;
    tx.commit().await?;
    announce(&app);
    Ok(Json(response).into_response())
}

pub async fn forward(
    State(app): State<App>,
    principal: Principal,
    Segments((inbox, thread, id)): Segments<(String, Uuid, Uuid)>,
    headers: HeaderMap,
    Body(body): Body<Value>,
) -> Result<Response> {
    let parsed: Forward = parse_value(body.clone())?;
    let to = parsed.to.unwrap_or_default();
    if to.is_empty() {
        return Err(ApiError::missing_field("to"));
    }
    check_addresses("to", &to)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let inbox = inboxes::find(&mut tx, &principal, &inbox).await?;
    let email = thread_emails::find(&mut tx, inbox.id, thread, id).await?;
    let subject = thread_subject(&mut tx, inbox.id, thread).await?;
    let source = thread_emails::source(&mut tx, &email).await?;
    let files = stored_files(&mut tx, &email).await?;
    tx.commit().await?;
    let identity = json!({"email": id, "body": body});
    let claim =
        match idempotency::begin(&app, &principal, &headers, "inbox.forward", &identity).await? {
            Request::Replayed(response) => return Ok(response),
            Request::Fresh(claim) => claim,
        };
    let mut outgoing = outgoing(parsed.rest, inbox.sender(), "Fwd:", subject.as_deref())?;
    outgoing.to = to;
    let content = thread_emails::content(&app, source.content).await?;
    let quote = Quote {
        email: &email,
        html: content.html(),
        text: content.text(),
    };
    let (html, text) = quote.below(outgoing.html.as_deref(), outgoing.text.as_deref());
    outgoing.html = html;
    outgoing.text = Some(text);
    let added = std::mem::take(&mut outgoing.attachments);
    for file in files {
        outgoing.attachments.push(file.load(&app).await?);
    }
    outgoing.attachments.extend(added);
    let request = outgoing.request();
    deliver(&app, &principal, &inbox, thread, request, true, claim).await
}

pub struct StoredFile {
    filename: String,
    content_type: String,
    content_id: Option<String>,
    key: String,
    size: usize,
}

impl StoredFile {
    pub async fn load(&self, app: &App) -> Result<Value> {
        let content = app.store.get(&self.key, self.size).await?;
        Ok(json!({
            "filename": self.filename,
            "content_type": self.content_type,
            "content_id": self.content_id,
            "content": STANDARD.encode(content),
        }))
    }
}

impl From<received::Attachment> for StoredFile {
    fn from(file: received::Attachment) -> Self {
        Self {
            filename: crate::message::truncate(&file.filename, 255),
            content_type: file.content_type,
            content_id: file.content_id.filter(|id| id.len() <= 255),
            key: file.object_key,
            size: file.size as usize,
        }
    }
}

async fn stored_files(tx: &mut Tx, email: &Email) -> Result<Vec<StoredFile>> {
    if email.is_inbound() {
        let files = received::attachments(tx, &[email.id]).await?;
        return Ok(files.into_iter().map(StoredFile::from).collect());
    }
    let sent: Option<(Value, bool)> = sqlx::query_as(
        "select coalesce(request->'attachments', '[]'), content_purged_at is not null from messages where id = $1",
    )
    .bind(email.id)
    .fetch_optional(&mut **tx)
    .await?;
    let (files, purged) = sent.ok_or_else(thread_emails::unknown_email)?;
    if purged {
        return Err(ApiError::validation(
            "The content of this email was deleted by the retention policy, so it cannot be forwarded.",
        ));
    }
    Ok(files
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|file| {
            Some(StoredFile {
                filename: file["filename"].as_str().unwrap_or("attachment").to_owned(),
                content_type: file["content_type"].as_str()?.to_owned(),
                content_id: file["content_id"].as_str().map(str::to_owned),
                key: file["key"].as_str()?.to_owned(),
                size: file["size"].as_u64()? as usize,
            })
        })
        .collect())
}

struct Quote<'a> {
    email: &'a Email,
    html: Option<&'a str>,
    text: Option<&'a str>,
}

pub fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn paragraphs(text: &str) -> String {
    let lines: Vec<String> = text.lines().map(escape).collect();
    format!("<div>{}</div>", lines.join("<br>"))
}

impl Quote<'_> {
    fn banner(&self) -> Vec<String> {
        let email = self.email;
        let mut lines = vec![
            "---------- Forwarded message ---------".to_owned(),
            format!("From: {}", email.sender),
            format!(
                "Date: {}",
                email.received_at.format("%a, %-d %b %Y %H:%M UTC")
            ),
            format!("Subject: {}", email.subject.as_deref().unwrap_or_default()),
            format!("To: {}", email.to_addresses.join(", ")),
        ];
        if !email.cc_addresses.is_empty() {
            lines.push(format!("Cc: {}", email.cc_addresses.join(", ")));
        }
        lines
    }

    fn below(&self, html: Option<&str>, text: Option<&str>) -> (Option<String>, String) {
        let banner = self.banner();
        let original_text = plain_text(self.text, self.html).unwrap_or_default();
        let note = plain_text(text, html).unwrap_or_default();
        let plain = format!("{note}\n\n{}\n\n{original_text}", banner.join("\n"));
        let rich = (html.is_some() || self.html.is_some()).then(|| {
            let note = html.map_or_else(|| paragraphs(text.unwrap_or_default()), str::to_owned);
            let original = self
                .html
                .map_or_else(|| paragraphs(&original_text), str::to_owned);
            format!("{note}<br>{}<br>{original}", paragraphs(&banner.join("\n")))
        });
        (rich, plain.trim().to_owned())
    }
}

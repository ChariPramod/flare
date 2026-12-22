use crate::{
    account_email::{self, AccountEmail},
    audit, limits,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use flare_core::{
    App, Principal, Result,
    crypto::{random_bytes, sha256_hex},
    db::{Tx, advisory_lock},
};
use serde::Serialize;
use serde_json::json;
use uuid::Uuid;

const INVITE_RATE: f64 = 1.0 / 3600.0;
const INVITE_BURST: i32 = 50;
const EMAIL_BURST: i32 = 3;

#[derive(Clone, Debug, Serialize)]
pub struct Invite {
    pub id: Uuid,
    pub email: String,
    pub role: String,
    pub expires_at: DateTime<Utc>,
    pub accept_url: String,
}

#[derive(Debug, Serialize)]
pub struct SentInvite {
    #[serde(flatten)]
    invite: Invite,
    email_sent: bool,
}

pub fn new_token() -> String {
    URL_SAFE_NO_PAD.encode(random_bytes::<32>())
}

pub async fn create(
    tx: &mut Tx,
    app: &App,
    org_id: Uuid,
    email: &str,
    role: &str,
) -> sqlx::Result<Invite> {
    advisory_lock(tx, &format!("{org_id}/team-invites")).await?;
    sqlx::query(
        "update invites set expires_at = now()
         where org_id = $1 and email = $2 and accepted_at is null and expires_at > now()",
    )
    .bind(org_id)
    .bind(email)
    .execute(&mut **tx)
    .await?;
    let token = new_token();
    let (id, expires_at) = sqlx::query_as(
        "insert into invites(org_id, email, role, token_hash, expires_at)
         values ($1, $2, $3, $4, now() + interval '7 days') returning id, expires_at",
    )
    .bind(org_id)
    .bind(email)
    .bind(role)
    .bind(sha256_hex(&token))
    .fetch_one(&mut **tx)
    .await?;
    Ok(Invite {
        id,
        email: email.to_owned(),
        role: role.to_owned(),
        expires_at,
        accept_url: format!("{}/invite?token={token}", app.config.web_origin),
    })
}

pub async fn issue(
    app: &App,
    principal: &Principal,
    address: &str,
    role: &str,
) -> Result<SentInvite> {
    let org_id = principal.tenant.org_id;
    let key = format!("team-invites:{org_id}");
    limits::take(app, &key, INVITE_RATE, INVITE_BURST)
        .await?
        .enforce()?;
    let mut tx = app.tenant(principal.tenant).await?;
    let invite = create(&mut tx, app, org_id, address, role).await?;
    audit::record(&mut tx, principal, "member.invited", invite.id, json!({})).await?;
    tx.commit().await?;
    let (organization, state): (String, String) = sqlx::query_as(
        "select o.name, p.state from organizations o join sending_policies p on p.org_id = o.id where o.id = $1",
    )
    .bind(org_id)
    .fetch_one(&app.db)
    .await?;
    let email_sent = state != "suspended"
        && may_email(app, org_id, address).await?
        && send(app, &organization, &invite).await;
    Ok(SentInvite { invite, email_sent })
}

async fn may_email(app: &App, org_id: Uuid, address: &str) -> Result<bool> {
    let key = format!("invite-email:{org_id}:{}", sha256_hex(address));
    let decision = limits::take(app, &key, INVITE_RATE, EMAIL_BURST).await?;
    Ok(decision.retry_after.is_none())
}

pub async fn send(app: &App, organization: &str, invite: &Invite) -> bool {
    let invited = format!("You are invited to manage {organization} on Flare.");
    let expiry = invite.expires_at.format("%a, %d %b %Y %H:%M:%S GMT");
    let expiry = format!("The link works once and stops working on {expiry}.");
    let lines = [
        invited.as_str(),
        "",
        "Open this link to set your password and sign in:",
        &invite.accept_url,
        "",
        &expiry,
        "If you did not expect this email, you can ignore it.",
    ];
    let email = AccountEmail {
        id: invite.id,
        to: &invite.email,
        subject: format!("Your invitation to {organization} on Flare"),
        lines: &lines,
    };
    account_email::send(app, &email).await
}

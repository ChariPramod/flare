use crate::audience::Subscriber;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, SubsecRound, Utc};
use flare_core::{
    App, Tenant,
    crypto::{hmac_matches, hmac_sha256},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const PURPOSE: &[u8] = b"flare-inbox-v1.";
const MAX_LENGTH: usize = 2048;
const LIFETIME: Duration = Duration::hours(24);

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Identity {
    org: Uuid,
    env: Uuid,
    sub: String,
    exp: i64,
    #[serde(default)]
    read_only: bool,
    #[serde(default)]
    row: Option<Uuid>,
}

pub struct Issued {
    pub token: String,
    pub expires_at: DateTime<Utc>,
}

impl Identity {
    pub fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org,
            environment_id: self.env,
        }
    }

    pub fn subscriber_id(&self) -> &str {
        &self.sub
    }

    pub fn belongs_to(&self, row: Uuid) -> bool {
        self.row.is_none_or(|issued| issued == row)
    }

    pub fn is_read_only(&self) -> bool {
        self.read_only
    }

    pub fn is_current(&self, now: DateTime<Utc>) -> bool {
        self.exp > now.timestamp()
    }

    fn sign(&self, secret: &str) -> serde_json::Result<String> {
        let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(self)?);
        let signature = hmac_sha256(secret.as_bytes(), &[PURPOSE, body.as_bytes()]);
        Ok(format!("{body}.{}", URL_SAFE_NO_PAD.encode(signature)))
    }

    pub fn read(token: &str, secret: &str, now: DateTime<Utc>) -> Option<Self> {
        if token.len() > MAX_LENGTH {
            return None;
        }
        let (body, signature) = token.split_once('.')?;
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        if !hmac_matches(secret.as_bytes(), &[PURPOSE, body.as_bytes()], &signature) {
            return None;
        }
        let identity: Self = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(body).ok()?).ok()?;
        identity.is_current(now).then_some(identity)
    }
}

pub fn issue(
    app: &App,
    tenant: Tenant,
    subscriber: &Subscriber,
    read_only: bool,
) -> serde_json::Result<Issued> {
    let expires_at = (Utc::now() + LIFETIME).trunc_subsecs(0);
    let identity = Identity {
        org: tenant.org_id,
        env: tenant.environment_id,
        sub: subscriber.subscriber_id.clone(),
        exp: expires_at.timestamp(),
        read_only,
        row: Some(subscriber.id),
    };
    Ok(Issued {
        token: identity.sign(&app.config.jwt_secret)?,
        expires_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_expire_and_cannot_be_altered() {
        let now = Utc::now();
        let identity = |sub: &str| Identity {
            org: Uuid::nil(),
            env: Uuid::nil(),
            sub: sub.into(),
            exp: (now + LIFETIME).timestamp(),
            read_only: false,
            row: None,
        };
        let token = identity("ada").sign("secret").unwrap();
        let read = Identity::read(&token, "secret", now).unwrap();
        assert_eq!(read.subscriber_id(), "ada");
        assert!(Identity::read(&token, "other", now).is_none());
        assert!(Identity::read(&token, "secret", now + LIFETIME).is_none());
        let forged = identity("grace").sign("guess").unwrap();
        let swapped = format!(
            "{}.{}",
            forged.split_once('.').unwrap().0,
            token.split_once('.').unwrap().1
        );
        assert!(Identity::read(&swapped, "secret", now).is_none());
    }
}

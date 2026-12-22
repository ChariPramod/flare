use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use flare_core::{
    App, Tenant,
    crypto::{hmac_matches, hmac_sha256},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

const PURPOSE: &[u8] = b"flare-preferences-v1.";
const MAX_LENGTH: usize = 1500;
const LIFETIME_DAYS: i64 = 365;
pub const PREVIEW: &str = "preview";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    org_id: Uuid,
    environment_id: Uuid,
    pub contact_id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub broadcast_id: Option<Uuid>,
    exp: i64,
}

impl Identity {
    pub fn new(
        tenant: Tenant,
        contact_id: Uuid,
        broadcast_id: Option<Uuid>,
        now: DateTime<Utc>,
    ) -> Self {
        Self {
            org_id: tenant.org_id,
            environment_id: tenant.environment_id,
            contact_id,
            broadcast_id,
            exp: (now + Duration::days(LIFETIME_DAYS)).timestamp(),
        }
    }

    pub fn tenant(&self) -> Tenant {
        Tenant {
            org_id: self.org_id,
            environment_id: self.environment_id,
        }
    }

    pub fn sign(&self, secret: &str) -> serde_json::Result<String> {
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
        (identity.exp > now.timestamp()).then_some(identity)
    }
}

pub fn page_url(app: &App, token: &str) -> String {
    format!(
        "{}/unsubscribe/{token}",
        app.config.public_api_url.trim_end_matches('/')
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_expire_and_cannot_be_altered() {
        let tenant = Tenant {
            org_id: Uuid::new_v4(),
            environment_id: Uuid::new_v4(),
        };
        let now = Utc::now();
        let identity = Identity::new(tenant, Uuid::new_v4(), Some(Uuid::new_v4()), now);
        let token = identity.sign("secret").unwrap();
        assert_eq!(Identity::read(&token, "secret", now), Some(identity));
        assert_eq!(Identity::read(&token, "other", now), None);
        assert_eq!(
            Identity::read(&token, "secret", now + Duration::days(366)),
            None
        );
        let mut forged = identity;
        forged.contact_id = Uuid::new_v4();
        let body = forged.sign("guess").unwrap();
        let swapped = format!(
            "{}.{}",
            body.split_once('.').unwrap().0,
            token.split_once('.').unwrap().1
        );
        assert_eq!(Identity::read(&swapped, "secret", now), None);
        assert_eq!(Identity::read(PREVIEW, "secret", now), None);
    }
}

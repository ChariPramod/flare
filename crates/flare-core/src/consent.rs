use crate::{Principal, auth::Actor, db::Tx};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Api,
    Dashboard,
    Import,
    Automation,
    Recipient,
}

impl Source {
    fn name(self) -> &'static str {
        match self {
            Self::Api => "api",
            Self::Dashboard => "dashboard",
            Self::Import => "import",
            Self::Automation => "automation",
            Self::Recipient => "recipient",
        }
    }
}

impl From<&Principal> for Source {
    fn from(principal: &Principal) -> Self {
        match principal.actor {
            Actor::Session { .. } => Self::Dashboard,
            Actor::ApiKey { .. } => Self::Api,
        }
    }
}

pub async fn given_by(tx: &mut Tx, source: impl Into<Source>) -> sqlx::Result<()> {
    sqlx::query("select set_config('flare.consent_source', $1, true)")
        .bind(source.into().name())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

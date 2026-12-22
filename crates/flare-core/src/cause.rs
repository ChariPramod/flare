use crate::{Principal, auth::Actor};
use std::future::Future;

pub const SYSTEM: &str = "system";

tokio::task_local! {
    static CAUSE: String;
}

pub async fn caused_by<F: Future>(cause: String, work: F) -> F::Output {
    CAUSE.scope(cause, work).await
}

pub fn current() -> String {
    CAUSE
        .try_with(String::clone)
        .unwrap_or_else(|_| SYSTEM.to_owned())
}

pub fn of(principal: &Principal) -> String {
    match principal.actor {
        Actor::Session { user_id, .. } => format!("user:{user_id}"),
        Actor::ApiKey { key_id } => format!("api_key:{key_id}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn work_outside_a_scope_is_the_system() {
        assert_eq!(current(), SYSTEM);
        let seen = caused_by("api_key:1".into(), async { current() }).await;
        assert_eq!(seen, "api_key:1");
        assert_eq!(current(), SYSTEM);
    }
}

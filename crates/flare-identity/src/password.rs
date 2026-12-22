use crate::{input::unauthorized, limits::Proof};
use flare_core::{App, Result, crypto::random_bytes};
use scrypt::{Params, scrypt};
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;
use uuid::Uuid;

const MAX_LENGTH: usize = 256;
const UNKNOWN_USER: &str = "scrypt:00000000000000000000000000000000:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
static WORKERS: Semaphore = Semaphore::const_new(4);

async fn derive(password: String, salt: Vec<u8>) -> anyhow::Result<[u8; 64]> {
    let _permit = WORKERS.acquire().await?;
    tokio::task::spawn_blocking(move || {
        let mut key = [0; 64];
        let cost = Params::new(15, 8, 1)?;
        scrypt(password.as_bytes(), &salt, &cost, &mut key)?;
        Ok(key)
    })
    .await?
}

pub async fn hash(password: &str) -> Result<String> {
    let salt = random_bytes::<16>();
    let key = derive(password.to_owned(), salt.to_vec()).await?;
    Ok(format!("scrypt:{}:{}", hex::encode(salt), hex::encode(key)))
}

pub async fn verify(password: &str, stored: Option<&str>) -> Result<bool> {
    let mut parts = stored.unwrap_or(UNKNOWN_USER).splitn(3, ':');
    let (Some("scrypt"), Some(salt), Some(key)) = (parts.next(), parts.next(), parts.next()) else {
        return Ok(false);
    };
    let (Ok(salt), Ok(expected)) = (hex::decode(salt), hex::decode(key)) else {
        return Ok(false);
    };
    if password.encode_utf16().count() > MAX_LENGTH {
        return Ok(false);
    }
    let actual = derive(password.to_owned(), salt).await?;
    Ok(bool::from(actual.as_slice().ct_eq(&expected)) && stored.is_some())
}

pub struct Account {
    pub email: String,
    pub password_hash: Option<String>,
}

pub async fn check(app: &App, user_id: Uuid, given: &str) -> Result<Account> {
    Proof::Password.attempt(app, user_id).await?;
    let (email, password_hash): (String, Option<String>) =
        sqlx::query_as("select email, password_hash from users where id = $1")
            .bind(user_id)
            .fetch_one(&app.db)
            .await?;
    if !verify(given, password_hash.as_deref()).await? {
        return Err(
            unauthorized("invalid_credentials", "The password is not correct.")
                .hint("If you forgot it, ask for a reset link on the sign-in page."),
        );
    }
    Proof::Password.accept(&app.db, user_id).await?;
    Ok(Account {
        email,
        password_hash,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const FROM_NODE: &str = "scrypt:05050505050505050505050505050505:369acaf99b7c44e5299602931d3b7c8566ae0d0cb4d0e69e717ea43081959994e9efd55087de9758bad0e1a918297d35aa9a8e679a9805e7dc6a5b1c96bc42c9";

    #[tokio::test]
    async fn reads_hashes_made_by_the_typescript_api() {
        let password = "correct horse é 🌅";
        assert!(verify(password, Some(FROM_NODE)).await.unwrap());
        assert!(!verify("correct horse", Some(FROM_NODE)).await.unwrap());
    }

    #[tokio::test]
    async fn round_trips_and_refuses_everything_else() {
        let stored = hash("a long password").await.unwrap();
        assert!(verify("a long password", Some(&stored)).await.unwrap());
        assert!(!verify("a long passwor", Some(&stored)).await.unwrap());
        for stored in [None, Some(""), Some("bcrypt:00:00"), Some("scrypt:zz:00")] {
            assert!(!verify("a long password", stored).await.unwrap());
        }
        let long = "x".repeat(257);
        assert!(!verify(&long, Some(&stored)).await.unwrap());
    }
}

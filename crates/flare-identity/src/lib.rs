mod account;
pub mod account_email;
mod api_keys;
mod audit;
mod audit_logs;
mod comparison;
mod environments;
pub mod forwarding;
pub mod input;
mod invitations;
pub mod invites;
pub mod limits;
mod login;
mod me;
pub mod mfa;
mod names;
mod oidc;
mod one_time;
pub mod password;
mod password_reset;
mod sessions;
mod team;
pub mod totp;
pub mod transfers;
mod usage;

pub use password_reset::send_link as send_reset_link;

use axum::{Router, middleware::from_fn_with_state};
use flare_core::{App, Job};
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
        .merge(sessions::router())
        .merge(mfa::router())
        .merge(environments::router())
        .merge(names::router())
        .merge(comparison::router())
        .merge(team::router())
        .merge(api_keys::router())
        .merge(audit_logs::router())
        .merge(transfers::router())
        .merge(me::router())
        .merge(account::router())
        .merge(invitations::router())
}

pub fn public_router(app: &App) -> Router<App> {
    Router::new()
        .merge(login::router())
        .merge(oidc::router())
        .merge(password_reset::router())
        .layer(from_fn_with_state(app.clone(), limits::sign_in))
}

pub fn jobs(_: &App) -> Vec<Job> {
    vec![
        Job::new(
            "revoke-expired-keys",
            Duration::from_secs(30),
            api_keys::revoke_expired,
        ),
        Job::new(
            "forget-one-time-tokens",
            Duration::from_secs(60),
            one_time::sweep,
        ),
    ]
}

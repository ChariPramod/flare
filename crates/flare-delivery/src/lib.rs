pub mod events;
pub mod feedback;
pub mod policy;
mod readiness;
pub mod request;
pub mod routes;
pub mod settings;
mod spf;
mod state;
pub mod submit;
mod suppression;
pub mod transports;

pub use request::{Attachment, EmailRequest, TemplateRef};
pub use settings::EnvironmentSettings;
pub use submit::{
    Accepted, Campaign, ItemError, Outcome, Prepared, Submission, commit, prepare, submit,
};

use axum::Router;
use flare_core::{App, Job};

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(_app: &App) -> Vec<Job> {
    Vec::new()
}

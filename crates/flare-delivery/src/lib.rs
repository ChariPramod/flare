pub mod events;
pub mod policy;
pub mod request;
pub mod routes;
pub mod settings;
pub mod submit;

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

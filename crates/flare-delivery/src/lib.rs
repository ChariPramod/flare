pub mod approval;
pub mod callbacks;
mod dispatch;
pub mod dmarc;
pub mod events;
pub mod feedback;
pub mod policy;
pub mod readiness;
pub mod related;
pub mod request;
mod retention;
pub mod routes;
pub mod settings;
mod spf;
mod state;
mod strict;
pub mod submit;
mod suppression;
mod tracking;
pub mod transports;
pub mod visitor;

pub use request::{Attachment, EmailRequest, TemplateRef};
pub use retention::{purge, remove_files, tombstone_files};
pub use settings::EnvironmentSettings;
pub use submit::{
    Accepted, Campaign, ItemError, Outcome, Prepared, Submission, check_domain, check_sender,
    commit, prepare, submit,
};

use anyhow::anyhow;
use axum::Router;
use dispatch::Engine;
use flare_core::{App, Job};
use std::{sync::Arc, time::Duration};

pub fn public_router() -> Router<App> {
    tracking::router().merge(callbacks::router())
}

pub fn jobs(app: &App) -> Vec<Job> {
    let engine = Engine::new(&app.config)
        .map(Arc::new)
        .map_err(|error| format!("{error:#}"));
    let dispatch = Job::until_stopped("mail-dispatch", Duration::from_secs(1), move |app, stop| {
        let engine = engine.clone();
        async move {
            let engine = engine.map_err(|error| anyhow!(error))?;
            engine.run(app, stop).await
        }
    });
    let every = Duration::from_secs;
    vec![
        dispatch.woken_by(app.mail_ready.clone()),
        Job::new("mail-recovery", every(15), |app| async move {
            dispatch::recover(&app).await
        }),
        Job::new("mail-feedback", every(60), |app| async move {
            policy::sweep_feedback(&app).await
        }),
        Job::new("mail-retention", every(60), |app| async move {
            retention::purge_expired(&app).await
        }),
        Job::new("upload-sweep", every(60), |app| async move {
            retention::sweep_uploads(&app).await
        }),
        Job::new("mail-counters", every(3_600), |app| async move {
            retention::forget_old_usage(&app).await
        }),
    ]
}

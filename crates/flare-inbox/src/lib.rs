mod accept;
mod agent;
mod authentication;
mod compose;
mod draft_files;
mod drafts;
mod events;
mod files;
mod forward;
mod inboxes;
mod input;
mod labels;
mod limits;
mod message;
mod outgoing;
mod people;
mod process;
pub mod receive;
mod received;
mod reply_text;
mod resolver;
mod retry;
mod routing;
mod rule_test;
mod rules;
mod search;
mod simulate;
mod snippets;
mod thread_emails;
mod threading;
mod threads;
mod v1;
mod workers;

use axum::{
    Router,
    routing::{delete, get, patch, post},
};
use flare_core::{App, Job};
use std::time::Duration;

pub fn router() -> Router<App> {
    Router::new()
        .merge(receiving())
        .nest("/inboxes", inbox_routes())
        .merge(v1::router())
}

fn receiving() -> Router<App> {
    Router::new()
        .route("/emails/receiving", get(received::list))
        .route("/emails/receiving/simulate", post(simulate::simulate))
        .route(
            "/emails/receiving/rules",
            get(rules::list).post(rules::create),
        )
        .route(
            "/emails/receiving/rules/{id}",
            get(rules::get).patch(rules::update).delete(rules::remove),
        )
        .route("/emails/receiving/rules/{id}/test", post(rule_test::test))
        .route("/emails/receiving/{id}", get(received::get))
        .route(
            "/emails/receiving/{id}/reply",
            post(compose::reply_to_received),
        )
        .route(
            "/emails/receiving/{id}/attachments",
            get(received::list_attachments),
        )
        .route(
            "/emails/receiving/{id}/attachments/{attachment_id}",
            get(received::get_attachment),
        )
}

fn inbox_routes() -> Router<App> {
    Router::new()
        .route("/", get(inboxes::list).post(inboxes::create))
        .route(
            "/{inbox}",
            get(inboxes::get)
                .patch(inboxes::update)
                .delete(inboxes::remove),
        )
        .route("/{inbox}/agent", get(agent::get).patch(agent::update))
        .route("/{inbox}/agent/claim", post(agent::claim))
        .route("/{inbox}/agent/drafts", post(agent::draft))
        .route("/{inbox}/labels", get(labels::list).post(labels::create))
        .route(
            "/{inbox}/labels/{label}",
            patch(labels::update).delete(labels::remove),
        )
        .route("/{inbox}/threads", get(threads::list))
        .route("/{inbox}/threads/search", get(threads::search))
        .route(
            "/{inbox}/threads/{thread}",
            get(threads::get)
                .patch(threads::update)
                .delete(threads::remove),
        )
        .route(
            "/{inbox}/threads/{thread}/labels",
            post(labels::add_to_thread).put(labels::set_on_thread),
        )
        .route(
            "/{inbox}/threads/{thread}/labels/{label}",
            delete(labels::remove_from_thread),
        )
        .route("/{inbox}/threads/{thread}/emails", get(thread_emails::list))
        .route(
            "/{inbox}/threads/{thread}/emails/{email}",
            get(thread_emails::get),
        )
        .route(
            "/{inbox}/threads/{thread}/emails/{email}/reply",
            post(compose::reply),
        )
        .route(
            "/{inbox}/threads/{thread}/emails/{email}/forward",
            post(compose::forward),
        )
        .route("/{inbox}/drafts", get(drafts::list).post(drafts::create))
        .route(
            "/{inbox}/drafts/{draft}",
            get(drafts::get)
                .patch(drafts::update)
                .delete(drafts::remove),
        )
        .route("/{inbox}/drafts/{draft}/send", post(drafts::send))
        .route(
            "/{inbox}/drafts/{draft}/attachments",
            post(draft_files::add),
        )
        .route(
            "/{inbox}/drafts/{draft}/attachments/{attachment}",
            get(draft_files::get).delete(draft_files::remove),
        )
}

pub fn public_router() -> Router<App> {
    Router::new()
        .route("/inbound/files/{token}", get(files::download))
        .merge(v1::public_router())
}

pub fn jobs(_app: &App) -> Vec<Job> {
    vec![
        workers::job(),
        forward::job(),
        Job::new("inbox.outgoing", Duration::from_secs(1), outgoing::run),
        threads::purge_job(),
        snippets::job(),
    ]
}

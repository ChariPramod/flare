mod messages;
mod postal;
mod rules;

use axum::{
    Router,
    routing::{get, post, put},
};
use flare_core::App;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/inbound", get(messages::list))
        .route("/v1/inbound/{id}", get(messages::retrieve))
        .route("/v1/inbound/{id}/body", get(messages::body))
        .route("/v1/inbound/{id}/raw", get(messages::raw))
        .route(
            "/v1/inbound/{id}/attachments/{attachment_id}",
            get(messages::attachment),
        )
        .route("/v1/forwarding-rules", get(rules::list).post(rules::create))
        .route("/v1/forwarding-rules/{id}", put(rules::replace))
}

pub fn public_router() -> Router<App> {
    Router::new().route("/v1/inbound/postal/{domain_id}", post(postal::receive))
}

fn bare_address(value: &str) -> Option<String> {
    flare_mail::address::Mailbox::parse(value)
        .ok()
        .map(|mailbox| mailbox.address)
        .filter(|address| address.eq_ignore_ascii_case(value) && !address.contains('*'))
}

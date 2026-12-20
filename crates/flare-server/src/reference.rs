use axum::{
    Router,
    http::{HeaderName, header},
    response::Html,
    routing::get,
};
use flare_core::App;

const DESCRIPTION: &str = include_str!("openapi.json");
const PAGE: &str = include_str!("reference.html");
const POLICY: &str = "default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; \
    style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

pub fn router() -> Router<App> {
    Router::new()
        .route("/openapi.json", get(description))
        .route("/reference", get(page))
}

async fn description() -> ([(HeaderName, &'static str); 1], &'static str) {
    ([(header::CONTENT_TYPE, "application/json")], DESCRIPTION)
}

async fn page() -> ([(HeaderName, &'static str); 1], Html<&'static str>) {
    ([(header::CONTENT_SECURITY_POLICY, POLICY)], Html(PAGE))
}

use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use flare_core::{App, Job};

pub fn router() -> Router<App> {
    Router::new()
}

pub fn public_router() -> Router<App> {
    Router::new()
}

pub fn jobs(_app: &App) -> Vec<Job> {
    Vec::new()
}

pub async fn log_requests(State(_app): State<App>, request: Request, next: Next) -> Response {
    next.run(request).await
}

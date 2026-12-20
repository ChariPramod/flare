mod audit;
mod deliver;
mod events;
mod fanout;
mod prometheus;
mod samples;
mod webhooks;

use axum::{
    Router,
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use flare_core::{App, Job};

pub fn router() -> Router<App> {
    webhooks::router()
}

pub fn public_router() -> Router<App> {
    prometheus::router()
}

pub fn jobs(app: &App) -> Vec<Job> {
    deliver::jobs(app)
}

pub async fn log_requests(State(_app): State<App>, request: Request, next: Next) -> Response {
    next.run(request).await
}

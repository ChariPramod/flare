use crate::{
    organizations::{in_time, read_only},
    paging::{Counted, window},
    routes::no_route,
};
use axum::{
    Json, Router,
    extract::{Path, State, rejection::PathRejection},
    http::StatusCode,
    routing::get,
};
use flare_core::{
    ApiError, App, Result,
    extract::Params,
    page::{Page, PageQuery},
};
use serde::Serialize;
use sqlx::FromRow;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route(
        "/operator/mail-routes/{id}/{revision}/organizations",
        get(list),
    )
}

#[derive(Serialize, FromRow)]
struct User {
    #[sqlx(skip)]
    object: Organization,
    id: Uuid,
    name: String,
    state: String,
    purposes: Vec<String>,
    waiting_emails: i64,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "snake_case")]
enum Organization {
    #[default]
    Organization,
}

fn too_slow() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "route_usage_unavailable",
        "Finding the organizations of this route takes too long right now.",
    )
    .hint("Try again before you disable the route.")
}

async fn list(
    State(app): State<App>,
    place: Result<Path<(Uuid, i32)>, PathRejection>,
    Params(query): Params<PageQuery>,
) -> Result<Json<Counted<User>>> {
    let Path((id, revision)) = place.map_err(|_| {
        ApiError::validation("The address needs the id of a mail route and its revision.")
    })?;
    let page = Page::try_from(query)?;
    let mut tx = read_only(&app).await?;
    let known: bool = sqlx::query_scalar(
        "select exists(select 1 from mail_routes where id = $1 and revision = $2)",
    )
    .bind(id)
    .bind(revision)
    .fetch_one(&mut *tx)
    .await?;
    if !known {
        return Err(no_route());
    }
    let users = sqlx::query_as(
        "with bound as (
            select p.org_id, array_agg(b.key order by b.key) as purposes
            from sending_policies p cross join lateral jsonb_each(p.route_bindings) b
            where b.value->>'id' = $1::text and b.value->>'revision' = $2::text group by p.org_id
         ), waiting as (
            select org_id, count(*) as emails from messages
            where route_id = $1 and route_revision = $2 and delivery_finished_at is null
                and status in ('queued', 'scheduled', 'held', 'delivery_delayed') group by org_id
         )
         select o.id, o.name, p.state, coalesce(bound.purposes, '{}') as purposes,
            coalesce(waiting.emails, 0) as waiting_emails
         from organizations o join sending_policies p on p.org_id = o.id
         left join bound on bound.org_id = o.id left join waiting on waiting.org_id = o.id
         where bound.org_id is not null or waiting.org_id is not null order by lower(o.name), o.id",
    )
    .bind(id)
    .bind(revision);
    let users: Vec<User> = in_time(&mut tx, users).await?.ok_or_else(too_slow)?;
    Ok(Json(window(page, users, |user| user.id)?))
}

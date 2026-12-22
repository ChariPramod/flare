mod audience;
mod extra;
mod kind;
mod notify;
mod receiving;
mod relation;
mod sending;
mod source;

use super::{deliveries::events_of, refused};
use axum::extract::Path;
use axum::{Json, Router, extract::State, routing::get};
use flare_core::{ApiError, App, Principal, Result};
use kind::Kind;
use relation::{Item, Object, Relation};
use serde::Serialize;

pub fn router() -> Router<App> {
    Router::new().route("/v1/connections/{kind}/{id}", get(connections))
}

#[derive(Serialize)]
struct Connections {
    object: Object,
    data: Vec<Item>,
}

fn relations(object: &Object) -> Vec<Relation> {
    match object.kind {
        Kind::Email => sending::email(object),
        Kind::Domain => sending::domain(object),
        Kind::ApiKey => sending::api_key(object),
        Kind::Suppression => sending::suppression(object),
        Kind::Log => sending::log(object),
        Kind::Contact => audience::contact(object),
        Kind::Template => audience::template(object),
        Kind::Broadcast => audience::broadcast(object),
        Kind::Automation => audience::automation(object),
        Kind::Image => audience::image(),
        Kind::Segment => audience::segment(object),
        Kind::List => audience::list(object),
        Kind::AudienceTopic => audience::topic(object),
        Kind::Workflow => notify::workflow(object),
        Kind::Subscriber => notify::subscriber(object),
        Kind::Topic => notify::topic(object),
        Kind::Layout => notify::layout(),
        Kind::Integration => notify::integration(object),
        Kind::Inbox => receiving::inbox(object),
        Kind::Inbound => receiving::inbound(object),
        Kind::Webhook => receiving::webhook(object),
        _ => Vec::new(),
    }
}

async fn connections(
    State(app): State<App>,
    principal: Principal,
    Path((kind, id)): Path<(String, String)>,
) -> Result<Json<Connections>> {
    let kind = Kind::parse(&kind).ok_or_else(|| {
        refused(format!(
            "`{kind:.40}` is not a kind of object with connections."
        ))
    })?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut object = relation::find(&mut tx, kind, &id)
        .await?
        .ok_or_else(|| ApiError::not_found("Object"))?;
    if matches!(kind, Kind::Email | Kind::Inbound) {
        object.events = events_of(&app, principal.tenant, object.key).await?;
    }
    let mut data = Vec::new();
    for relation in relations(&object) {
        data.extend(relation.read(&mut tx, &object).await?);
    }
    let mut person = None;
    match kind {
        Kind::Segment | Kind::List | Kind::AudienceTopic => {
            data.insert(0, extra::members(&mut tx, &object).await?);
        }
        Kind::Contact => data.extend(extra::segments(&mut tx, object.key).await?),
        Kind::ApiKey => person = extra::creator(&mut tx, object.key).await?,
        Kind::Log => {
            let (named, actor) = extra::touched(&mut tx, object.key).await?;
            let known = |item: &Item| {
                data.iter()
                    .any(|one| one.kind == item.kind && one.id == item.id)
            };
            data.extend(named.filter(|item| !known(item)));
            person = actor;
        }
        _ => {}
    }
    tx.commit().await?;
    data.extend(extra::person(&app, principal.tenant, person).await?);
    Ok(Json(Connections { object, data }))
}

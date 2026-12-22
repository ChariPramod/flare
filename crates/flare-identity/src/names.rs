use crate::{audit, input::length};
use axum::{Extension, Json, Router, extract::State, routing::patch};
use flare_core::{
    ApiError, App, Principal, Result,
    auth::Action,
    v1::{Body, Id, bad_request},
};
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

const PRODUCTION: &str = "Production";
const LONGEST: usize = 120;
const LONGEST_ENVIRONMENT: usize = 40;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/organization", patch(rename_organization))
        .route("/v1/environments/{id}", patch(rename_environment))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    name: String,
}

impl Rename {
    fn checked(&self, longest: usize) -> Result<&str> {
        let name = self.name.trim();
        length("name", name, 1..=longest)?;
        if name.chars().any(char::is_control) {
            return Err(bad_request(ApiError::validation(
                "The `name` cannot contain control characters.",
            )));
        }
        Ok(name)
    }
}

async fn rename_organization(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Body(input): Body<Rename>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageTeam)?;
    let name = input.checked(LONGEST)?;
    let id = principal.tenant.org_id;
    let mut tx = app.db.begin().await?;
    let before: String =
        sqlx::query_scalar("select name from organizations where id = $1 for update")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
    if before != name {
        sqlx::query("update organizations set name = $2 where id = $1")
            .bind(id)
            .bind(name)
            .execute(&mut *tx)
            .await?;
        let change = json!({"from": before, "to": name});
        audit::record(&mut tx, &principal, "organization.renamed", id, change).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id": id, "name": name})))
}

async fn rename_environment(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    Id(id): Id,
    Body(input): Body<Rename>,
) -> Result<Json<Value>> {
    principal.require(Action::ManageTeam)?;
    let name = input.checked(LONGEST_ENVIRONMENT)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let all: Vec<(Uuid, String, String)> = sqlx::query_as(
        "select id, name, coalesce(label, name) from environments order by name for update",
    )
    .fetch_all(&mut *tx)
    .await?;
    let (_, kind, before) = all
        .iter()
        .find(|(other, _, _)| *other == id)
        .ok_or_else(|| ApiError::not_found("Environment"))?;
    if kind == PRODUCTION {
        return Err(bad_request(ApiError::validation(
            "Production cannot be renamed. Its name switches on the checks for real sending.",
        )));
    }
    let taken = |(other, kind, shown): &(Uuid, String, String)| {
        *other != id
            && [kind, shown]
                .iter()
                .any(|used| used.to_lowercase() == name.to_lowercase())
    };
    if all.iter().any(taken) {
        return Err(ApiError::conflict(
            "environment_exists",
            format!("Another environment is already called {name}."),
        ));
    }
    if before != name {
        sqlx::query("update environments set label = nullif($2, name) where id = $1")
            .bind(id)
            .bind(name)
            .execute(&mut *tx)
            .await?;
        let change = json!({"from": before, "to": name});
        audit::record(&mut tx, &principal, "environment.renamed", id, change).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"id": id, "name": name, "production": false})))
}

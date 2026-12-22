use crate::{
    guard::{Operator, Record},
    input::{Place, email, trimmed},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use chrono::{DateTime, Utc};
use flare_core::{ApiError, App, Result, db::Tx, db::advisory_lock, v1::Body};
use flare_identity::{
    input::bad,
    invites::{self, Invite},
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{collections::HashSet, sync::LazyLock};
use uuid::Uuid;

const MAX_SLUG: usize = 60;

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/operator/organizations", post(onboard))
        .route(
            "/v1/operator/organizations/{org_id}/owner-invite",
            post(invite_owner),
        )
}

#[derive(Serialize)]
struct Sent {
    #[serde(flatten)]
    invite: Invite,
    email_sent: bool,
}

async fn send(app: &App, organization: &str, invite: Invite) -> Sent {
    Sent {
        email_sent: invites::send(app, organization, &invite).await,
        invite,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Onboard {
    name: String,
    owner_email: String,
}

#[derive(Serialize)]
struct Onboarded {
    id: Uuid,
    name: String,
    slug: String,
    created_at: DateTime<Utc>,
    invite: Sent,
}

fn organization_name(value: &str) -> Result<String> {
    static HIDDEN: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\p{C}").expect("the pattern is valid"));
    let name = trimmed("name", value, 1..=120)?;
    if HIDDEN.is_match(&name) {
        return Err(bad(
            "The `name` cannot contain control or invisible characters.",
        ));
    }
    Ok(name)
}

fn slug(decomposed: &str) -> String {
    static MARKS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\p{M}").expect("the pattern is valid"));
    static OTHER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new("[^a-z0-9]+").expect("the pattern is valid"));
    let lower = decomposed.to_lowercase();
    let dashed = OTHER
        .replace_all(&MARKS.replace_all(&lower, ""), "-")
        .into_owned();
    let mut slug = dashed.trim_matches('-').to_owned();
    slug.truncate(MAX_SLUG);
    if slug.is_empty() {
        slug.push_str("organization");
    }
    slug
}

async fn free_slug(tx: &mut Tx, name: &str) -> sqlx::Result<String> {
    let decomposed: String = sqlx::query_scalar("select normalize($1, NFKD)")
        .bind(name)
        .fetch_one(&mut **tx)
        .await?;
    let base = slug(&decomposed);
    let taken: Vec<String> =
        sqlx::query_scalar("select slug from organizations where starts_with(slug, $1)")
            .bind(&base)
            .fetch_all(&mut **tx)
            .await?;
    let taken: HashSet<String> = taken.into_iter().collect();
    let mut slug = base.clone();
    let mut suffix = 2;
    while taken.contains(&slug) {
        slug = format!("{base}-{suffix}");
        suffix += 1;
    }
    Ok(slug)
}

async fn onboard(
    State(app): State<App>,
    operator: Operator,
    Body(input): Body<Onboard>,
) -> Result<(StatusCode, Json<Onboarded>)> {
    let name = organization_name(&input.name)?;
    let owner_email = email("owner_email", &input.owner_email)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    advisory_lock(tx, "operator-onboarding").await?;
    let duplicate: bool = sqlx::query_scalar(
        "select exists(select 1 from organizations where lower(name) = lower($1))",
    )
    .bind(&name)
    .fetch_one(&mut **tx)
    .await?;
    if duplicate {
        return Err(ApiError::conflict(
            "organization_exists",
            "An organization with this name already exists",
        ));
    }
    let slug = free_slug(tx, &name).await?;
    let (id, created_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        "insert into organizations(name, slug) values ($1, $2) returning id, created_at",
    )
    .bind(&name)
    .bind(&slug)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query(
        "insert into environments(org_id, name) values ($1, 'Development'), ($1, 'Production')",
    )
    .bind(id)
    .execute(&mut **tx)
    .await?;
    let invite = invites::create(tx, &app, id, &owner_email, "owner").await?;
    change
        .commit(Record::Organization {
            org_id: id,
            action: "operator.organization.created",
            metadata: json!({"name": name, "owner_email": owner_email}),
        })
        .await?;
    let invite = send(&app, &name, invite).await;
    Ok((
        StatusCode::CREATED,
        Json(Onboarded {
            id,
            name,
            slug,
            created_at,
            invite,
        }),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OwnerInvite {
    email: String,
}

async fn invite_owner(
    State(app): State<App>,
    operator: Operator,
    Place(org_id): Place<Uuid>,
    Body(input): Body<OwnerInvite>,
) -> Result<(StatusCode, Json<Sent>)> {
    let owner_email = email("email", &input.email)?;
    let mut change = operator.begin(&app).await?;
    let tx = change.tx();
    let name: String =
        sqlx::query_scalar("select name from organizations where id = $1 for update")
            .bind(org_id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| ApiError::not_found("Organization"))?;
    let has_members: bool =
        sqlx::query_scalar("select exists(select 1 from memberships where org_id = $1)")
            .bind(org_id)
            .fetch_one(&mut **tx)
            .await?;
    if has_members {
        return Err(ApiError::conflict(
            "organization_has_members",
            "This organization has members, who manage their own team",
        ));
    }
    advisory_lock(tx, &format!("{org_id}/team-invites")).await?;
    sqlx::query(
        "update invites set expires_at = now()
         where org_id = $1 and accepted_at is null and expires_at > now()",
    )
    .bind(org_id)
    .execute(&mut **tx)
    .await?;
    let invite = invites::create(tx, &app, org_id, &owner_email, "owner").await?;
    change
        .commit(Record::Organization {
            org_id,
            action: "operator.owner.invited",
            metadata: json!({"owner_email": owner_email}),
        })
        .await?;
    Ok((StatusCode::CREATED, Json(send(&app, &name, invite).await)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs_are_short_and_plain() {
        assert_eq!(
            slug("Socie\u{301}te\u{301} d'E\u{301}nergie"),
            "societe-d-energie"
        );
        assert_eq!(slug("  Acme -- Inc. "), "acme-inc");
        assert_eq!(slug("日本"), "organization");
        assert_eq!(slug(&"a".repeat(80)).len(), MAX_SLUG);
    }

    #[test]
    fn names_have_no_hidden_characters() {
        assert_eq!(organization_name("  Acme ").unwrap(), "Acme");
        for refused in ["", "  ", "a\nb", "a\u{200b}b", "a\u{202e}b", "a\0b"] {
            assert!(organization_name(refused).is_err(), "{refused:?}");
        }
        assert!(organization_name(&"a".repeat(121)).is_err());
    }
}

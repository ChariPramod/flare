use crate::{audit, input};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, NaiveDate, Utc};
use flare_core::{
    ApiError, App, Body, Id, Listing, Params, Principal, Result, db::Tx, error::violates,
    page::PageQuery,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;
use uuid::Uuid;

const MAX_TEXT: usize = 4000;
const MAX_KEY: usize = 50;
const LARGEST_WHOLE: f64 = 9_007_199_254_740_992.0;
const RESERVED: &[&str] = &[
    "constructor",
    "prototype",
    "__proto__",
    "FLARE_UNSUBSCRIBE_URL",
    "RESEND_UNSUBSCRIBE_URL",
];

pub fn router() -> Router<App> {
    Router::new()
        .route("/contact-properties", get(list).post(create))
        .route(
            "/contact-properties/{id}",
            get(retrieve).patch(update).delete(remove),
        )
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "text", rename_all = "lowercase")]
pub enum Kind {
    String,
    Number,
    Boolean,
    Date,
}

pub fn parse_date(value: &str) -> bool {
    match value.as_bytes().get(10) {
        None => value.len() == 10 && NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok(),
        Some(b'T') => DateTime::parse_from_rfc3339(value).is_ok(),
        Some(_) => false,
    }
}

fn parse_number(text: &str) -> Option<Value> {
    if let Ok(whole) = text.parse::<i64>() {
        return Some(whole.into());
    }
    let number: f64 = text.parse().ok()?;
    if number.fract() == 0.0 && number.abs() < LARGEST_WHOLE {
        return Some((number as i64).into());
    }
    serde_json::Number::from_f64(number).map(Value::Number)
}

impl Kind {
    pub fn check(self, value: &Value) -> std::result::Result<(), String> {
        match (self, value) {
            (Self::String, Value::String(text)) => {
                if text.chars().count() > MAX_TEXT || text.contains('\0') {
                    return Err(format!("text can have at most {MAX_TEXT} characters."));
                }
                Ok(())
            }
            (Self::Number, Value::Number(_)) | (Self::Boolean, Value::Bool(_)) => Ok(()),
            (Self::Date, Value::String(text)) if parse_date(text) => Ok(()),
            (Self::String, _) => Err("the value must be a string.".into()),
            (Self::Number, _) => Err("the value must be a number.".into()),
            (Self::Boolean, _) => Err("the value must be true or false.".into()),
            (Self::Date, _) => Err(
                "the value must be a date such as `2026-12-31` or `2026-12-31T09:00:00Z`.".into(),
            ),
        }
    }

    pub fn read(self, text: &str) -> std::result::Result<Value, String> {
        let text = text.trim();
        let value =
            match self {
                Self::String | Self::Date => Value::from(text),
                Self::Number => {
                    parse_number(text).ok_or_else(|| format!("`{text:.40}` is not a number."))?
                }
                Self::Boolean => Value::Bool(read_bool(text).ok_or_else(|| {
                    format!("`{text:.40}` is not a boolean such as true or false.")
                })?),
            };
        self.check(&value).map(|()| value)
    }
}

pub fn read_bool(text: &str) -> Option<bool> {
    match text.trim().to_ascii_lowercase().as_str() {
        "true" | "t" | "yes" | "y" | "1" => Some(true),
        "false" | "f" | "no" | "n" | "0" => Some(false),
        _ => None,
    }
}

pub fn is_reserved(name: &str) -> bool {
    RESERVED[..3].contains(&name)
}

pub fn is_key(key: &str) -> bool {
    let mut bytes = key.bytes();
    bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        && key.len() <= 64
        && !RESERVED.contains(&key)
}

pub fn is_scalar(value: &Value) -> bool {
    match value {
        Value::Array(_) | Value::Object(_) => false,
        Value::String(text) => text.chars().count() <= MAX_TEXT,
        _ => true,
    }
}

pub fn check_key(key: &str) -> Result<()> {
    if !is_key(key) || key.len() > MAX_KEY {
        return Err(ApiError::validation(format!(
            "`{key:.60}` cannot be a property key. Use up to {MAX_KEY} letters, digits and underscores, starting with a letter."
        )));
    }
    Ok(())
}

#[derive(Default)]
pub struct Definitions(HashMap<String, (Kind, Option<Value>)>);

impl Definitions {
    pub async fn load(tx: &mut Tx) -> Result<Self> {
        let rows: Vec<(String, Kind, Option<Value>)> =
            sqlx::query_as("select name, type, fallback from contact_properties")
                .fetch_all(&mut **tx)
                .await?;
        Ok(Self(
            rows.into_iter()
                .map(|(name, kind, fallback)| (name, (kind, fallback)))
                .collect(),
        ))
    }

    pub fn get(&self, name: &str) -> Option<Kind> {
        self.0.get(name).map(|(kind, _)| *kind)
    }

    pub fn fallbacks(&self) -> impl Iterator<Item = (&String, &Value)> {
        self.0
            .iter()
            .filter_map(|(name, (_, fallback))| Some((name, fallback.as_ref()?)))
    }

    pub fn check(&self, values: &Map<String, Value>) -> Result<()> {
        for (name, value) in values {
            let kind = self.get(name).ok_or_else(|| {
                ApiError::validation(format!("The contact property `{name:.60}` does not exist."))
                    .hint("Create it first with POST /contact-properties.")
            })?;
            if !value.is_null() {
                kind.check(value).map_err(|message| {
                    ApiError::validation(format!("Invalid `properties.{name}`: {message}"))
                })?;
            }
        }
        Ok(())
    }

    pub fn describe(&self, values: &Value) -> Value {
        let described: Map<String, Value> = values
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(_, value)| !value.is_null())
            .map(|(name, value)| {
                let kind = self.get(name).unwrap_or(match value {
                    Value::Number(_) => Kind::Number,
                    Value::Bool(_) => Kind::Boolean,
                    _ => Kind::String,
                });
                (name.clone(), json!({"value": value, "type": kind}))
            })
            .collect();
        Value::Object(described)
    }
}

#[derive(sqlx::FromRow)]
struct Property {
    id: Uuid,
    name: String,
    r#type: Kind,
    fallback: Option<Value>,
    created_at: DateTime<Utc>,
}

impl Property {
    fn json(self) -> Value {
        json!({
            "id": self.id, "key": self.name, "type": self.r#type,
            "fallback_value": self.fallback, "created_at": self.created_at,
        })
    }
}

async fn find(tx: &mut Tx, id: Uuid) -> Result<Property> {
    sqlx::query_as(
        "select id, name, type, fallback, created_at from contact_properties where id = $1 for update",
    )
    .bind(id)
    .fetch_optional(&mut **tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Contact property"))
}

pub async fn insert(
    tx: &mut Tx,
    principal: &Principal,
    key: &str,
    kind: Kind,
    fallback: Option<Value>,
) -> Result<Uuid> {
    let id: Uuid = sqlx::query_scalar(
        "insert into contact_properties(org_id, environment_id, name, type, fallback)
         values ($1, $2, $3, $4, $5) returning id",
    )
    .bind(principal.tenant.org_id)
    .bind(principal.tenant.environment_id)
    .bind(key)
    .bind(kind)
    .bind(fallback)
    .fetch_one(&mut **tx)
    .await
    .map_err(|error| {
        if violates(&error, "contact_properties_pkey") {
            ApiError::conflict(
                "validation_error",
                format!("The contact property `{key}` already exists."),
            )
        } else {
            error.into()
        }
    })?;
    audit::record(
        tx,
        principal,
        "contact_property.created",
        id,
        json!({"key": key}),
    )
    .await?;
    Ok(id)
}

pub async fn set_fallback(tx: &mut Tx, id: Uuid, fallback: Option<Value>) -> sqlx::Result<()> {
    sqlx::query("update contact_properties set fallback = $2 where id = $1")
        .bind(id)
        .bind(fallback)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub fn check_fallback(kind: Kind, value: Option<Value>) -> Result<Option<Value>> {
    let value = value.filter(|value| !value.is_null());
    if let Some(value) = &value {
        kind.check(value).map_err(|message| {
            ApiError::validation(format!("Invalid `fallback_value`: {message}"))
        })?;
    }
    Ok(value)
}

#[derive(Deserialize)]
struct Create {
    key: String,
    r#type: Kind,
    #[serde(default)]
    fallback_value: Option<Value>,
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    Body(body): Body<Create>,
) -> Result<(StatusCode, Json<Value>)> {
    check_key(&body.key)?;
    let fallback = check_fallback(body.r#type, body.fallback_value)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let id = insert(&mut tx, &principal, &body.key, body.r#type, fallback).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({"object": "contact_property", "id": id})),
    ))
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, name, type, fallback, created_at from contact_properties where true",
    );
    page.push(&mut query, "contact_properties");
    let rows: Vec<Property> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(rows).map(Property::json)))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let mut value = find(&mut tx, id).await?.json();
    value["object"] = "contact_property".into();
    Ok(Json(value))
}

#[derive(Deserialize)]
struct Update {
    #[serde(default, deserialize_with = "input::nullable")]
    fallback_value: Option<Option<Value>>,
}

async fn update(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Update>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let property = find(&mut tx, id).await?;
    if let Some(value) = body.fallback_value {
        set_fallback(&mut tx, id, check_fallback(property.r#type, value)?).await?;
    }
    tx.commit().await?;
    Ok(Json(json!({"object": "contact_property", "id": id})))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let property = find(&mut tx, id).await?;
    let segments: Vec<String> = sqlx::query_scalar(
        "select name from audience_segments
         where exists (select 1 from jsonb_array_elements(definition -> 'rules') rule where rule ->> 'field' = $1)
         limit 5",
    )
    .bind(format!("properties.{}", property.name))
    .fetch_all(&mut *tx)
    .await?;
    if !segments.is_empty() {
        return Err(ApiError::conflict(
            "resource_in_use",
            format!(
                "These segments filter on this property: {}.",
                segments.join(", ")
            ),
        )
        .hint("Delete the segments or change their filter first."));
    }
    sqlx::query("delete from contact_properties where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("update contacts set properties = properties - $1 where properties ? $1")
        .bind(&property.name)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        &principal,
        "contact_property.deleted",
        id,
        json!({"key": property.name}),
    )
    .await?;
    tx.commit().await?;
    Ok(Json(
        json!({"object": "contact_property", "id": id, "deleted": true}),
    ))
}

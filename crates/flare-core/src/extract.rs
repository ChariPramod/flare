use crate::error::{ApiError, Result};
use axum::{
    body::Bytes,
    extract::{FromRequest, FromRequestParts, Path, Query, Request},
    http::{StatusCode, request::Parts},
};
use serde::de::DeserializeOwned;
use uuid::Uuid;

pub struct Body<T>(pub T);

pub fn parse_json<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let bytes = if bytes.iter().all(u8::is_ascii_whitespace) {
        b"{}"
    } else {
        bytes
    };
    let mut deserializer = serde_json::Deserializer::from_slice(bytes);
    let value = serde_path_to_error::deserialize(&mut deserializer).map_err(describe)?;
    deserializer
        .end()
        .map_err(|error| ApiError::validation(format!("Invalid JSON: {error}")))?;
    Ok(value)
}

pub fn parse_value<T: DeserializeOwned>(value: serde_json::Value) -> Result<T> {
    serde_path_to_error::deserialize(value).map_err(describe)
}

fn describe(error: serde_path_to_error::Error<serde_json::Error>) -> ApiError {
    let path = error.path().to_string();
    let inner = error.into_inner();
    if inner.is_syntax() || inner.is_eof() {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "validation_error",
            format!("Invalid JSON: {inner}"),
        );
    }
    let detail = inner.to_string();
    if let Some(field) = detail
        .strip_prefix("missing field `")
        .and_then(|rest| rest.split('`').next())
    {
        let field = match path.as_str() {
            "." | "?" => field.to_owned(),
            path => format!("{path}.{field}"),
        };
        return ApiError::missing_field(&field);
    }
    let detail = detail.split(" at line ").next().unwrap_or(&detail);
    match path.as_str() {
        "." | "?" => ApiError::validation(detail),
        path => ApiError::validation(format!("Invalid `{path}` field: {detail}")),
    }
}

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self> {
        let bytes = Bytes::from_request(request, state).await.map_err(|error| {
            ApiError::new(error.status(), "validation_error", error.body_text())
        })?;
        Ok(Self(parse_json(&bytes)?))
    }
}

pub struct Params<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for Params<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Query::<T>::from_request_parts(parts, state)
            .await
            .map(|Query(value)| Self(value))
            .map_err(|error| ApiError::validation(error.body_text()))
    }
}

pub struct Id(pub Uuid);

impl<S: Send + Sync> FromRequestParts<S> for Id {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<Uuid>::from_request_parts(parts, state)
            .await
            .map(|Path(id)| Self(id))
            .map_err(|_| ApiError::validation("The `id` must be a valid UUID."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Debug, Deserialize)]
    struct Outer {
        #[allow(dead_code)]
        inner: Inner,
    }

    #[derive(Debug, Deserialize)]
    struct Inner {
        #[allow(dead_code)]
        count: u32,
    }

    #[test]
    fn errors_name_the_field() {
        let missing = parse_json::<Outer>(br#"{"inner":{}}"#).unwrap_err();
        assert_eq!(missing.name, "missing_required_field");
        assert_eq!(missing.message, "Missing `inner.count` field.");
        let wrong = parse_json::<Outer>(br#"{"inner":{"count":"x"}}"#).unwrap_err();
        assert!(wrong.message.starts_with("Invalid `inner.count` field"));
        let syntax = parse_json::<Outer>(b"{").unwrap_err();
        assert_eq!(syntax.status, StatusCode::BAD_REQUEST);
    }
}

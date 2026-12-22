use crate::{
    error::{ApiError, Result},
    extract,
};
use axum::{
    extract::{FromRequest, FromRequestParts, Request},
    http::{StatusCode, request::Parts},
};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 25;
const MAX_LIMIT: i64 = 100;
const MAX_PAGE: i64 = 100_000;

pub fn bad_request(mut error: ApiError) -> ApiError {
    if error.status == StatusCode::UNPROCESSABLE_ENTITY {
        error.status = StatusCode::BAD_REQUEST;
    }
    error
}

pub struct Body<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Body<T> {
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self> {
        extract::Body::from_request(request, state)
            .await
            .map(|extract::Body(value)| Self(value))
            .map_err(bad_request)
    }
}

pub struct Params<T>(pub T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequestParts<S> for Params<T> {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        extract::Params::from_request_parts(parts, state)
            .await
            .map(|extract::Params(value)| Self(value))
            .map_err(bad_request)
    }
}

pub struct Id(pub Uuid);

impl<S: Send + Sync> FromRequestParts<S> for Id {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        extract::Id::from_request_parts(parts, state)
            .await
            .map(|extract::Id(id)| Self(id))
            .map_err(bad_request)
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
pub struct NumberedQuery {
    pub page: Option<i64>,
    pub limit: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Numbered {
    pub page: i64,
    pub limit: i64,
}

#[derive(Debug, Serialize)]
pub struct Rows<T> {
    pub data: Vec<T>,
    pub page: i64,
    pub limit: i64,
}

impl TryFrom<NumberedQuery> for Numbered {
    type Error = ApiError;

    fn try_from(query: NumberedQuery) -> Result<Self> {
        let page = query.page.unwrap_or(1);
        let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
        if !(1..=MAX_PAGE).contains(&page) || !(1..=MAX_LIMIT).contains(&limit) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "validation_error",
                "The `page` must be 1 or more, and the `limit` between 1 and 100.",
            ));
        }
        Ok(Self { page, limit })
    }
}

impl Numbered {
    pub fn offset(self) -> i64 {
        (self.page - 1) * self.limit
    }

    pub fn rows<T>(self, data: Vec<T>) -> Rows<T> {
        Rows {
            data,
            page: self.page,
            limit: self.limit,
        }
    }
}

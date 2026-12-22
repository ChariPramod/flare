use axum::{
    extract::{FromRequestParts, Path},
    http::request::Parts,
};
use flare_core::{ApiError, Result};

pub struct Named(pub String);

impl<S: Send + Sync> FromRequestParts<S> for Named {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self> {
        Path::<String>::from_request_parts(parts, state)
            .await
            .ok()
            .map(|Path(name)| name)
            .filter(|name| !name.contains('\0'))
            .map(Self)
            .ok_or_else(|| ApiError::validation("The id in the address is not valid text."))
    }
}

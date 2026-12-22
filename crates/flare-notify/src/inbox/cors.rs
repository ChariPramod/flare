use axum::{
    extract::Request,
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};

pub async fn cors(request: Request, next: Next) -> Response {
    if !request.uri().path().starts_with("/inbox/") {
        return next.run(request).await;
    }
    let preflight = request.method() == Method::OPTIONS
        && request
            .headers()
            .contains_key(header::ACCESS_CONTROL_REQUEST_METHOD);
    let mut response = if preflight {
        StatusCode::NO_CONTENT.into_response()
    } else {
        next.run(request).await
    };
    open(response.headers_mut(), preflight);
    response
}

fn open(headers: &mut HeaderMap, preflight: bool) {
    headers.remove(header::ACCESS_CONTROL_ALLOW_CREDENTIALS);
    let mut allow = |name, value| headers.insert(name, HeaderValue::from_static(value));
    allow(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if preflight {
        allow(
            header::ACCESS_CONTROL_ALLOW_METHODS,
            "GET, POST, PATCH, OPTIONS",
        );
        allow(
            header::ACCESS_CONTROL_ALLOW_HEADERS,
            "authorization, content-type, last-event-id",
        );
        allow(header::ACCESS_CONTROL_MAX_AGE, "600");
    }
}

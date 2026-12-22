use crate::input::{bad, person};
use axum::{
    Extension, Json, Router,
    body::to_bytes,
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, uri::PathAndQuery},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::post,
};
use chrono::Utc;
use flare_core::{
    ApiError, App, Principal, Result,
    auth::SessionIdentity,
    client::VerifiedAddress,
    db::Tx,
    extract::parse_json,
    transfer::{self, Grant, Input},
};
use uuid::Uuid;

const PATH: &str = "/v1/browser-transfers";
const MAX_REQUEST: usize = 4096;
const ALLOWED_HEADERS: &str =
    "authorization, content-type, idempotency-key, traceparent, x-org-id, x-environment-id";

pub fn router() -> Router<App> {
    Router::new().route(PATH, post(issue))
}

async fn issue(
    State(app): State<App>,
    Extension(principal): Extension<Principal>,
    request: Request,
) -> Result<(
    StatusCode,
    [(header::HeaderName, &'static str); 1],
    Json<Grant>,
)> {
    let person =
        person(&principal).map_err(|_| transfer::forbidden("A user session is required"))?;
    let (parts, body) = request.into_parts();
    transfer::unique_headers(&parts.headers)?;
    let origins = transfer::origins(&app.config)?;
    let origin = parts.headers.get(header::ORIGIN);
    let same_origin = origin.is_some_and(|origin| origin.as_bytes() == origins.web.as_bytes());
    if !same_origin && parts.extensions.get::<VerifiedAddress>().is_none() {
        return Err(transfer::forbidden("Invalid browser transfer origin"));
    }
    let body = to_bytes(body, MAX_REQUEST)
        .await
        .map_err(|_| bad("Browser transfer grant requests must be at most 4096 bytes"))?;
    let input: Input = parse_json(&body).map_err(|error| {
        bad(format!(
            "Invalid browser transfer request. {}",
            error.message
        ))
    })?;
    input.check().map_err(bad)?;
    if let Input::EmailSend { body_bytes, .. } = &input
        && *body_bytes > app.config.body_limit_bytes as u64
    {
        return Err(bad("Browser transfer exceeds the API body limit"));
    }
    let identity = SessionIdentity {
        user_id: person.user_id,
        session_id: person.session_id,
        tenant: principal.tenant,
    };
    let live = transfer::live(&app, identity, &input).await?;
    let mut tx = app.tenant(principal.tenant).await?;
    check_resource(&mut tx, &input).await?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(transfer::grant(&app, &live, input, Utc::now())?),
    ))
}

async fn check_resource(tx: &mut Tx, input: &Input) -> Result<()> {
    let (resource, statement, id, file) = match input {
        Input::EmailSend { .. } => return Ok(()),
        Input::EmailDetail { message_id } | Input::EmailSource { message_id } => (
            "Email",
            "select exists(select 1 from messages where id = $1 and $2 = $2)",
            message_id,
            Uuid::nil(),
        ),
        Input::InboundBody { message_id } | Input::InboundRaw { message_id } => (
            "Inbound message",
            "select exists(select 1 from inbound_messages where id = $1 and $2 = $2)",
            message_id,
            Uuid::nil(),
        ),
        Input::InboundAttachment {
            message_id,
            attachment_id,
        } => (
            "Attachment",
            "select exists(select 1 from inbound_attachments a join inbound_messages m on m.id = a.inbound_id
                where m.id = $1 and a.id = $2)",
            message_id,
            *attachment_id,
        ),
    };
    let known: bool = sqlx::query_scalar(statement)
        .bind(id)
        .bind(file)
        .fetch_one(&mut **tx)
        .await?;
    if !known {
        return Err(ApiError::not_found(resource));
    }
    Ok(())
}

fn transfer_method(target: &str) -> Option<Method> {
    if target == PATH {
        return Some(Method::POST);
    }
    let (path, query) = target
        .split_once('?')
        .map_or((target, None), |(path, query)| (path, Some(query)));
    [Method::POST, Method::GET].into_iter().find(|method| {
        transfer::operation(method, path).is_some_and(|operation| {
            let binary = matches!(operation, "inbound.raw" | "inbound.attachment");
            query == binary.then_some("format=binary")
        })
    })
}

fn preflight(web: &str, method: &Method, headers: &HeaderMap) -> Result<Response> {
    let wanted = headers
        .get(header::ACCESS_CONTROL_REQUEST_HEADERS)
        .map_or(Ok(""), |value| value.to_str());
    let allowed = wanted.is_ok_and(|wanted| {
        wanted
            .split(',')
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .all(|name| {
                ALLOWED_HEADERS
                    .split(", ")
                    .any(|known| known.eq_ignore_ascii_case(name))
            })
    });
    let same_origin = headers
        .get(header::ORIGIN)
        .is_some_and(|origin| origin.as_bytes() == web.as_bytes());
    if !allowed || !same_origin {
        return Err(transfer::forbidden(
            "Browser transfer preflight unavailable or disallowed",
        ));
    }
    let origin = HeaderValue::from_str(web).map_err(ApiError::internal)?;
    let mut response = StatusCode::NO_CONTENT.into_response();
    let answer = response.headers_mut();
    answer.insert(header::VARY, HeaderValue::from_static("Origin"));
    answer.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    answer.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_str(method.as_str()).map_err(ApiError::internal)?,
    );
    answer.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static(ALLOWED_HEADERS),
    );
    answer.insert(
        header::ACCESS_CONTROL_MAX_AGE,
        HeaderValue::from_static("300"),
    );
    Ok(response)
}

pub async fn cors(State(app): State<App>, request: Request, next: Next) -> Response {
    let target = request
        .uri()
        .path_and_query()
        .map_or("", PathAndQuery::as_str);
    let asked = request.headers().get(header::ACCESS_CONTROL_REQUEST_METHOD);
    let method = transfer_method(target).filter(|method| {
        request.method() == Method::OPTIONS
            && asked.is_some_and(|asked| asked.as_bytes() == method.as_str().as_bytes())
    });
    let Some(method) = method else {
        return next.run(request).await;
    };
    match transfer::origins(&app.config) {
        Ok(origins) => preflight(&origins.web, &method, request.headers())
            .unwrap_or_else(IntoResponse::into_response),
        Err(_) if target != PATH => next.run(request).await,
        Err(error) => error.into_response(),
    }
}

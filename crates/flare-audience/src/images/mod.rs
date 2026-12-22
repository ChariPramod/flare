mod format;

use crate::{audit, authors::Authors, input};
use axum::{
    Json, Router,
    body::Body,
    extract::{
        Multipart, Path, State,
        multipart::{Field, MultipartError, MultipartRejection},
    },
    http::{HeaderValue, StatusCode, header},
    response::Response,
    routing::get,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Params, Principal, Result,
    config::Config,
    crypto::random_bytes,
    db::{Tx, advisory_lock, enter_tenant},
    page::PageQuery,
};
use flare_delivery::{remove_files, tombstone_files};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_IMAGE: usize = 5 * 1024 * 1024;
const MAX_NAME: usize = 200;
const MAX_TOKEN: usize = 100;
const COLUMNS: &str =
    "select id, name, token, content_type, size, width, height, created_by, created_at from images";

pub fn router() -> Router<App> {
    Router::new()
        .route("/images", get(list).post(create))
        .route("/images/{id}", get(retrieve).delete(remove))
}

pub fn public_router() -> Router<App> {
    Router::new().route("/i/{token}", get(show))
}

struct Limits {
    count: i64,
    bytes: i64,
}

impl Limits {
    fn load(config: &Config) -> Self {
        let read = |name: &str, default: i64| {
            config
                .env
                .get(name)
                .and_then(|value| value.parse().ok())
                .filter(|value| *value > 0)
                .unwrap_or(default)
        };
        Self {
            count: read("IMAGE_MAX_COUNT", 1000),
            bytes: read("IMAGE_MAX_TOTAL_BYTES", 1024 * 1024 * 1024),
        }
    }

    async fn check(&self, tx: &mut Tx, org: Uuid, size: usize) -> Result<()> {
        let (count, bytes): (i64, i64) = sqlx::query_as(
            "select count(*), coalesce(sum(size), 0)::bigint from images where org_id = $1",
        )
        .bind(org)
        .fetch_one(&mut **tx)
        .await?;
        let message = if count >= self.count {
            format!("Your workspace can keep up to {} images.", self.count)
        } else if bytes + size as i64 > self.bytes {
            format!(
                "The images of your workspace can take up to {} MB in total.",
                self.bytes / (1024 * 1024)
            )
        } else {
            return Ok(());
        };
        Err(ApiError::validation(message)
            .code("image_limit_reached")
            .hint("Delete images that no email needs any more."))
    }
}

#[derive(sqlx::FromRow)]
struct Image {
    id: Uuid,
    name: String,
    token: String,
    content_type: String,
    size: i32,
    width: i32,
    height: i32,
    created_by: Option<Uuid>,
    created_at: DateTime<Utc>,
}

impl Image {
    fn json(&self, app: &App, authors: &Authors) -> Value {
        let base = app.config.public_api_url.trim_end_matches('/');
        json!({
            "id": self.id,
            "name": self.name,
            "url": format!("{base}/i/{}", self.token),
            "content_type": self.content_type,
            "size": self.size,
            "width": self.width,
            "height": self.height,
            "created_by": authors.json(self.created_by),
            "created_at": self.created_at,
        })
    }
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" where true");
    page.push(&mut query, "images");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Image> = query.build_query_as().fetch_all(&mut *tx).await?;
    let ids = rows.iter().filter_map(|image| image.created_by).collect();
    let authors = Authors::load(&app, tx, ids).await?;
    Ok(Json(
        page.finish(rows).map(|image| image.json(&app, &authors)),
    ))
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let mut query = QueryBuilder::new(COLUMNS);
    query.push(" where id = ").push_bind(id);
    let mut tx = app.tenant(principal.tenant).await?;
    let image: Image = query
        .build_query_as()
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Image"))?;
    let authors = Authors::load(&app, tx, image.created_by.into_iter().collect()).await?;
    Ok(Json(image.json(&app, &authors)))
}

fn broken(error: &MultipartError) -> ApiError {
    ApiError::new(error.status(), "validation_error", error.body_text())
}

async fn read(mut field: Field<'_>) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|error| broken(&error))? {
        if bytes.len() + chunk.len() > MAX_IMAGE {
            return Err(ApiError::new(
                StatusCode::PAYLOAD_TOO_LARGE,
                "validation_error",
                "An image can have at most 5 MB.",
            ));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

struct File {
    name: String,
    bytes: Vec<u8>,
}

async fn receive(mut form: Multipart) -> Result<File> {
    let (mut name, mut file) = (None, None);
    while let Some(field) = form.next_field().await.map_err(|error| broken(&error))? {
        match field.name().unwrap_or_default() {
            "file" => {
                let filename: String = field
                    .file_name()
                    .unwrap_or_default()
                    .chars()
                    .filter(|c| !c.is_control())
                    .take(MAX_NAME)
                    .collect();
                file = Some((filename.trim().to_owned(), read(field).await?));
            }
            "name" => {
                let value = field.text().await.map_err(|error| broken(&error))?;
                name = Some(input::required_text("name", &value, MAX_NAME)?);
            }
            other => {
                return Err(ApiError::validation(format!(
                    "Unknown field `{other:.60}`. Use file and name."
                )));
            }
        }
    }
    let (filename, bytes) = file.ok_or_else(|| ApiError::missing_field("file"))?;
    let name = name
        .or_else(|| Some(filename).filter(|name| !name.is_empty()))
        .unwrap_or_else(|| "image".into());
    Ok(File { name, bytes })
}

async fn create(
    State(app): State<App>,
    principal: Principal,
    form: Result<Multipart, MultipartRejection>,
) -> Result<(StatusCode, Json<Value>)> {
    let form =
        form.map_err(|error| ApiError::new(error.status(), "validation_error", error.body_text()))?;
    let File { name, bytes } = receive(form).await?;
    let format = format::read(&bytes).ok_or_else(|| {
        ApiError::validation("The `file` must be a PNG, JPEG, GIF or WebP image.")
            .hint("Email apps do not show SVG images. Export them as PNG.")
    })?;
    let tenant = principal.tenant;
    let limits = Limits::load(&app.config);
    let size = bytes.len();
    let mut tx = app.db.begin().await?;
    limits.check(&mut tx, tenant.org_id, size).await?;
    tx.commit().await?;
    let id = Uuid::new_v4();
    let key = format!("{}/{}/images/{id}", tenant.org_id, tenant.environment_id);
    let upload = app
        .store
        .upload(&app.db, tenant, &key, bytes, format.content_type)
        .await?;
    let mut tx = app.db.begin().await?;
    advisory_lock(&mut tx, &format!("images/{}", tenant.org_id)).await?;
    limits.check(&mut tx, tenant.org_id, size).await?;
    enter_tenant(&mut tx, tenant).await?;
    app.store.adopt(&mut tx, &upload).await?;
    let image: Image = sqlx::query_as(
        "insert into images(id, org_id, environment_id, name, token, object_key, content_type, size, width, height, created_by)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         returning id, name, token, content_type, size, width, height, created_by, created_at",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .bind(name)
    .bind(URL_SAFE_NO_PAD.encode(random_bytes::<32>()))
    .bind(&key)
    .bind(format.content_type)
    .bind(size as i32)
    .bind(format.width as i32)
    .bind(format.height as i32)
    .bind(principal.actor_id())
    .fetch_one(&mut *tx)
    .await?;
    let metadata = json!({"name": image.name, "size": size});
    audit::record(&mut tx, &principal, "image.created", id, metadata).await?;
    let authors = Authors::load(&app, tx, vec![principal.actor_id()]).await?;
    let mut value = image.json(&app, &authors);
    value["object"] = "image".into();
    Ok((StatusCode::CREATED, Json(value)))
}

async fn remove(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Value>> {
    let tenant = principal.tenant;
    let mut tx = app.db.begin().await?;
    let (name, key): (String, String) = sqlx::query_as(
        "select name, object_key from images where id = $1 and org_id = $2 and environment_id = $3 for update",
    )
    .bind(id)
    .bind(tenant.org_id)
    .bind(tenant.environment_id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| ApiError::not_found("Image"))?;
    let keys = [key];
    tombstone_files(&app, &mut tx, &keys).await?;
    enter_tenant(&mut tx, tenant).await?;
    sqlx::query("delete from images where id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    audit::record(
        &mut tx,
        &principal,
        "image.deleted",
        id,
        json!({"name": name}),
    )
    .await?;
    tx.commit().await?;
    if let Err(error) = remove_files(&app, &keys).await {
        tracing::warn!(error = %format!("{error:#}"), "an image file is still to be removed");
    }
    Ok(Json(json!({
        "object": "image",
        "id": id,
        "deleted": true,
        "message": "Emails that were already sent no longer show this image, except where an email app kept a copy.",
    })))
}

async fn show(State(app): State<App>, Path(token): Path<String>) -> Result<Response<Body>> {
    let missing = || ApiError::not_found("Image");
    if token.len() > MAX_TOKEN {
        return Err(missing());
    }
    let (key, content_type): (String, String) =
        sqlx::query_as("select object_key, content_type from images where token = $1")
            .bind(token)
            .fetch_optional(&app.db)
            .await?
            .ok_or_else(missing)?;
    let content = app.store.get(&key, MAX_IMAGE).await?;
    let mut response = Response::new(Body::from(content));
    let headers = response.headers_mut();
    let content_type = HeaderValue::from_str(&content_type).map_err(ApiError::internal)?;
    headers.insert(header::CONTENT_TYPE, content_type);
    for (name, value) in [
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; sandbox",
        ),
        (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    Ok(response)
}

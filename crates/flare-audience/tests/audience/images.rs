use crate::support::Audience;
use axum::{
    body::Body,
    http::{Request, header},
};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use tower::ServiceExt;

fn png(width: u32, height: u32, padding: usize) -> Vec<u8> {
    let mut bytes = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
    bytes.extend(width.to_be_bytes());
    bytes.extend(height.to_be_bytes());
    bytes.extend(vec![0; padding]);
    bytes
}

impl Audience {
    async fn image(&self, key: &str, file: &[u8], name: Option<&str>) -> (u16, Value) {
        let mut body = b"--edge\r\nContent-Disposition: form-data; name=\"file\"; filename=\"logo.svg\"\r\nContent-Type: image/svg+xml\r\n\r\n".to_vec();
        body.extend_from_slice(file);
        if let Some(name) = name {
            body.extend_from_slice(
                format!(
                    "\r\n--edge\r\nContent-Disposition: form-data; name=\"name\"\r\n\r\n{name}"
                )
                .as_bytes(),
            );
        }
        body.extend_from_slice(b"\r\n--edge--\r\n");
        let request = Request::post("/images")
            .header(header::CONTENT_TYPE, "multipart/form-data; boundary=edge")
            .header(header::AUTHORIZATION, format!("Bearer {key}"))
            .body(Body::from(body))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status().as_u16();
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap())
    }
}

fn address(image: &Value) -> String {
    let url = image["url"].as_str().unwrap();
    url[url.find("/i/").unwrap()..].to_owned()
}

async fn page_row(app: &Audience, id: &Value) -> Value {
    let page = app.get("/images").await;
    let rows = page["data"].as_array().unwrap();
    rows.iter().find(|row| &row["id"] == id).unwrap().clone()
}

#[tokio::test]
async fn an_image_is_kept_served_and_deleted() {
    let app = Audience::new().await;
    let file = png(600, 200, 50);
    let (status, image) = app.image(&app.key, &file, None).await;
    assert_eq!(status, 201, "{image}");
    assert_eq!(image["name"], "logo.svg");
    assert_eq!(image["content_type"], "image/png");
    assert_eq!(
        (&image["width"], &image["height"], &image["size"]),
        (&json!(600), &json!(200), &json!(file.len()))
    );
    let (_, second) = app.image(&app.key, &file, Some(" Header ")).await;
    assert_eq!(second["name"], "Header");
    assert_ne!(second["url"], image["url"]);
    let page = app.get("/images?limit=1").await;
    assert_eq!(
        (&page["has_more"], &page["data"][0]["id"]),
        (&json!(true), &second["id"])
    );
    assert_eq!(page["data"][0]["created_by"]["name"], "test");

    let one = format!("/images/{}", image["id"].as_str().unwrap());
    let found = app.get(&one).await;
    assert_eq!(found, page_row(&app, &image["id"]).await);
    let stranger = app.stranger().await;
    assert_eq!(app.status_with(&stranger, "GET", &one, None).await, 404);

    let path = address(&image);
    assert!(path.len() > 45, "{path}");
    let html = format!("<img src=\"{}\">", image["url"].as_str().unwrap());
    app.post(
        "/templates",
        json!({"name": "Shows it", "subject": "Hi", "html": html}),
    )
    .await;
    app.post(
        "/templates",
        json!({"name": "Plain", "subject": "Hi", "html": "<p>Hi</p>"}),
    )
    .await;
    let using = async |id: &Value| {
        let path = format!("/templates?image_id={}", id.as_str().unwrap());
        app.get(&path).await["data"].as_array().unwrap().len()
    };
    assert_eq!(using(&image["id"]).await, 1);
    assert_eq!(using(&second["id"]).await, 0);
    assert_eq!(using(&json!(uuid::Uuid::new_v4())).await, 0);
    let nobody = [("authorization", "")];
    let shown = app
        .call_with(&app.public, "GET", &path, None, &nobody)
        .await;
    assert_eq!(shown.status, 200);
    assert_eq!(shown.bytes, file);
    for (name, value) in [
        ("content-type", "image/png"),
        ("x-content-type-options", "nosniff"),
        ("cache-control", "public, max-age=31536000, immutable"),
        ("content-security-policy", "default-src 'none'; sandbox"),
    ] {
        assert_eq!(shown.headers[name], value);
    }
    let id = image["id"].as_str().unwrap();
    let deleted = app
        .request("DELETE", &format!("/images/{id}"), None, 200)
        .await;
    assert!(
        deleted["message"]
            .as_str()
            .unwrap()
            .contains("already sent")
    );
    for gone in [path, format!("/i/{id}"), format!("/i/{}", "x".repeat(500))] {
        app.call_with(&app.public, "GET", &gone, None, &nobody)
            .await
            .expect(404);
    }
    app.request("DELETE", &format!("/images/{id}"), None, 404)
        .await;
    let actions: Vec<String> = sqlx::query_scalar(
        "select action from audit_logs where action like 'image.%' order by created_at",
    )
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(actions, ["image.created", "image.created", "image.deleted"]);
}

#[tokio::test]
async fn only_images_within_the_limits_are_kept() {
    let app = Audience::with_env(&[
        ("IMAGE_MAX_COUNT", "2"),
        ("IMAGE_MAX_TOTAL_BYTES", "1048576"),
    ])
    .await;
    for file in [
        b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".as_slice(),
        b"<html></html>",
        b"",
    ] {
        assert_eq!(app.image(&app.key, file, None).await.0, 422);
    }
    let huge = png(1, 1, 5 * 1024 * 1024);
    assert_eq!(app.image(&app.key, &huge, None).await.0, 413);
    let (status, error) = app.image(&app.key, &png(1, 1, 1_048_576), None).await;
    assert_eq!(
        (status, &error["code"]),
        (422, &json!("image_limit_reached"))
    );
    assert!(
        error["message"].as_str().unwrap().contains("1 MB"),
        "{error}"
    );
    let production = app.stranger().await;
    assert_eq!(app.image(&production, &png(1, 1, 10), None).await.0, 201);
    let small = png(1, 1, 10);
    let (one, two) = tokio::join!(
        app.image(&app.key, &small, None),
        app.image(&app.key, &small, None)
    );
    let mut statuses = [one.0, two.0];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 422]);
}

#[tokio::test]
async fn others_cannot_see_add_or_delete_images() {
    let app = Audience::new().await;
    let file = png(1, 1, 10);
    let (_, image) = app.image(&app.key, &file, None).await;
    let path = format!("/images/{}", image["id"].as_str().unwrap());
    let viewer = app.viewer().await;
    let sending = app.create_key(app.tenant(), "sending_access", None).await.1;
    assert_eq!(app.image(&viewer, &file, None).await.0, 403);
    assert_eq!(app.image(&sending, &file, None).await.0, 401);
    assert_eq!(app.status_with(&viewer, "GET", "/images", None).await, 200);
    assert_eq!(app.status_with(&sending, "GET", "/images", None).await, 401);
    assert_eq!(app.status_with(&viewer, "DELETE", &path, None).await, 403);
    assert_eq!(app.status_with(&sending, "DELETE", &path, None).await, 401);
    for key in [app.stranger().await, app.outsider().await] {
        assert_eq!(app.status_with(&key, "DELETE", &path, None).await, 404);
        let bearer = format!("Bearer {key}");
        let headers = [("authorization", bearer.as_str())];
        let seen = app.call_with(&app.router, "GET", "/images", None, &headers);
        assert_eq!(seen.await.expect(200)["data"], json!([]));
    }
}

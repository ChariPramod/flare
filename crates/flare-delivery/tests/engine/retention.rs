use crate::{
    live::dispatch,
    support::{email, message, run_job, send, with_files},
};
use flare_core::testing::TestApp;
use flare_delivery::{Submission, submit};
use serde_json::json;
use uuid::Uuid;

async fn configure(test: &TestApp, store_content: bool, days: Option<i32>) {
    sqlx::query(
        "insert into environment_settings(org_id, environment_id, store_content, content_retention_days)
         values ($1, $2, $3, $4)",
    )
    .bind(test.org_id)
    .bind(test.development)
    .bind(store_content)
    .bind(days)
    .execute(&test.app.db)
    .await
    .unwrap();
}

async fn send_file(test: &TestApp) -> (Uuid, Vec<String>) {
    let mut request = email(&["a@example.org"]);
    request["attachments"] = json!([{"filename": "a.txt", "content": "aGk="}]);
    let principal = test.principal();
    let outcome = submit(&test.app, &principal, vec![request], Submission::default());
    let id = outcome.await.unwrap().data[0].id;
    let stored = message(&test.app, id).await;
    let keys = [
        &stored["mime_key"],
        &stored["request"]["attachments"][0]["key"],
    ];
    (
        id,
        keys.map(|key| key.as_str().unwrap().to_owned()).to_vec(),
    )
}

async fn stored(test: &TestApp, keys: &[String]) -> usize {
    let mut found = 0;
    for key in keys {
        found += usize::from(test.app.store.get(key, 1_000_000).await.is_ok());
    }
    found
}

#[tokio::test]
async fn unwanted_content_disappears_after_delivery() {
    let test = TestApp::new().await;
    configure(&test, false, None).await;
    let (id, keys) = send_file(&test).await;
    assert_eq!(stored(&test, &keys).await, 2);
    dispatch(&test).await;
    assert_eq!(stored(&test, &keys).await, 0);
    let message = message(&test.app, id).await;
    assert_eq!(message["status"], "delivered");
    assert!(message["content_purged_at"].is_string() && message["mime_key"].is_null());
    assert_eq!(message["request"]["attachments"], json!([]));
    assert_eq!(message["request"]["subject"], "Hello");
}

#[tokio::test]
async fn content_is_kept_for_the_retention_period() {
    let test = TestApp::new().await;
    configure(&test, true, Some(30)).await;
    let (old, old_keys) = send_file(&test).await;
    let (_, recent_keys) = send_file(&test).await;
    let unfinished = send(&test, &["b@example.org"]).await;
    sqlx::query("update messages set delivery_finished_at = now() where id <> $1")
        .bind(unfinished)
        .execute(&test.app.db)
        .await
        .unwrap();
    sqlx::query("update messages set created_at = now() - interval '31 days' where id = any($1)")
        .bind(vec![old, unfinished])
        .execute(&test.app.db)
        .await
        .unwrap();
    assert_eq!(run_job(&test.app, "mail-retention").await, 1);
    assert_eq!(run_job(&test.app, "mail-retention").await, 0);
    assert_eq!(stored(&test, &old_keys).await, 0);
    assert_eq!(stored(&test, &recent_keys).await, 2);
    assert!(message(&test.app, old).await["request"]["text"].is_null());
    assert!(message(&test.app, unfinished).await["mime_key"].is_string());
}

#[tokio::test]
async fn captured_mail_expires_without_a_retention_period() {
    let test = TestApp::new().await;
    let (captured, captured_keys) = send_file(&test).await;
    let (_, live_keys) = send_file(&test).await;
    sqlx::query(
        "update messages set delivery_finished_at = now(), sandbox = (id = $1),
            created_at = now() - interval '31 days'",
    )
    .bind(captured)
    .execute(&test.app.db)
    .await
    .unwrap();
    assert_eq!(run_job(&test.app, "mail-retention").await, 1);
    assert_eq!(stored(&test, &captured_keys).await, 0);
    assert_eq!(stored(&test, &live_keys).await, 2);
    configure(&test, true, Some(60)).await;
    sqlx::query("update messages set sandbox = true")
        .execute(&test.app.db)
        .await
        .unwrap();
    assert_eq!(run_job(&test.app, "mail-retention").await, 0);
}

#[tokio::test]
async fn abandoned_uploads_are_swept_and_used_ones_stay() {
    let mut test = TestApp::new().await;
    let _files = with_files(&mut test).await;
    configure(&test, true, Some(30)).await;
    let (id, used) = send_file(&test).await;
    let tenant = test.tenant();
    let key = format!("{}/{}/abandoned", tenant.org_id, tenant.environment_id);
    let body = Vec::from("x");
    test.app
        .store
        .upload(&test.app.db, tenant, &key, body, "text/plain")
        .await
        .unwrap();
    assert_eq!(run_job(&test.app, "upload-sweep").await, 0);
    sqlx::query("update object_uploads set next_check_at = now()")
        .execute(&test.app.db)
        .await
        .unwrap();
    assert_eq!(run_job(&test.app, "upload-sweep").await, 1);
    assert_eq!(stored(&test, &[key]).await, 0);
    assert_eq!(stored(&test, &used).await, 2);

    dispatch(&test).await;
    sqlx::query("update messages set created_at = now() - interval '31 days' where id = $1")
        .bind(id)
        .execute(&test.app.db)
        .await
        .unwrap();
    run_job(&test.app, "mail-retention").await;
    assert_eq!(stored(&test, &used).await, 0);
    let states: Vec<String> = sqlx::query_scalar("select distinct state from object_uploads")
        .fetch_all(&test.app.db)
        .await
        .unwrap();
    assert_eq!(states, ["tombstoned"]);
}

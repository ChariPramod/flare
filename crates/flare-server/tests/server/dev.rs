use flare_core::{auth::authenticate_token, config::DeliveryMode, testing::TestApp};
use flare_server::dev::{Secrets, environment, seed};
use std::{collections::HashMap, os::unix::fs::PermissionsExt, path::PathBuf};

fn directory() -> PathBuf {
    std::env::temp_dir().join(format!("flare-dev-{}", uuid::Uuid::new_v4()))
}

#[test]
fn secrets_are_private_reused_and_never_committed() {
    let directory = directory();
    let first = Secrets::load(&directory).unwrap();
    assert_eq!(Secrets::load(&directory).unwrap(), first);
    let mode = std::fs::metadata(directory.join("dev.env"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o777, 0o600);
    let ignored = std::fs::read_to_string(directory.join(".gitignore")).unwrap();
    assert_eq!(ignored, "*\n");
    let config = flare_core::config::Config::from_map(environment(
        HashMap::from([("MAIL_DEFAULT_DELIVERY_MODE".into(), "live".into())]),
        &directory,
        &first,
    ))
    .unwrap();
    assert_eq!(config.default_delivery_mode, DeliveryMode::Capture);
    assert!(!config.production);
    std::fs::remove_dir_all(directory).unwrap();
}

#[tokio::test]
async fn seeding_twice_keeps_one_working_key() {
    let test = TestApp::new().await;
    let directory = directory();
    let mut secrets = Secrets::load(&directory).unwrap();
    assert!(seed(&test.app, &mut secrets).await.unwrap());
    assert!(!seed(&test.app, &mut secrets).await.unwrap());
    let known = authenticate_token(&test.app, &secrets.api_key, &Default::default())
        .await
        .unwrap();
    assert!(known.principal.can_manage_keys);
    assert!(!known.principal.production);

    let revoked = secrets.api_key.clone();
    sqlx::query("update api_keys set revoked_at = now() where id = $1")
        .bind(known.principal.key_id())
        .execute(&test.app.db)
        .await
        .unwrap();
    assert!(seed(&test.app, &mut secrets).await.unwrap());
    assert_ne!(secrets.api_key, revoked);
    assert_eq!(Secrets::load(&directory).unwrap(), secrets);
    std::fs::remove_dir_all(directory).unwrap();
}

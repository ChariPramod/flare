use flare_core::{config::Config, testing::TestApp};
use flare_server::{
    seed::seed,
    setup::{Setup, prepare},
    startup,
};
use std::{collections::HashMap, fs, os::unix::fs::PermissionsExt, path::PathBuf};

const KEY: &str = "fl_seed-key-for-tests-0123456789-abcdefghij";

struct Directory(PathBuf);

impl Directory {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("flare-setup-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn setup(&self, dev: bool) -> Setup {
        Setup {
            file: self.0.join(".env"),
            dev,
        }
    }

    fn values(&self) -> HashMap<String, String> {
        let content = fs::read_to_string(self.0.join(".env")).unwrap();
        content
            .lines()
            .filter(|line| !line.starts_with('#'))
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_owned(), value.to_owned()))
            .collect()
    }

    fn mode(&self, file: &str) -> u32 {
        let metadata = fs::metadata(self.0.join(file)).unwrap();
        metadata.permissions().mode() & 0o777
    }
}

impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn setup_writes_a_private_file_the_server_accepts() {
    startup::install_crypto();
    let directory = Directory::new();
    let done = prepare(&directory.setup(false)).unwrap();
    assert!(done.created && done.certificate.is_some());
    assert_eq!(directory.mode(".env"), 0o600);
    assert_eq!(directory.mode("ops/certs/relay.key"), 0o600);
    let values = directory.values();
    let config = Config::from_map(values.clone()).unwrap();
    assert!(config.production);
    let password = &values["POSTGRES_PASSWORD"];
    assert_eq!(password.len(), 64);
    assert!(values["DATABASE_URL"].contains(password));
    assert!(values["SEED_API_KEY"].starts_with("fl_"));
    assert!(!values.values().any(|value| value.contains("CHANGE_ME")));
    assert!(!values.keys().any(|name| name.contains("NOVU")));

    let again = prepare(&directory.setup(true)).unwrap();
    assert!(!again.created && again.added.is_empty() && again.certificate.is_none());
    assert_eq!(directory.values(), values);
}

#[test]
fn setup_keeps_what_is_there_and_fills_in_the_rest() {
    let directory = Directory::new();
    let before = "JWT_SECRET=mine\nMAIL_TRANSPORTS=\nMY_OWN=1\nPOSTGRES_PASSWORD=p@ss\n\
        DATABASE_URL=postgres://flare:CHANGE_ME@db:5432/other\nS3_SECRET_KEY=CHANGE_ME\n\
        SMTP_TLS_CERT=/etc/mine.crt\n";
    fs::write(directory.0.join(".env"), before).unwrap();
    let done = prepare(&directory.setup(true)).unwrap();
    assert!(!done.created && done.certificate.is_none());
    let values = directory.values();
    assert_eq!(values["JWT_SECRET"], "mine");
    assert_eq!(values["MAIL_TRANSPORTS"], "");
    assert_eq!(values["MY_OWN"], "1");
    assert_eq!(values["POSTGRES_PASSWORD"], "p@ss");
    assert_eq!(
        values["DATABASE_URL"],
        "postgres://flare:p%40ss@db:5432/other"
    );
    assert_eq!(values["S3_SECRET_KEY"].len(), 64);
    assert_eq!(values["MAIL_DEFAULT_DELIVERY_MODE"], "capture");
    assert_eq!(directory.mode(".env"), 0o600);

    let link = directory.0.join("link");
    std::os::unix::fs::symlink(directory.0.join(".env"), &link).unwrap();
    let linked = Setup {
        file: link,
        dev: false,
    };
    assert!(prepare(&linked).is_err());
}

async fn count(test: &TestApp, table: &'static str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("select count(*) from {table}")))
        .fetch_one(&test.app.db)
        .await
        .unwrap()
}

const TABLES: [&str; 9] = [
    "organizations",
    "users",
    "memberships",
    "environments",
    "api_keys",
    "domains",
    "email_templates",
    "subscribers",
    "workflows",
];

async fn counts(test: &TestApp) -> Vec<i64> {
    let mut counts = Vec::new();
    for table in TABLES {
        counts.push(count(test, table).await);
    }
    counts
}

#[tokio::test]
async fn seeding_creates_everything_once() {
    let settings = [
        ("SEED_OWNER_EMAIL", "Boss@Example.net"),
        ("SEED_OWNER_PASSWORD", "a long enough password"),
        ("SEED_API_KEY", KEY),
        ("SEED_DOMAIN", "mail.example.net"),
    ];
    let test = TestApp::with_env(&settings).await;
    let before = counts(&test).await;
    let lines = seed(&test.app).await.unwrap();
    assert!(lines[0].starts_with("Created Pareto Labs"), "{lines:?}");
    assert!(!lines.concat().contains(KEY));
    let after = counts(&test).await;
    let added: Vec<i64> = after.iter().zip(&before).map(|(a, b)| a - b).collect();
    assert_eq!(added, [1, 1, 1, 2, 1, 1, 2, 1, 1], "{lines:?}");
    let owner: (String, String) = sqlx::query_as(
        "select u.email, o.slug from users u join memberships m on m.user_id = u.id
         join organizations o on o.id = m.org_id where o.name = 'Pareto Labs' and m.role = 'owner'",
    )
    .fetch_one(&test.app.db)
    .await
    .unwrap();
    assert_eq!(owner, ("boss@example.net".into(), "pareto-labs".into()));

    let lines = seed(&test.app).await.unwrap();
    assert!(lines[0].contains("already exists"), "{lines:?}");
    assert_eq!(lines[1], "The demo data was already there.");
    assert_eq!(counts(&test).await, after);

    sqlx::query("update api_keys set revoked_at = now()")
        .execute(&test.app.db)
        .await
        .unwrap();
    let lines = seed(&test.app).await.unwrap();
    assert!(lines[1].contains("does not open"), "{lines:?}");
}

#[tokio::test]
async fn seeding_needs_an_owner_and_a_key() {
    let test = TestApp::with_env(&[("SEED_API_KEY", KEY), ("SEED_ORG_NAME", "Société 7")]).await;
    let problem = seed(&test.app).await.unwrap_err().to_string();
    assert!(problem.contains("SEED_OWNER_EMAIL"), "{problem}");
    let test = TestApp::with_env(&[("SEED_API_KEY", "fl_short")]).await;
    let problem = seed(&test.app).await.unwrap_err().to_string();
    assert!(problem.contains("SEED_API_KEY"), "{problem}");
}

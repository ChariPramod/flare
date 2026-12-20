use flare_core::db;
use sqlx::{AssertSqlSafe, Connection, PgConnection, PgPool, Row};
use std::time::{Duration, Instant};

fn admin_url() -> String {
    std::env::var("TEST_DATABASE_URL")
        .unwrap_or_else(|_| "postgres://flare:flare_dev@127.0.0.1:55440/flare".into())
}

struct Scratch {
    name: String,
    pool: PgPool,
}

impl Scratch {
    async fn new() -> Self {
        let name = format!("migrating_{}", uuid::Uuid::new_v4().simple());
        execute(&admin_url(), &format!("create database {name}")).await;
        let mut url = url::Url::parse(&admin_url()).unwrap();
        url.set_path(&name);
        let pool = db::connect(url.as_str(), 4).await.unwrap();
        Self { name, pool }
    }

    async fn run(&self, sql: &str) {
        sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
            .execute(&self.pool)
            .await
            .unwrap();
    }

    async fn apply(&self, files: &[(&str, &'static str)]) -> anyhow::Result<Vec<String>> {
        let files: Vec<_> = files
            .iter()
            .map(|(name, sql)| ((*name).to_owned(), *sql))
            .collect();
        db::apply_migrations(&self.pool, &files).await
    }

    async fn remove(self) {
        self.pool.close().await;
        execute(
            &admin_url(),
            &format!("drop database {} with (force)", self.name),
        )
        .await;
    }
}

async fn execute(url: &str, sql: &str) {
    let mut connection = PgConnection::connect(url).await.unwrap();
    sqlx::raw_sql(AssertSqlSafe(sql.to_owned()))
        .execute(&mut connection)
        .await
        .unwrap();
}

#[tokio::test]
async fn waits_for_a_busy_table_without_blocking_it_for_long() {
    let scratch = Scratch::new().await;
    scratch.run("create table letters (id int)").await;
    let mut reader = scratch.pool.begin().await.unwrap();
    sqlx::query("select * from letters")
        .execute(&mut *reader)
        .await
        .unwrap();
    let files = [(
        "0001_column.sql",
        "ALTER TABLE letters ADD COLUMN size int;",
    )];
    let (applied, slowest) = tokio::join!(scratch.apply(&files), async {
        let mut slowest = Duration::ZERO;
        for _ in 0..20 {
            let started = Instant::now();
            scratch.run("insert into letters (id) values (1)").await;
            slowest = slowest.max(started.elapsed());
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        reader.commit().await.unwrap();
        slowest
    });
    assert_eq!(applied.unwrap(), ["0001_column.sql"]);
    assert!(slowest < Duration::from_millis(1500), "{slowest:?}");
    assert!(scratch.apply(&files).await.unwrap().is_empty());
    scratch.remove().await;
}

#[tokio::test]
async fn a_failed_file_keeps_the_earlier_ones_and_leaves_nothing_behind() {
    let scratch = Scratch::new().await;
    let files = [
        ("0001_first.sql", "CREATE TABLE first (id int);"),
        (
            "0002_second.sql",
            "CREATE TABLE second (id int); SELECT missing();",
        ),
    ];
    let error = scratch.apply(&files).await.unwrap_err();
    assert_eq!(error.to_string(), "migration 0002_second.sql failed");
    let row =
        sqlx::query("select to_regclass('first') is not null, to_regclass('second') is not null")
            .fetch_one(&scratch.pool)
            .await
            .unwrap();
    assert!(row.get::<bool, _>(0));
    assert!(!row.get::<bool, _>(1));
    let repaired = [
        files[0],
        ("0002_second.sql", "CREATE TABLE second (id int);"),
    ];
    assert_eq!(
        scratch.apply(&repaired).await.unwrap(),
        ["0002_second.sql"]
    );
    scratch.remove().await;
}

#[tokio::test]
async fn indexes_are_built_while_the_table_is_written_to() {
    let scratch = Scratch::new().await;
    scratch
        .run("create table letters (id int); insert into letters values (1), (1)")
        .await;
    let duplicates = [(
        "0001_indexes.concurrent.sql",
        "CREATE INDEX letters_id ON letters(id);\nCREATE UNIQUE INDEX letters_unique ON letters(id);\n",
    )];
    assert!(scratch.apply(&duplicates).await.is_err());
    scratch
        .run("delete from letters where ctid = '(0,1)'")
        .await;
    let mut writer = scratch.pool.begin().await.unwrap();
    sqlx::query("insert into letters values (2)")
        .execute(&mut *writer)
        .await
        .unwrap();
    let (applied, ()) = tokio::join!(scratch.apply(&duplicates), async {
        for id in 3..8 {
            tokio::time::sleep(Duration::from_millis(50)).await;
            tokio::time::timeout(
                Duration::from_secs(1),
                sqlx::query("insert into letters values ($1)")
                    .bind(id)
                    .execute(&scratch.pool),
            )
            .await
            .expect("the index build blocked a write")
            .unwrap();
        }
        writer.commit().await.unwrap();
    });
    assert_eq!(applied.unwrap(), ["0001_indexes.concurrent.sql"]);
    let valid: Vec<bool> = sqlx::query_scalar(
        "select indisvalid from pg_index where indrelid = 'letters'::regclass",
    )
    .fetch_all(&scratch.pool)
    .await
    .unwrap();
    assert_eq!(valid, [true, true]);
    scratch.remove().await;
}

#[tokio::test]
async fn two_migrators_at_once_apply_each_file_once() {
    let scratch = Scratch::new().await;
    let files = [
        ("0001_letters.sql", "CREATE TABLE letters (id int);"),
        (
            "0002_indexes.concurrent.sql",
            "CREATE INDEX letters_id ON letters(id);",
        ),
    ];
    let (left, right) = tokio::join!(scratch.apply(&files), scratch.apply(&files));
    assert_eq!(left.unwrap().len() + right.unwrap().len(), 2);
    scratch.remove().await;
}

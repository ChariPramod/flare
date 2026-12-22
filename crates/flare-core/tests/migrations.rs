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
    assert_eq!(scratch.apply(&repaired).await.unwrap(), ["0002_second.sql"]);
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
    let valid: Vec<bool> =
        sqlx::query_scalar("select indisvalid from pg_index where indrelid = 'letters'::regclass")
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

fn files(chosen: impl Fn(&str) -> bool) -> Vec<(String, &'static str)> {
    let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../migrations");
    let mut found: Vec<_> = std::fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.extension().is_some_and(|ending| ending == "sql"))
        .map(|path| {
            let sql: &'static str = std::fs::read_to_string(&path).unwrap().leak();
            (path.file_name().unwrap().to_str().unwrap().to_owned(), sql)
        })
        .filter(|(name, _)| chosen(name))
        .collect();
    found.sort();
    found
}

#[tokio::test]
async fn an_old_installation_keeps_its_mail_and_gains_no_permission() {
    let scratch = Scratch::new().await;
    let old = files(|name| name < "0015");
    db::apply_migrations(&scratch.pool, &old).await.unwrap();
    scratch
        .run(
            "insert into organizations(name, slug) values ('Upgrade', 'upgrade');
             insert into environments(org_id, name) select id, 'Production' from organizations;
             insert into domains(org_id, environment_id, name, status, dkim_selector, dkim_public, dkim_private_cipher,
                checked_at, verified_at, next_check_at)
                select org_id, id, 'example.com', 'verified', 'old-selector', 'old-public', 'old-cipher', now(), now(),
                    now() + interval '1 day' from environments;
             insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, domain_id)
                select org_id, environment_id, 'Existing key', 'hash', 'fl_x', 'sending_access', id from domains;
             insert into messages(id, org_id, environment_id, domain_id, request, mime_key, envelope_from, status, scheduled_at,
                delivery_started_at, delivery_finished_at, claim_id, lease_until)
                select gen_random_uuid(), org_id, environment_id, id, '{}', 'kept/' || kind, 'sender@example.com', state,
                    now() + interval '1 hour', started, finished, claim, lease
                from domains, (values ('queued', 'queued', null::timestamptz, null::timestamptz, null::uuid, null::timestamptz),
                    ('scheduled', 'scheduled', null, null, null, null), ('sent', 'delivered', now(), now(), null, null),
                    ('active', 'queued', now(), null, gen_random_uuid(), now() + interval '2 minutes'))
                    as m(kind, state, started, finished, claim, lease);
             insert into message_recipients(org_id, environment_id, message_id, address, kind)
                select org_id, environment_id, id, 'reader@example.net', 'to' from messages;
             insert into transport_attempts(org_id, environment_id, message_id, provider, ordinal, status, provider_ids, recipients)
                select org_id, environment_id, id, 'postal', 1, 'accepted', '{\"reader@example.net\": \"token\"}',
                    '[\"reader@example.net\"]' from messages where mime_key = 'kept/sent';
             insert into suppressions(org_id, address, reason)
                select id, 'reader@example.net', 'complaint' from organizations;",
        )
        .await;
    let new = files(|name| name >= "0015");
    let applied = db::apply_migrations(&scratch.pool, &new).await.unwrap();
    assert_eq!(applied.len(), new.len());
    let rows = async |query: &'static str| -> Vec<String> {
        sqlx::query_scalar(query)
            .fetch_all(&scratch.pool)
            .await
            .unwrap()
    };
    let policy = "select concat_ws(' ', state, daily_limit, per_minute_limit, route_bindings) from sending_policies";
    assert_eq!(rows(policy).await, ["pending_review 100 10 {}"]);
    let messages =
        "select concat_ws(' ', mime_key, status, hold_reason) from messages order by mime_key";
    assert_eq!(
        rows(messages).await,
        [
            "kept/active queued",
            "kept/queued held classification_required",
            "kept/scheduled held classification_required",
            "kept/sent delivered"
        ]
    );
    let attempts = "select instance_id || ' ' || (provider_ids->>'reader@example.net') from transport_attempts";
    assert_eq!(rows(attempts).await, ["postal token"]);
    let domains = "select concat_ws(' ', status, dkim_selector, dkim_private_cipher, dmarc_evidence, next_check_at <= now())
        from domains";
    assert_eq!(
        rows(domains).await,
        ["verified old-selector old-cipher {} t"]
    );
    let keys = "select concat_ws(' ', name, mail_traffic_class, critical_sending, domain_id is not null) from api_keys";
    assert_eq!(rows(keys).await, ["Existing key f t"]);
    let protected = "select protected::text from suppressions";
    assert_eq!(rows(protected).await, ["true"]);
    for table in ["domain_transport_readiness", "sending_quota"] {
        let count = AssertSqlSafe(format!("select count(*) from {table}"));
        let count: i64 = sqlx::query_scalar(count)
            .fetch_one(&scratch.pool)
            .await
            .unwrap();
        assert_eq!(count, 0, "{table}");
    }
    scratch.remove().await;
}

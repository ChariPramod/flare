use crate::support::Bench;
use axum::Router;
use flare_core::{config::StorageConfig, store::Store};
use serde_json::json;
use std::collections::HashMap;

const TOKEN: &str = "metrics-token-that-is-long-enough-000";
const DUE: &str = "flare_due_operations";
const OLDEST: &str = "flare_oldest_due_operation_seconds";
const PENDING: &str = "flare_pending_operations";
const FAILED: &str = "flare_dead_letters";
const SAFETY: &str = "flare_sending_safety_issues";
const SUCCESS: &str = "flare_operational_collection_success";
const TAKEN: &str = "flare_operational_collection_timestamp_seconds";

struct Page(HashMap<String, f64>);

impl Page {
    fn of(&self, name: &str, kind: &str) -> f64 {
        self.0[&format!("{name}{{kind=\"{kind}\",service=\"flare\"}}")]
    }

    fn single(&self, name: &str) -> f64 {
        self.0[&format!("{name}{{service=\"flare\"}}")]
    }

    fn all(&self, name: &str) -> Vec<f64> {
        let start = format!("{name}{{");
        let found = self.0.iter().filter(|(line, _)| line.starts_with(&start));
        found.map(|(_, value)| *value).collect()
    }
}

async fn bench() -> Bench {
    Bench::new(&[("METRICS_TOKEN", TOKEN)]).await
}

async fn read(bench: &Bench) -> Page {
    let api: Router = flare_observe::public_router().with_state(bench.test.app.clone());
    let authorization = format!("Bearer {TOKEN}");
    let headers = [("authorization", authorization.as_str())];
    let page = bench
        .test
        .call_with(&api, "GET", "/internal/metrics", None, &headers)
        .await;
    assert_eq!(page.status, 200);
    let text = String::from_utf8(page.bytes.to_vec()).unwrap();
    let samples = text.lines().filter(|line| !line.starts_with('#'));
    let samples = samples.filter_map(|line| line.rsplit_once(' '));
    Page(
        samples
            .map(|(name, value)| (name.to_owned(), value.parse().unwrap()))
            .collect(),
    )
}

#[tokio::test]
async fn every_kind_is_zero_without_work() {
    let page = read(&bench().await).await;
    for (name, kinds) in [
        (DUE, 9),
        (OLDEST, 9),
        (PENDING, 3),
        (FAILED, 7),
        (SAFETY, 5),
    ] {
        assert_eq!(page.all(name), vec![0.0; kinds], "{name}");
    }
}

#[tokio::test]
async fn age_counts_from_when_work_could_run() {
    let bench = bench().await;
    for change in [
        "scheduled_at = now() - interval '3 hours', next_attempt_at = now() - interval '7 minutes'",
        "status = 'scheduled', scheduled_at = now() + interval '1 hour'",
        "next_attempt_at = now() + interval '1 hour'",
        "status = 'held', next_attempt_at = now() - interval '1 day'",
    ] {
        let id = bench.send(json!({})).await;
        let update = format!("update messages set {change} where id = '{id}'");
        sqlx::raw_sql(sqlx::AssertSqlSafe(update))
            .execute(&bench.test.app.db)
            .await
            .unwrap();
    }
    let page = read(&bench).await;
    assert_eq!(page.of(DUE, "email"), 1.0);
    let age = page.of(OLDEST, "email");
    assert!((420.0..480.0).contains(&age), "{age}");
    assert_eq!(page.of(PENDING, "email"), 3.0);
    assert_eq!(page.of(SAFETY, "held_email"), 1.0);
}

#[tokio::test]
async fn an_uncertain_email_counts_once_whatever_its_attempts() {
    let bench = bench().await;
    bench.send(json!({})).await;
    bench
        .sql(
            "update messages set status = 'failed';
             insert into transport_attempts(org_id, environment_id, message_id, provider, ordinal, status, recipients)
                select org_id, environment_id, id, 'postal', n, 'ambiguous', '[]' from messages, generate_series(1, 2) n;
             update sending_policies set state = 'suspended'",
        )
        .await;
    let page = read(&bench).await;
    assert_eq!(page.of(FAILED, "email"), 1.0);
    assert_eq!(page.of(SAFETY, "ambiguous_email"), 1.0);
    assert_eq!(page.of(SAFETY, "suspended_organizations"), 1.0);
}

#[tokio::test]
async fn old_checks_count_only_for_production_domains_that_send() {
    let bench = bench().await;
    let test = &bench.test;
    let domain = test.create_domain(bench.other(), "live.example.com").await;
    sqlx::query(
        "insert into domain_transport_readiness(org_id, environment_id, domain_id, transport_instance,
            evidence, config_fingerprint, actor_id, checked_at, revoked_at)
         select d.org_id, d.environment_id, d.id, t.name, '{}', 'x', $2, now() - interval '25 hours',
            case t.name when 'revoked' then now() end
         from domains d cross join (values ('current'), ('revoked')) t(name)
         where d.id = $1 or t.name = 'current'",
    )
    .bind(domain)
    .bind(test.user_id)
    .execute(&test.app.db)
    .await
    .unwrap();
    bench
        .sql("update domains set checked_at = now() - interval '25 hours'")
        .await;
    let page = read(&bench).await;
    assert_eq!(page.of(SAFETY, "stale_dns"), 1.0);
    assert_eq!(page.of(SAFETY, "stale_transport"), 1.0);
    bench.sql("update domains set sending = false").await;
    let page = read(&bench).await;
    assert_eq!(page.of(SAFETY, "stale_dns"), 0.0);
    assert_eq!(page.of(SAFETY, "stale_transport"), 0.0);
}

#[tokio::test]
async fn counts_stop_at_a_limit_but_keep_the_oldest_age() {
    let bench = bench().await;
    bench
        .sql(
            "with run as (insert into workflow_runs(org_id, environment_id, workflow_id, transaction_id,
                parent_transaction_id, payload)
                select org_id, id, 'welcome', 'one', 'one', '{}' from environments where name = 'Production'
                returning id, org_id, environment_id)
             insert into workflow_executions(org_id, environment_id, run_id, workflow_id, subscriber_id, next_step_at)
                select org_id, environment_id, id, 'welcome', n::text, now() - n * interval '1 second'
                from run, generate_series(1, 10005) n",
        )
        .await;
    let page = read(&bench).await;
    assert_eq!(page.of(PENDING, "workflow"), 10001.0);
    assert_eq!(page.of(DUE, "workflow"), 10001.0);
    let age = page.of(OLDEST, "workflow");
    assert!(age >= 10005.0, "{age}");
}

#[tokio::test]
async fn a_locked_table_fails_the_reading_and_the_next_one_recovers() {
    let bench = bench().await;
    let before = read(&bench).await;
    assert_eq!(before.single(SUCCESS), 1.0);
    let mut holder = bench.test.app.db.begin().await.unwrap();
    sqlx::query("lock table publication_operations in access exclusive mode")
        .execute(&mut *holder)
        .await
        .unwrap();
    let blocked = read(&bench).await;
    assert_eq!(blocked.single(SUCCESS), 0.0);
    assert!(blocked.single(TAKEN) >= before.single(TAKEN));
    assert_eq!(blocked.all(DUE).len(), 9);
    holder.rollback().await.unwrap();
    let after = read(&bench).await;
    assert_eq!(after.single(SUCCESS), 1.0);
    assert!(after.single(TAKEN) > before.single(TAKEN));
    let settings: Vec<(String, String)> = sqlx::query_as(
        "select current_setting('transaction_read_only'), current_setting('lock_timeout')
         from generate_series(1, 1)",
    )
    .fetch_all(&bench.test.app.db)
    .await
    .unwrap();
    assert_eq!(settings[0].0, "off");
    assert_ne!(settings[0].1, "500ms");
}

#[tokio::test]
async fn unreachable_storage_is_reported_without_hiding_the_counts() {
    let mut bench = bench().await;
    let nowhere = StorageConfig::S3 {
        endpoint: Some("http://127.0.0.1:1".into()),
        region: "auto".into(),
        bucket: "flare".into(),
        access_key: "key".into(),
        secret_key: "secret".into(),
    };
    bench.send(json!({})).await;
    bench.test.app.store = Store::new(&nowhere).unwrap();
    let page = read(&bench).await;
    let ready = |name: &str| {
        page.0[&format!("flare_dependency_ready{{dependency=\"{name}\",service=\"flare\"}}")]
    };
    assert_eq!((ready("database"), ready("objects")), (1.0, 0.0));
    assert_eq!(page.of(DUE, "email"), 1.0);
}

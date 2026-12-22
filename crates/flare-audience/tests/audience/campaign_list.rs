use crate::support::{Audience, id};
use serde_json::{Value, json};
use sqlx::Connection;
use uuid::Uuid;

const CAMPAIGNS: &str = "
    set session_replication_role = replica;
    insert into email_templates(org_id, environment_id, name, identifier)
        select org, env, name, 'mail-' || lower(name) from seed, unnest(array['alpha', 'Bravo', 'charlie', 'Delta', 'echo', 'foxtrot', 'golf', 'hotel']) name;
    insert into template_versions(org_id, environment_id, template_id, version, subject, html)
        select org, env, t.id, 1, 'About ' || t.name, '<p>Hi</p>' from seed, email_templates t where t.environment_id = env;
    insert into broadcasts(org_id, environment_id, name, sender, template_id, template_version, list_id, segment_id, status, error,
            created_at, scheduled_at, started_at, updated_at)
        select org, env, c.name, 'news@example.com', t.id, 1, case c.audience when 'news' then news end, case c.audience when 'rule' then rule end,
            c.status, c.error, c.created::timestamptz, c.scheduled::timestamptz, c.started::timestamptz, '2026-03-01'
        from seed, (values
            ('alpha', 'sent', null, 'news', '2026-01-01', '2026-01-05', '2026-01-05'),
            ('Bravo', 'sent', null, 'rule', '2026-01-02', null, '2026-01-04'),
            ('charlie', 'sent', null, 'news', '2026-01-02', null, '2026-01-06'),
            ('Delta', 'sending', null, null, '2026-01-03', null, '2026-01-04'),
            ('echo', 'draft', null, null, '2026-01-04', null, null),
            ('foxtrot', 'scheduled', null, 'news', '2026-01-05', '2099-01-02', null),
            ('golf', 'canceled', null, 'rule', '2026-01-06', '2026-02-01', '2026-02-01'),
            ('hotel', 'scheduled', 'daily_quota_exceeded: Full.', null, '2026-01-07', '2026-02-02', null)
        ) c(name, status, error, audience, created, scheduled, started)
        join email_templates t on t.name = c.name where t.environment_id = env;
    create temp table people as
        select b.id as broadcast, b.name, n, gen_random_uuid() as message, gen_random_uuid() as contact
        from broadcasts b join (values ('alpha', 4), ('Bravo', 4), ('charlie', 2), ('Delta', 4), ('golf', 3)) size(name, people) using (name),
            seed, generate_series(1, people) n where b.environment_id = env;
    insert into broadcast_recipients(org_id, environment_id, broadcast_id, contact_id, status, message_id)
        select org, env, broadcast, contact, case name when 'charlie' then 'failed' when 'golf' then 'canceled' else 'queued' end,
            case when name not in ('charlie', 'golf') then message end from seed, people;
    insert into message_recipients(org_id, environment_id, message_id, address, kind, sent_at, delivered_at, bounced_at, opened_at, clicked_at)
        select org, env, message, n || '@example.org', 'to', now(), now(), case when name = 'Bravo' and n > 2 then now() end,
            case when n = 1 or n = 2 and name <> 'Bravo' then now() end, case when n = 1 then now() end
        from seed, people where name not in ('charlie', 'golf');
    drop table people;
    drop table seed;
    set session_replication_role = default";

struct Audiences {
    news: Uuid,
    rule: Uuid,
}

async fn seed(app: &Audience, environment: Uuid) -> Audiences {
    let news = app.segment("News").await;
    let filter =
        json!({"mode": "all", "rules": [{"field": "first_name", "op": "eq", "value": "Ada"}]});
    let rule = id(&app
        .post("/segments", json!({"name": "Rule", "filter": filter}))
        .await);
    let mut connection = app.app.db.acquire().await.unwrap().detach();
    sqlx::query("create temp table seed as select $1::uuid as org, $2::uuid as env, $3::uuid as news, $4::uuid as rule")
        .bind(app.org_id)
        .bind(environment)
        .bind(news)
        .bind(rule)
        .execute(&mut connection)
        .await
        .unwrap();
    sqlx::raw_sql(CAMPAIGNS)
        .execute(&mut connection)
        .await
        .unwrap();
    connection.close().await.unwrap();
    Audiences { news, rule }
}

fn names(listing: &Value) -> Vec<&str> {
    let rows = listing["data"].as_array().unwrap();
    rows.iter()
        .map(|row| row["name"].as_str().unwrap())
        .collect()
}

async fn named(app: &Audience, query: &str) -> String {
    let listing = app.get(&format!("/broadcasts?{query}")).await;
    names(&listing).join(" ")
}

async fn walk(app: &Audience, query: &str, limit: usize, forward: bool, start: &str) -> Vec<Value> {
    let mut found: Vec<Value> = Vec::new();
    let mut cursor = start.to_owned();
    loop {
        let page = app
            .get(&format!("/broadcasts?{query}&limit={limit}{cursor}"))
            .await;
        let rows = page["data"].as_array().unwrap().clone();
        let edge = if forward { rows.last() } else { rows.first() };
        if let Some(edge) = edge {
            let name = if forward { "after" } else { "before" };
            cursor = format!("&{name}={}", id(edge));
        }
        match forward {
            true => found.extend(rows),
            false => drop(found.splice(0..0, rows)),
        }
        if page["has_more"] == false {
            return found;
        }
    }
}

#[tokio::test]
async fn every_sort_pages_without_repeating_or_skipping() {
    let app = Audience::new().await;
    seed(&app, app.development).await;
    for (sort, ascending, descending) in [
        (
            "name",
            "alpha Bravo charlie Delta echo foxtrot golf hotel",
            "hotel golf foxtrot echo Delta charlie Bravo alpha",
        ),
        (
            "date",
            "* * alpha charlie golf hotel echo foxtrot",
            "foxtrot echo hotel golf charlie alpha * *",
        ),
        (
            "created_at",
            "alpha * * Delta echo foxtrot golf hotel",
            "hotel golf foxtrot echo Delta * * alpha",
        ),
        (
            "recipients",
            "charlie golf * * * * * *",
            "* * * golf charlie * * *",
        ),
        (
            "delivery_rate",
            "Bravo * * * * * * *",
            "* * Bravo * * * * *",
        ),
        ("open_rate", "* * * * * * * *", "* * * * * * * *"),
        ("click_rate", "* * Bravo * * * * *", "Bravo * * * * * * *"),
    ] {
        for (order, expected) in [("asc", ascending), ("desc", descending)] {
            let query = format!("sort={sort}&order={order}&include=results");
            let whole = walk(&app, &query, 100, true, "").await;
            assert_eq!(whole.len(), 8, "{query}");
            for (row, name) in whole.iter().zip(expected.split(' ')) {
                assert!(name == "*" || row["name"] == name, "{query}: {whole:?}");
            }
            if !["name", "date", "created_at"].contains(&sort) {
                let values: Vec<Option<f64>> = whole
                    .iter()
                    .map(|row| row["results"][sort].as_f64().filter(|value| *value > 0.0))
                    .collect();
                let counted: Vec<f64> = values.iter().copied().flatten().collect();
                assert!(
                    values[counted.len()..].iter().all(Option::is_none),
                    "{values:?}"
                );
                assert_eq!(counted.len(), if sort == "recipients" { 5 } else { 3 });
                assert!(counted.is_sorted_by(|one, next| match order {
                    "asc" => one <= next,
                    _ => one >= next,
                }));
            }
            for limit in [1, 3] {
                assert_eq!(walk(&app, &query, limit, true, "").await, whole, "{query}");
                let last = format!("&before={}", id(&whole[7]));
                let back = walk(&app, &query, limit, false, &last).await;
                assert_eq!(back, whole[..7], "{query} backwards");
            }
        }
    }
    assert_eq!(
        named(&app, "").await,
        named(&app, "sort=created_at&order=desc").await
    );
    assert_eq!(
        named(&app, "sort=name").await,
        named(&app, "sort=name&order=asc").await
    );
    assert_eq!(
        named(&app, "sort=date").await,
        named(&app, "sort=date&order=desc").await
    );
    assert_eq!(
        named(&app, "status=scheduled&sort=date&order=asc&limit=1").await,
        "foxtrot"
    );
    assert_eq!(
        named(&app, "status=sent&sort=click_rate").await,
        "Bravo alpha charlie"
    );
    let gone = app
        .get(&format!(
            "/broadcasts?sort=open_rate&after={}",
            Uuid::new_v4()
        ))
        .await;
    assert_eq!(gone["data"], json!([]));
}

#[tokio::test]
async fn statuses_and_audiences_can_be_combined() {
    let app = Audience::new().await;
    let Audiences { news, rule } = seed(&app, app.development).await;
    for (query, expected) in [
        ("status=sent,draft".to_owned(), "alpha Bravo charlie echo"),
        ("status=draft,%20canceled".into(), "echo golf"),
        ("status=failed".into(), "charlie"),
        ("status=failed,waiting".into(), "charlie hotel"),
        ("status=queued,scheduled".into(), "Delta foxtrot"),
        (format!("segment_id={news}"), "alpha charlie foxtrot"),
        (format!("segment_id={rule}"), "Bravo golf"),
        (format!("segment_id={rule}&status=sent,draft"), "Bravo"),
        ("segment_id=all".into(), "Delta echo hotel"),
        ("segment_id=all&q=HOT".into(), "hotel"),
        (format!("segment_id={}", Uuid::new_v4()), ""),
    ] {
        let found = named(&app, &format!("sort=name&{query}")).await;
        assert_eq!(found, expected, "{query}");
    }
    app.request("DELETE", &format!("/segments/{rule}"), None, 200)
        .await;
    assert_eq!(
        named(&app, &format!("sort=name&segment_id={rule}")).await,
        "Bravo golf"
    );
    for (query, named) in [
        ("status=sent,gone", "failed"),
        ("status=", "status"),
        ("status=sent,", "status"),
        ("segment_id=News", "`all`"),
        ("sort=opens", "open_rate"),
        ("order=up", "asc"),
        ("include=results,opens", "statuses"),
    ] {
        let path = format!("/broadcasts?{query}");
        let answer = app.request("GET", &path, None, 422).await;
        let message = answer["message"].as_str().unwrap();
        assert!(message.contains(named), "{query}: {message}");
    }
}

#[tokio::test]
async fn numbers_follow_the_filters_and_strangers_count_nothing() {
    let app = Audience::new().await;
    let Audiences { news, .. } = seed(&app, app.development).await;
    let all = app
        .get("/broadcasts?include=total,statuses,results&limit=2")
        .await;
    assert_eq!(all["data"].as_array().unwrap().len(), 2);
    assert_eq!(all["total"], 8);
    let statuses = json!({"draft": 1, "scheduled": 1, "queued": 1, "waiting": 1, "sent": 3, "canceled": 1, "failed": 1});
    assert_eq!(all["statuses"], statuses);
    for (name, count) in statuses.as_object().unwrap() {
        let tab = app
            .get(&format!(
                "/broadcasts?status={name}&include=total,statuses&limit=1"
            ))
            .await;
        assert_eq!(
            (&tab["total"], &tab["statuses"]),
            (count, &statuses),
            "{name}"
        );
    }
    let narrow = app
        .get(&format!(
            "/broadcasts?segment_id={news}&status=sent,draft&q=al&include=statuses"
        ))
        .await;
    assert_eq!(narrow["statuses"]["sent"], 1);
    assert_eq!(narrow["statuses"]["scheduled"], 0);
    assert!(narrow.get("total").is_none());
    let plain = app.get("/broadcasts").await;
    let mut fields: Vec<&String> = plain.as_object().unwrap().keys().collect();
    fields.sort_unstable();
    assert_eq!(fields, ["data", "has_more", "object"]);

    let bearer = format!("Bearer {}", app.outsider().await);
    let headers = [("authorization", bearer.as_str())];
    let last = id(&all["data"][1]);
    for query in [
        "sort=open_rate&include=total,statuses".to_owned(),
        format!("segment_id={news}&include=total,statuses"),
        format!("sort=recipients&after={last}&include=total,statuses"),
    ] {
        let path = format!("/broadcasts?{query}");
        let foreign = app
            .call_with(&app.router, "GET", &path, None, &headers)
            .await
            .expect(200);
        assert_eq!(
            (&foreign["data"], &foreign["total"]),
            (&json!([]), &json!(0))
        );
        assert_eq!(foreign["statuses"]["sent"], 0);
    }
}

#[tokio::test]
async fn a_count_that_takes_too_long_never_breaks_the_plain_list() {
    let app = Audience::new().await;
    seed(&app, app.development).await;
    sqlx::raw_sql(
        "alter table broadcast_recipients rename to recipients_kept;
         create function too_slow() returns setof recipients_kept language plpgsql as $$
            begin raise exception using errcode = '57014'; end $$;
         create view broadcast_recipients as select * from too_slow();
         grant select on broadcast_recipients to flare_tenant",
    )
    .execute(&app.app.db)
    .await
    .unwrap();
    for sort in ["recipients", "delivery_rate", "open_rate", "click_rate"] {
        let path = format!("/broadcasts?sort={sort}");
        let answer = app.request("GET", &path, None, 503).await;
        assert_eq!(answer["name"], "sort_unavailable");
        assert!(answer["hint"].as_str().unwrap().contains("`date`"));
    }
    let found = app
        .get("/broadcasts?sort=name&include=results,total,statuses")
        .await;
    assert_eq!(found["data"].as_array().unwrap().len(), 8);
    assert_eq!(found["data"][0]["results"], Value::Null);
    assert_eq!(
        (&found["total"], &found["statuses"]),
        (&Value::Null, &Value::Null)
    );
}

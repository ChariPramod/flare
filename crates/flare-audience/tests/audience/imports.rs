use crate::support::{Audience, emails, id, job};
use serde_json::json;
use std::fmt::Write;
use uuid::Uuid;

#[tokio::test]
async fn a_mapped_import_reports_every_row() {
    let app = Audience::new().await;
    let vip = app.segment("VIP").await;
    app.contact("old@example.org", json!({"first_name": "Old"}))
        .await;
    app.contact("gone@example.org", json!({"unsubscribed": true}))
        .await;
    let csv = "\u{feff}Email;Name;Plan;Seats;Out\r\nnew@example.org;\"Ada; \"\"A\"\"\r\nLovelace\";pro;3;\r\nold@example.org;;free;;\r\nGONE@example.org;Gone;;;no\r\nbroken;X;;;\r\nbad@example.org;X;;many;\r\nnew@example.org;Ada;;4;\r\n";
    let map = json!({"email": "Email", "first_name": "name", "unsubscribed": "Out", "properties": {"plan": {"column": "Plan"}, "seats": {"column": "Seats", "type": "number"}}}).to_string();
    let segments = json!([{"id": vip}]).to_string();
    let (status, body) = app
        .upload(&[
            ("file", csv),
            ("column_map", &map),
            ("on_conflict", "upsert"),
            ("segments", &segments),
        ])
        .await;
    assert_eq!(status, 201, "{body}");
    let path = format!("/contacts/imports/{}", body["id"].as_str().unwrap());
    assert_eq!(app.get(&path).await["status"], "queued");
    app.settle("contact-imports").await;
    let import = app.get(&path).await;
    assert_eq!(import["status"], "completed");
    assert_eq!(
        import["counts"],
        json!({"total": 6, "created": 1, "updated": 3, "skipped": 0, "failed": 2})
    );
    let new = app.get("/contacts/new@example.org").await;
    assert_eq!(new["first_name"], "Ada");
    assert_eq!(
        new["properties"],
        json!({"plan": {"value": "pro", "type": "string"}, "seats": {"value": 4, "type": "number"}})
    );
    assert_eq!(
        app.get("/contacts/old@example.org").await["first_name"],
        "Old"
    );
    assert_eq!(
        app.get("/contacts/gone@example.org").await["unsubscribed"],
        true
    );
    assert_eq!(
        app.get(&format!("/segments/{vip}/contacts")).await["data"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let report = app
        .call(&app.router, "GET", &format!("{path}/errors"), None)
        .await;
    let report = String::from_utf8(report.bytes.to_vec()).unwrap();
    assert_eq!(
        report,
        "line,email,error\n6,broken,“broken” is not a valid email address\n7,bad@example.org,Invalid `seats`: `many` is not a number.\n"
    );
    assert_eq!(app.events("contact.created").await.len(), 3);
    let actors: Vec<String> = sqlx::query_scalar("select distinct actor from event_outbox")
        .fetch_all(&app.app.db)
        .await
        .unwrap();
    assert_eq!(actors, [format!("api_key:{}", app.key_id)]);
}

#[tokio::test]
async fn skipping_leaves_existing_contacts_alone_and_bad_files_leave_nothing() {
    let app = Audience::new().await;
    app.contact("old@example.org", json!({"first_name": "Old"}))
        .await;
    let (status, body) = app
        .upload(&[(
            "file",
            "email,first name\nold@example.org,New\nnew@example.org,New",
        )])
        .await;
    assert_eq!(status, 201, "{body}");
    app.settle("contact-imports").await;
    let listing = app.get("/contacts/imports?status=completed").await;
    assert_eq!(
        listing["data"][0]["counts"],
        json!({"total": 2, "created": 1, "updated": 0, "skipped": 1, "failed": 0})
    );
    assert_eq!(
        app.get("/contacts/old@example.org").await["first_name"],
        "Old"
    );
    let rows = |broken: usize| {
        (2..1002).fold(String::from("email,name\n"), |csv, line| {
            let quote = if line == broken { "\"" } else { "" };
            format!("{csv}p{line}@example.org,{quote}Ada\n")
        })
    };
    let unclosed = rows(22);
    let reopened = rows(2).replace("p9@example.org,Ada", "p9@example.org,\"Ada\"");
    for (parts, expected) in [
        (vec![("file", "")], "empty"),
        (vec![("file", "email\n")], "no rows"),
        (vec![("file", "name\nAda")], "No column looks like"),
        (
            vec![
                ("file", "email\na@example.org"),
                ("column_map", "{\"email\":\"Mail\"}"),
            ],
            "no column named `Mail`",
        ),
        (
            vec![("file", "email\na@example.org"), ("on_conflict", "replace")],
            "`upsert` or `skip`",
        ),
        (vec![("on_conflict", "skip")], "Missing `file`"),
        (
            vec![("file", &unclosed)],
            "opened at line 22 is never closed",
        ),
        (
            vec![("file", &reopened)],
            "opened at line 2 is never closed",
        ),
        (
            vec![("file", "email,\"name\na@example.org,Ada")],
            "opened at line 1 is never closed",
        ),
    ] {
        let (status, body) = app.upload(&parts).await;
        assert_eq!(status, 422);
        assert!(
            body["message"].as_str().unwrap().contains(expected),
            "{body}"
        );
    }
    let left: i64 = sqlx::query_scalar("select count(*) from contact_imports")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert_eq!(left, 1);
}

#[tokio::test]
async fn a_large_import_is_split_and_shared_by_two_workers() {
    let app = Audience::new().await;
    let rows = 60_000;
    let mut csv = String::from("email,first_name,last_name\n");
    for n in 0..rows {
        writeln!(
            csv,
            "person{n}@example.org,\"First,{n}\",{}",
            "x".repeat(40)
        )
        .unwrap();
    }
    assert!(csv.len() > 3 * 1024 * 1024);
    let (status, body) = app.upload(&[("file", &csv)]).await;
    assert_eq!(status, 201, "{body}");
    let parts: i64 = sqlx::query_scalar("select count(*) from contact_import_parts")
        .fetch_one(&app.app.db)
        .await
        .unwrap();
    assert!(parts >= 4);
    let (first, second) = (job(&app, "contact-imports"), job(&app, "contact-imports"));
    for _ in 0..parts + 1 {
        let (a, b) = tokio::join!(first.run_once(&app.app), second.run_once(&app.app));
        a.unwrap();
        b.unwrap();
    }
    let import = app
        .get(&format!(
            "/contacts/imports/{}",
            body["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(
        import["counts"],
        json!({"total": rows, "created": rows, "updated": 0, "skipped": 0, "failed": 0})
    );
    assert_eq!(import["status"], "completed");
    assert_eq!(
        app.get(&format!("/contacts/person{}@example.org", rows - 1))
            .await["first_name"],
        format!("First,{}", rows - 1)
    );
}

#[tokio::test]
async fn skipped_contacts_still_join_the_chosen_segments_and_topics() {
    let app = Audience::new().await;
    let vip = app.segment("VIP").await;
    let topic = id(&app
        .post(
            "/topics",
            json!({"name": "Offers", "default_subscription": "opt_out"}),
        )
        .await);
    app.contact("old@example.org", json!({"first_name": "Old"}))
        .await;
    app.contact(
        "left@example.org",
        json!({"topics": [{"id": topic, "subscription": "opt_out"}]}),
    )
    .await;
    app.contact("gone@example.org", json!({})).await;
    app.request("DELETE", "/contacts/gone@example.org", None, 200)
        .await;
    let segments = json!([{"id": vip}]).to_string();
    let topics = json!([{"id": topic, "subscription": "opt_in"}]).to_string();
    let csv = "email,first name\nold@example.org,New\nleft@example.org,New\ngone@example.org,New";
    let (status, body) = app
        .upload(&[("file", csv), ("segments", &segments), ("topics", &topics)])
        .await;
    assert_eq!(status, 201, "{body}");
    app.settle("contact-imports").await;
    let import = app
        .get(&format!(
            "/contacts/imports/{}",
            body["id"].as_str().unwrap()
        ))
        .await;
    assert_eq!(
        import["counts"],
        json!({"total": 3, "created": 1, "updated": 0, "skipped": 2, "failed": 0})
    );
    let members = app.get(&format!("/segments/{vip}/contacts")).await;
    assert_eq!(
        emails(&members),
        ["gone@example.org", "left@example.org", "old@example.org"]
    );
    for (email, first_name, subscription) in [
        ("old@example.org", "Old", "opt_in"),
        ("left@example.org", "", "opt_out"),
    ] {
        let contact = app.get(&format!("/contacts/{email}")).await;
        assert_eq!(
            contact["first_name"].as_str().unwrap_or_default(),
            first_name
        );
        let topics = app.get(&format!("/contacts/{email}/topics")).await;
        assert_eq!(topics["data"][0]["subscription"], subscription, "{email}");
    }
}

#[tokio::test]
async fn one_organization_cannot_delay_the_imports_of_another() {
    let app = Audience::new().await;
    let (other, environment) = (Uuid::new_v4(), Uuid::new_v4());
    sqlx::query("insert into organizations(id, name, slug) values ($1, 'Other', 'other-org')")
        .bind(other)
        .execute(&app.app.db)
        .await
        .unwrap();
    sqlx::query("insert into environments(id, org_id, name) values ($1, $2, 'Development')")
        .bind(environment)
        .bind(other)
        .execute(&app.app.db)
        .await
        .unwrap();
    let plan = json!({"delimiter": 44, "columns": [], "skip_existing": true, "segments": [], "topics": {}});
    for (org, environment, count, age) in [
        (app.org_id, app.development, 30, 60),
        (other, environment, 1, 0),
    ] {
        sqlx::query(
            "insert into contact_imports(org_id, environment_id, status, plan, created_at)
             select $1, $2, 'queued', $3, now() - $4 * interval '1 second' from generate_series(1, $5)",
        )
        .bind(org)
        .bind(environment)
        .bind(&plan)
        .bind(f64::from(age))
        .bind(count)
        .execute(&app.app.db)
        .await
        .unwrap();
    }
    app.run("contact-imports").await;
    let completed: Vec<(Uuid, i64)> = sqlx::query_as(
        "select org_id, count(*) from contact_imports where status = 'completed' group by 1",
    )
    .fetch_all(&app.app.db)
    .await
    .unwrap();
    assert_eq!(completed.len(), 2);
    assert!(completed.iter().all(|(_, count)| *count == 1));
}

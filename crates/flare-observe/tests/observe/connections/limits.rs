use super::*;

#[tokio::test]
async fn an_object_is_found_by_the_name_its_page_uses() {
    let bench = world().await;
    for (kind, reference, number) in [
        ("template", "welcome", 10),
        ("contact", "Ada@example.net", 2),
        ("suppression", "ada@example.net", 25),
        ("integration", "sms-main", 51),
    ] {
        let (body, _) = read(&bench, kind, reference).await;
        assert_eq!(body["object"]["id"], id(number), "{kind}");
    }
    for (kind, reference) in [
        ("workflow", "order-shipped"),
        ("subscriber", "user-1"),
        ("topic", "orders"),
        ("layout", "main"),
    ] {
        let (body, _) = read(&bench, kind, reference).await;
        assert_eq!(body["object"]["id"], reference, "{kind}");
    }
}

#[tokio::test]
async fn unknown_objects_and_kinds_are_refused() {
    let bench = world().await;
    let nobody = Uuid::new_v4().to_string();
    for (kind, _) in OBJECTS {
        for reference in [nobody.as_str(), "no-such-thing", "%00"] {
            let path = format!("/v1/connections/{kind}/{reference}");
            bench.fails("GET", &path, Value::Null, 404).await;
        }
    }
    for kind in ["person", "webhook-delivery", "anything"] {
        let path = format!("/v1/connections/{kind}/{nobody}");
        bench.fails("GET", &path, Value::Null, 400).await;
    }
}

#[tokio::test]
async fn every_role_reads_its_own_environment_only() {
    let bench = world().await;
    let paths: Vec<String> = OBJECTS
        .iter()
        .map(|(kind, number)| format!("/v1/connections/{kind}/{}", reference(&bench, *number)))
        .collect();
    let elsewhere = bench.customer().await;
    for (tenant, own_organization) in [(bench.other(), true), (elsewhere, false)] {
        let (_, key) = bench.test.create_key(tenant, "full_access", None).await;
        for path in &paths {
            let shared = own_organization && path.contains("/suppression/");
            let expected = if shared { 200 } else { 404 };
            assert_eq!(status(&bench, &key, path, None).await, expected, "{path}");
        }
    }
    let session = bench.test.session_token();
    let environment = bench.test.development.to_string();
    for role in ["owner", "admin", "developer", "viewer"] {
        sqlx::query("update memberships set role = $1")
            .bind(role)
            .execute(&bench.test.app.db)
            .await
            .unwrap();
        for path in &paths {
            let seen = status(&bench, &session, path, Some(&environment)).await;
            assert_eq!(seen, 200, "{role} {path}");
        }
    }
    let tenant = bench.test.tenant();
    for domain in [None, Some(bench.test.domain_id)] {
        let (_, key) = bench
            .test
            .create_key(tenant, "sending_access", domain)
            .await;
        assert_eq!(status(&bench, &key, &paths[0], None).await, 403);
    }
}

async fn status(bench: &Bench, token: &str, path: &str, environment: Option<&str>) -> u16 {
    let authorization = format!("Bearer {token}");
    let organization = bench.test.org_id.to_string();
    let mut headers = vec![("authorization", authorization.as_str())];
    if let Some(environment) = environment {
        headers.push(("x-org-id", &organization));
        headers.push(("x-environment-id", environment));
    }
    let answer = bench
        .test
        .call_with(&bench.api, "GET", path, None, &headers)
        .await;
    answer.status.as_u16()
}

#[tokio::test]
async fn counts_stop_at_a_thousand() {
    let bench = world().await;
    bench
        .sql(
            "insert into messages(id, domain_id, request, envelope_from, status)
             select gen_random_uuid(), d.id, '{}', 'hello@example.com', 'sent' from domains d, generate_series(1, 1100)",
        )
        .await;
    let (body, _) = read(&bench, "domain", &bench.test.domain_id.to_string()).await;
    assert_eq!(body["data"][0]["count"], 1000);
    assert_eq!(body["data"][0]["more"], true);
    assert_eq!(body["data"][1]["more"], false);
}

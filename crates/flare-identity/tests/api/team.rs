use crate::shared::{Api, Relay, text_of, won};
use serde_json::{Value, json};
use std::time::Duration;
use uuid::Uuid;

const INVITES: &str = "/v1/team/invites";
const ACCEPT: &str = "/v1/team/accept-invite";
const TOKEN: &str = "0123456789012345678901234567890123456789";

async fn member(api: &Api, role: &str) -> String {
    let id: Uuid = api
        .value(&format!(
            "with u as (insert into users(email, name) values (gen_random_uuid() || '@example.com', '{role}') returning id) select id from u"
        ))
        .await;
    api.join(id, api.test.org_id, role).await;
    format!("/v1/team/{id}")
}

#[tokio::test]
async fn members_are_listed_changed_and_removed() {
    let api = Api::new().await;
    let target = member(&api, "viewer").await;
    let id = target.rsplit('/').next().unwrap();
    let team = api
        .call_as_session("GET", "/v1/team", None)
        .await
        .expect(200);
    assert_eq!(team.as_array().unwrap().len(), 2);
    assert_eq!(team[0]["email"], "owner@example.com");
    assert!(team[0]["last_seen_at"].is_string());
    assert_eq!(team[1]["last_seen_at"], Value::Null);
    let changed = api
        .call_as_session("PATCH", &target, Some(json!({"role": "admin"})))
        .await
        .expect(200);
    assert_eq!(
        changed,
        json!({"id": id, "role": "admin", "removed": false})
    );
    let removed = api
        .call_as_session("DELETE", &target, None)
        .await
        .expect(200);
    assert_eq!(removed, json!({"id": id, "role": null, "removed": true}));
    api.call_as_session("DELETE", &target, None)
        .await
        .expect(404);
    assert_eq!(
        api.actions().await,
        ["member.role_changed", "member.removed"]
    );
    for invalid in [
        json!({}),
        json!({"role": "root"}),
        json!({"role": "admin", "x": 1}),
    ] {
        api.call_as_session("PATCH", &target, Some(invalid))
            .await
            .expect(400);
    }
}

#[tokio::test]
async fn ownership_is_protected() {
    let api = Api::new().await;
    let owner = format!("/v1/team/{}", api.test.user_id);
    let admin = api.as_role("admin").await;
    let developer = api.as_role("developer").await;
    let target = member(&api, "viewer").await;
    for change in [json!({"role": "owner"}), json!({"role": "viewer"})] {
        api.call_in(&admin, "PATCH", &owner, Some(change), &[])
            .await
            .expect(403);
    }
    api.call_in(
        &admin,
        "PATCH",
        &target,
        Some(json!({"role": "owner"})),
        &[],
    )
    .await
    .expect(403);
    api.call_in(&admin, "DELETE", &owner, None, &[])
        .await
        .expect(403);
    api.call_in(
        &admin,
        "PATCH",
        &target,
        Some(json!({"role": "developer"})),
        &[],
    )
    .await
    .expect(200);
    for (method, body) in [("PATCH", Some(json!({"role": "admin"}))), ("DELETE", None)] {
        api.call_in(&developer, method, &target, body.clone(), &[])
            .await
            .expect(403);
        api.call(method, &target, body).await.expect(403);
    }
    api.call_as_session("DELETE", &owner, None)
        .await
        .expect(400);
    api.call_as_session("PATCH", &owner, Some(json!({"role": "admin"})))
        .await
        .expect(400);
    api.call_as_session("PATCH", &target, Some(json!({"role": "owner"})))
        .await
        .expect(200);
    api.call_as_session("PATCH", &owner, Some(json!({"role": "admin"})))
        .await
        .expect(200);
    let stranger = api.stranger().await;
    api.call_in(
        &admin,
        "DELETE",
        &format!("/v1/team/{}", stranger.user_id),
        None,
        &[],
    )
    .await
    .expect(404);
}

#[tokio::test]
async fn two_owners_cannot_both_leave() {
    let api = Api::new().await;
    let other = member(&api, "owner").await;
    let owner = format!("/v1/team/{}", api.test.user_id);
    let (first, second) = tokio::join!(
        api.call_as_session("DELETE", &other, None),
        api.call_as_session("PATCH", &owner, Some(json!({"role": "viewer"})))
    );
    let mut answers = [first.status.as_u16(), second.status.as_u16()];
    answers.sort();
    assert_eq!(answers[0], 200);
    assert!(answers[1] >= 400, "{answers:?}");
    let owners: i64 = api
        .value("select count(*) from memberships where role = 'owner'")
        .await;
    assert_eq!(owners, 1);
}

#[tokio::test]
async fn an_invitation_is_emailed_and_replaces_the_earlier_one() {
    let relay = Relay::start().await;
    let port = relay.port.to_string();
    let api = Api::with_env(&[
        ("SMTP_HOST", "127.0.0.1"),
        ("SMTP_PORT", &port),
        ("FLARE_ACCOUNT_EMAIL_FROM", "no-reply@flare.example"),
        ("WEB_ORIGIN", "https://app.flare.example"),
    ])
    .await;
    let body = json!({"email": "Ada@Example.org", "role": "developer"});
    let first = api
        .call_as_session("POST", INVITES, Some(body.clone()))
        .await
        .expect(201);
    assert_eq!(
        (&first["email"], &first["email_sent"]),
        (&json!("ada@example.org"), &json!(true))
    );
    let mail = tokio::time::timeout(Duration::from_secs(10), relay.next())
        .await
        .unwrap();
    assert!(mail.contains("Your invitation to Acme on Flare"));
    let url = first["accept_url"].as_str().unwrap();
    assert!(url.starts_with("https://app.flare.example/invite?token="));
    assert!(text_of(&mail).contains(url));
    let second = api
        .call_as_session("POST", INVITES, Some(body))
        .await
        .expect(201);
    assert_eq!(second["email_sent"], true);
    let mail = tokio::time::timeout(Duration::from_secs(10), relay.next())
        .await
        .unwrap();
    assert!(text_of(&mail).contains(second["accept_url"].as_str().unwrap()));
    for (invitation, status) in [(&first, 400), (&second, 201)] {
        let link = invitation["accept_url"].as_str().unwrap();
        let token = link.split("token=").nth(1).unwrap();
        let answer = api
            .public(
                "POST",
                "/v1/auth/accept-invite",
                json!({"token": token, "name": "Ada", "password": "a long password"}),
            )
            .await;
        assert_eq!(answer.status.as_u16(), status);
    }
    api.execute("update invites set accepted_at = null where expires_at > now()")
        .await;
    let open = api.call_as_session("GET", INVITES, None).await.expect(200);
    assert_eq!(open.as_array().unwrap().len(), 1);
    assert_eq!(open[0]["id"], second["id"]);
    assert!(open[0].get("accept_url").is_none());
    api.execute("update sending_policies set state = 'suspended'")
        .await;
    let suspended = api
        .call_as_session(
            "POST",
            INVITES,
            Some(json!({"email": "bob@example.org", "role": "viewer"})),
        )
        .await
        .expect(201);
    assert_eq!(suspended["email_sent"], false);
}

#[tokio::test]
async fn only_team_managers_invite_and_not_without_end() {
    let api = Api::new().await;
    let body = json!({"email": "ada@example.org", "role": "viewer"});
    let developer = api.as_role("developer").await;
    for (method, body) in [("GET", None), ("POST", Some(body.clone()))] {
        api.call_in(&developer, method, INVITES, body.clone(), &[])
            .await
            .expect(403);
        api.call(method, INVITES, body).await.expect(403);
    }
    for invalid in [
        json!({"email": "ada", "role": "viewer"}),
        json!({"email": "ada@example.org", "role": "owner"}),
        json!({"email": "ada@example.org"}),
    ] {
        api.call_as_session("POST", INVITES, Some(invalid))
            .await
            .expect(400);
    }
    let sent = api
        .call_as_session("POST", INVITES, Some(body.clone()))
        .await
        .expect(201);
    assert_eq!(sent["email_sent"], false);
    api.execute("update rate_buckets set tokens = 0 where key like 'team-invites:%'")
        .await;
    api.call_as_session("POST", INVITES, Some(body))
        .await
        .expect(429);
}

#[tokio::test]
async fn an_existing_user_joins_from_a_session() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    let other = "z".repeat(40);
    for (org, email, token) in [
        (stranger.tenant.org_id, "owner@example.com", TOKEN),
        (
            stranger.tenant.org_id,
            "someone@example.com",
            other.as_str(),
        ),
    ] {
        api.invite(email, "viewer", token).await;
        api.execute(&format!(
            "update invites set org_id = '{org}' where email = '{email}'"
        ))
        .await;
    }
    let accept = |token: &str| Some(json!({"token": token}));
    api.call("POST", ACCEPT, accept(TOKEN)).await.expect(403);
    api.call_as_session("POST", ACCEPT, accept(&other))
        .await
        .expect(400);
    let joined = api
        .call_as_session("POST", ACCEPT, accept(TOKEN))
        .await
        .expect(201);
    assert_eq!(joined, json!({"success": true}));
    api.call_as_session("POST", ACCEPT, accept(TOKEN))
        .await
        .expect(400);
    let me = api
        .call_as_session("GET", "/v1/auth/me", None)
        .await
        .expect(200);
    let names: Vec<&Value> = me["organizations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|organization| &organization["name"])
        .collect();
    assert_eq!(names, ["Acme", "Globex"]);
}

#[tokio::test]
async fn an_invitation_is_sent_again_and_revoked() {
    let api = Api::new().await;
    let id = api.invite("ada@example.org", "developer", TOKEN).await;
    let resend = format!("/invitations/{id}/resend");
    let again = api.call_as_session("POST", &resend, None).await.expect(201);
    assert_eq!(
        (&again["object"], &again["email"], &again["role"]),
        (
            &json!("invitation"),
            &json!("ada@example.org"),
            &json!("developer")
        )
    );
    assert!(again["accept_url"].is_string());
    assert_ne!(again["id"], json!(id));
    api.public(
        "POST",
        "/v1/auth/accept-invite",
        json!({"token": TOKEN, "name": "Ada", "password": "a long password"}),
    )
    .await
    .expect(400);
    let revoke = format!("/invitations/{}", again["id"].as_str().unwrap());
    api.call_as_session("DELETE", &revoke, None)
        .await
        .expect(200);
    api.call_as_session("DELETE", &revoke, None)
        .await
        .expect(404);
    let open = api.call_as_session("GET", INVITES, None).await.expect(200);
    assert_eq!(open, json!([]));
    assert_eq!(
        api.actions().await,
        ["member.invited", "member.invitation_revoked"]
    );
    api.call_as_session("DELETE", "/invitations/nope", None)
        .await
        .expect(422);
}

#[tokio::test]
async fn invitations_are_managed_by_the_right_people() {
    let api = Api::new().await;
    let id = api.invite("ada@example.org", "developer", TOKEN).await;
    let owner = "o".repeat(40);
    let owned = api.invite("boss@example.org", "owner", &owner).await;
    let foreign = api
        .invite("eve@example.org", "viewer", &"e".repeat(40))
        .await;
    let stranger = api.stranger().await;
    api.execute(&format!(
        "update invites set org_id = '{}' where id = '{foreign}'",
        stranger.tenant.org_id
    ))
    .await;
    let developer = api.as_role("developer").await;
    let admin = api.as_role("admin").await;
    for (method, path) in [
        ("DELETE", format!("/invitations/{id}")),
        ("POST", format!("/invitations/{id}/resend")),
    ] {
        api.call_in(&developer, method, &path, None, &[])
            .await
            .expect(403);
        api.call(method, &path, None).await.expect(403);
        let boss = path.replace(&id.to_string(), &owned.to_string());
        let refused = api
            .call_in(&admin, method, &boss, None, &[])
            .await
            .expect(403);
        assert!(refused.get("accept_url").is_none());
        let other = path.replace(&id.to_string(), &foreign.to_string());
        api.call_in(&admin, method, &other, None, &[])
            .await
            .expect(404);
    }
    api.call_in(
        &admin,
        "POST",
        &format!("/invitations/{id}/resend"),
        None,
        &[],
    )
    .await
    .expect(201);
}

#[tokio::test]
async fn an_existing_user_joins_once_with_two_simultaneous_requests() {
    let api = Api::new().await;
    let stranger = api.stranger().await;
    api.invite("owner@example.com", "viewer", TOKEN).await;
    api.execute(&format!(
        "update invites set org_id = '{}'",
        stranger.tenant.org_id
    ))
    .await;
    let accept = || api.call_as_session("POST", ACCEPT, Some(json!({"token": TOKEN})));
    let (first, second) = tokio::join!(accept(), accept());
    assert_eq!(won(&[first, second], 201), 1);
    assert_eq!(api.actions().await, ["member.joined"]);
}

use crate::shared::{Api, NONE};
use serde_json::{Value, json};

const ORGANIZATIONS: &str = "/v1/operator/organizations";

#[tokio::test]
async fn a_new_organization_is_ready_with_one_owner_invite() {
    let api = Api::new().await;
    let made = api
        .post(
            ORGANIZATIONS,
            json!({"name": " Société d'Énergie ", "owner_email": " Ana@Societe.Example "}),
        )
        .await
        .expect(201);
    assert_eq!(made["name"], "Société d'Énergie");
    assert_eq!(made["slug"], "societe-d-energie");
    assert_eq!(made["invite"]["role"], "owner");
    assert_eq!(made["invite"]["email"], "ana@societe.example");
    assert_eq!(made["invite"]["email_sent"], false);
    let link = made["invite"]["accept_url"].as_str().unwrap();
    let token = link.split_once("/invite?token=").unwrap().1;
    let hash = flare_core::crypto::sha256_hex(token);
    let id = made["id"].as_str().unwrap();
    let stored: Value = api
        .value(&format!(
            "select jsonb_build_object(
                'token', (select token_hash from invites where org_id = '{id}'),
                'state', (select state from sending_policies where org_id = '{id}'),
                'environments', (select jsonb_agg(name order by name) from environments where org_id = '{id}'),
                'members', (select count(*) from memberships where org_id = '{id}'))"
        ))
        .await;
    assert_eq!(
        stored,
        json!({"token": hash, "state": "pending_review",
            "environments": ["Development", "Production"], "members": 0})
    );
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.organization.created");
    assert_eq!(
        metadata,
        json!({"name": "Société d'Énergie", "owner_email": "ana@societe.example",
            "session_id": api.session})
    );
}

#[tokio::test]
async fn names_are_unique_and_addresses_get_a_number() {
    let api = Api::new().await;
    let make = async |name: &str| {
        api.post(
            ORGANIZATIONS,
            json!({"name": name, "owner_email": "a@a.example"}),
        )
        .await
    };
    let taken = make("ACME").await;
    assert_eq!(taken.status, 409);
    assert_eq!(taken.json["name"], "organization_exists");
    assert_eq!(make("Acme!").await.expect(201)["slug"], "acme-2");
    assert_eq!(make("Acme?").await.expect(201)["slug"], "acme-3");
    assert_eq!(make("日本").await.expect(201)["slug"], "organization");
    for name in ["", "a\nb", &"x".repeat(121)] {
        assert_eq!(make(name).await.status, 400);
    }
    for owner in ["nobody", "a@b", ""] {
        let body = json!({"name": "New", "owner_email": owner});
        assert_eq!(api.post(ORGANIZATIONS, body).await.status, 400);
    }
    let count: i64 = api.value("select count(*) from organizations").await;
    assert_eq!(count, 4);
}

#[tokio::test]
async fn two_operators_cannot_create_the_same_organization() {
    let api = Api::new().await;
    let make = || {
        api.post(
            ORGANIZATIONS,
            json!({"name": "New", "owner_email": "a@a.example"}),
        )
    };
    let (first, second) = tokio::join!(make(), make());
    let mut statuses = [first.status.as_u16(), second.status.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [201, 409]);
}

#[tokio::test]
async fn an_owner_is_invited_again_only_while_nobody_is_inside() {
    let api = Api::new().await;
    let own = format!("{ORGANIZATIONS}/{}/owner-invite", api.org());
    let body = json!({"email": "New@Example.org"});
    let refused = api.post(&own, body.clone()).await;
    assert_eq!(refused.status, 409);
    assert_eq!(refused.json["name"], "organization_has_members");
    let made = api
        .post(
            ORGANIZATIONS,
            json!({"name": "New", "owner_email": "old@example.org"}),
        )
        .await
        .expect(201);
    let path = format!(
        "{ORGANIZATIONS}/{}/owner-invite",
        made["id"].as_str().unwrap()
    );
    let invited = api.post(&path, body).await.expect(201);
    assert_eq!(invited["email"], "new@example.org");
    assert_eq!(invited["role"], "owner");
    let open: Value = api
        .value("select jsonb_agg(email) from invites where expires_at > now()")
        .await;
    assert_eq!(open, json!(["new@example.org"]));
    let (action, metadata) = api.last_record().await;
    assert_eq!(action, "operator.owner.invited");
    assert_eq!(metadata["owner_email"], "new@example.org");
    let unknown = format!("{ORGANIZATIONS}/{NONE}/owner-invite");
    let refused = api.post(&unknown, json!({"email": "a@a.example"})).await;
    assert_eq!(refused.status, 404);
}

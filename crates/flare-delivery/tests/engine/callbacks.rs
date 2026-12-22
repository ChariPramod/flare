use crate::support::{email, emitted_kinds, status, suppression};
use axum::{body::Body, http::Request};
use base64::{Engine, engine::general_purpose::STANDARD};
use bytes::Bytes;
use flare_core::testing::{TestApp, dkim_pair};
use flare_delivery::{Submission, callbacks::sns, public_router, submit};
use rsa::{Pkcs1v15Sign, RsaPrivateKey, pkcs8::DecodePrivateKey};
use serde_json::{Value, json};
use sha1::Sha1;
use sha2::{Digest, Sha256};
use std::sync::Mutex;
use tower::ServiceExt;
use url::Url;
use uuid::Uuid;

const READER: &str = "reader@example.org";
const PROVIDER_ID: &str = "same-provider-id";
const TOPIC_A: &str = "arn:aws:sns:us-east-1:123456789012:ses-a";
const TOPIC_B: &str = "arn:aws:sns:us-east-1:123456789012:ses-b";
const CERTIFICATE: &str =
    "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-fixture.pem";

fn public_pem() -> String {
    format!(
        "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
        dkim_pair().public_key
    )
}

fn certificate() -> String {
    let key = rcgen::KeyPair::from_pem(&dkim_pair().private_pem).unwrap();
    let names = vec!["sns.us-east-1.amazonaws.com".to_owned()];
    let params = rcgen::CertificateParams::new(names).unwrap();
    params.self_signed(&key).unwrap().pem()
}

fn sign(content: &[u8], version: &str) -> String {
    let key = RsaPrivateKey::from_pkcs8_pem(&dkim_pair().private_pem).unwrap();
    let signature = if version == "1" {
        key.sign(Pkcs1v15Sign::new::<Sha1>(), &Sha1::digest(content))
    } else {
        key.sign(Pkcs1v15Sign::new::<Sha256>(), &Sha256::digest(content))
    };
    STANDARD.encode(signature.unwrap())
}

async fn configured(extra: &[(&str, &str)]) -> TestApp {
    let postal = |id: &str| {
        json!({"id": id, "kind": "postal", "server_id": id, "pool_id": "pool", "credential_version": "v1",
            "url": "https://postal.example.test", "api_key_env": "POSTAL_FIXTURE", "webhook_public_key_env": "POSTAL_FIXTURE_PUBLIC"})
    };
    let ses = |id: &str, topic: &str| {
        json!({"id": id, "kind": "ses", "server_id": id, "pool_id": "pool", "credential_version": "v1",
            "region": "us-east-1", "configuration_set": "set", "access_key_id_env": "SES_ACCESS",
            "secret_access_key_env": "SES_SECRET", "sns_topic_arn": topic})
    };
    let transports = json!([
        postal("postal-a"),
        postal("postal-b"),
        ses("ses-a", TOPIC_A),
        ses("ses-b", TOPIC_B)
    ])
    .to_string();
    let public = public_pem();
    let mut env = vec![
        ("MAIL_TRANSPORTS", transports.as_str()),
        ("POSTAL_FIXTURE", "key"),
        ("POSTAL_FIXTURE_PUBLIC", public.as_str()),
        ("SES_ACCESS", "access"),
        ("SES_SECRET", "secret"),
    ];
    env.extend(extra);
    TestApp::with_env(&env).await
}

async fn sent(test: &TestApp, provider: &str, instance: &str, to: &[&str]) -> Uuid {
    let outcome = submit(
        &test.app,
        &test.principal(),
        vec![email(to)],
        Submission::default(),
    )
    .await
    .unwrap();
    let id = outcome.data[0].id;
    let accepted: Value = to
        .iter()
        .map(|address| ((*address).to_owned(), PROVIDER_ID.into()))
        .collect::<serde_json::Map<_, _>>()
        .into();
    for statement in [
        "update messages set status = 'sent', sandbox = false, delivery_started_at = now() where id = $1",
        "update message_recipients set status = 'sent' where message_id = $1",
    ] {
        sqlx::query(statement)
            .bind(id)
            .execute(&test.app.db)
            .await
            .unwrap();
    }
    sqlx::query(
        "insert into transport_attempts(org_id, environment_id, message_id, provider, instance_id, ordinal, status, recipients, provider_ids)
         values ($1, $2, $3, $4, $5, 1, 'accepted', $6, $7)",
    )
    .bind(test.org_id)
    .bind(test.development)
    .bind(id)
    .bind(provider)
    .bind(instance)
    .bind(json!(to))
    .bind(accepted)
    .execute(&test.app.db)
    .await
    .unwrap();
    id
}

fn postal_event(name: &str, uuid: &str, message: Value) -> Value {
    let field = if name == "MessageBounced" {
        "original_message"
    } else {
        "message"
    };
    json!({"event": name, "uuid": uuid, "payload": {field: message, "output": "250 ok", "timestamp": 1_477_945_177.12}})
}

fn token(to: &str) -> Value {
    json!({"token": PROVIDER_ID, "to": to})
}

async fn post(test: &TestApp, path: &str, raw: &[u8], headers: &[(&str, &str)]) -> (u16, Value) {
    let mut request = Request::builder()
        .method("POST")
        .uri(path)
        .header("content-type", "application/json");
    for (name, value) in headers {
        request = request.header(*name, *value);
    }
    let response = public_router()
        .with_state(test.app.clone())
        .oneshot(request.body(Body::from(raw.to_vec())).unwrap())
        .await
        .unwrap();
    let status = response.status().as_u16();
    let bytes = axum::body::to_bytes(response.into_body(), 100_000)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}

async fn postal(test: &TestApp, instance: &str, event: &Value) -> (u16, Value) {
    let raw = event.to_string();
    let signature = sign(raw.as_bytes(), "2");
    let path = format!("/v1/events/postal{instance}");
    let headers = [("x-postal-signature-256", signature.as_str())];
    post(test, &path, raw.as_bytes(), &headers).await
}

fn sns_event(kind: &str, version: &str, topic: &str, id: &str, message: &Value) -> Value {
    let mut event = json!({
        "Type": kind, "Message": message.to_string(), "MessageId": id, "TopicArn": topic,
        "Timestamp": "2026-10-15T12:00:00.000Z", "SignatureVersion": version, "SigningCertURL": CERTIFICATE,
    });
    let mut names = vec!["Message", "MessageId", "Timestamp", "TopicArn", "Type"];
    if kind != "Notification" {
        event["Token"] = "confirm-me".into();
        event["SubscribeURL"] = format!("https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn={topic}&Token=confirm-me").into();
        names = vec![
            "Message",
            "MessageId",
            "SubscribeURL",
            "Timestamp",
            "Token",
            "TopicArn",
            "Type",
        ];
    }
    let text: String = names
        .iter()
        .map(|name| format!("{name}\n{}\n", event[name].as_str().unwrap()))
        .collect();
    event["Signature"] = sign(text.as_bytes(), version).into();
    event
}

fn delivery() -> Value {
    json!({"eventType": "Delivery", "mail": {"messageId": PROVIDER_ID, "destination": [READER]},
        "delivery": {"recipients": [READER]}})
}

fn complaint() -> Value {
    json!({"eventType": "Complaint", "mail": {"messageId": PROVIDER_ID, "destination": [READER]},
        "complaint": {"complainedRecipients": [{"emailAddress": READER}]}})
}

async fn receive(
    test: &TestApp,
    instance: Option<&str>,
    event: &Value,
) -> Result<(Value, Vec<String>), u16> {
    let visited = Mutex::new(Vec::new());
    let answer = sns::receive(
        &test.app,
        instance,
        event.to_string().as_bytes(),
        |url: Url| {
            visited.lock().unwrap().push(url.to_string());
            async { Ok(Bytes::from(certificate())) }
        },
    )
    .await
    .map_err(|error| error.status.as_u16())?;
    Ok((answer, visited.into_inner().unwrap()))
}

async fn sources(test: &TestApp) -> Vec<String> {
    sqlx::query_scalar("select source from delivery_events order by source, source_id")
        .fetch_all(&test.app.db)
        .await
        .unwrap()
}

async fn run(test: &TestApp, statement: &'static str) {
    sqlx::query(statement).execute(&test.app.db).await.unwrap();
}

#[tokio::test]
async fn a_signed_postal_token_counts_once_and_only_inside_its_instance() {
    let test = configured(&[]).await;
    let first = sent(&test, "postal", "postal-a", &[READER]).await;
    let second = sent(&test, "postal", "postal-b", &[READER]).await;
    let event = postal_event("MessageSent", "same-callback-id", token(READER));
    let recorded = (201, json!({"duplicate": false}));
    assert_eq!(postal(&test, "/postal-b", &event).await, recorded);
    assert_eq!(status(&test.app, first).await, "sent");
    assert_eq!(status(&test.app, second).await, "delivered");
    assert_eq!(postal(&test, "/postal-a", &event).await, recorded);
    let repeated = (201, json!({"duplicate": true}));
    assert_eq!(postal(&test, "/postal-a", &event).await, repeated);
    assert_eq!(sources(&test).await, ["postal:postal-a", "postal:postal-b"]);
    let kinds = emitted_kinds(&test.app, first).await;
    let delivered = kinds.iter().filter(|kind| *kind == "email.delivered");
    assert_eq!(delivered.count(), 1);
}

#[tokio::test]
async fn unknown_or_tampered_postal_callbacks_are_refused() {
    let test = configured(&[]).await;
    let id = sent(&test, "postal", "postal-a", &[READER]).await;
    let own = |to: &str| json!({"message_id": format!("<{id}@example.com>"), "to": to});
    let event = |message: Value| postal_event("MessageSent", "callback", message);
    let foreign = event(own("outsider@example.org"));
    assert_eq!(postal(&test, "", &foreign).await.0, 503);
    assert_eq!(postal(&test, "/postal-a", &foreign).await.0, 503);
    let same = event(own(READER));
    assert_eq!(postal(&test, "/postal-a", &same).await.0, 503);
    let wrong = event(json!({"token": "other-instance-token", "to": READER}));
    assert_eq!(postal(&test, "/postal-a", &wrong).await.0, 503);
    assert_eq!(postal(&test, "/ses-a", &same).await.0, 404);
    assert_eq!(postal(&test, "/nobody", &same).await.0, 404);

    let signature = sign(event(token(READER)).to_string().as_bytes(), "2");
    let path = "/v1/events/postal/postal-a";
    let signed = [("x-postal-signature-256", signature.as_str())];
    let tampered = event(token("other@example.org")).to_string();
    let genuine = event(token(READER)).to_string();
    for (raw, headers, expected) in [
        (&tampered, &signed[..], 401),
        (&genuine, &[][..], 401),
        (
            &genuine,
            &[("x-postal-signature-256", "not base64")][..],
            401,
        ),
        (&"{".to_owned(), &signed[..], 400),
    ] {
        assert_eq!(post(&test, path, raw.as_bytes(), headers).await.0, expected);
    }
    assert!(sources(&test).await.is_empty());
}

#[tokio::test]
async fn postal_events_are_checked_and_mapped() {
    let test = configured(&[]).await;
    let id = sent(&test, "postal", "postal-a", &[READER]).await;
    let send = async |event: Value| postal(&test, "/postal-a", &event).await;
    assert_eq!(send(json!({"event": "MessageSent"})).await.0, 400);
    let mut empty = postal_event("MessageSent", "", token(READER));
    assert_eq!(send(empty.clone()).await.0, 400);
    empty["uuid"] = "x".repeat(257).into();
    assert_eq!(send(empty).await.0, 400);
    assert_eq!(
        send(json!({"event": "MessageSent", "uuid": "1", "payload": {}}))
            .await
            .0,
        422
    );
    for to in ["nope", ""] {
        let event = postal_event("MessageSent", "1", token(to));
        assert_eq!(send(event).await.0, 422);
    }
    let held = postal_event("MessageHeld", "2", token(READER));
    assert_eq!(send(held).await, (201, json!({"ignored": true})));
    let delayed = postal_event("MessageDelayed", "3", token("READER@example.org"));
    assert_eq!(send(delayed).await.0, 201);
    assert_eq!(status(&test.app, id).await, "delivery_delayed");
    let bounced = postal_event("MessageBounced", "4", token(READER));
    assert_eq!(send(bounced).await.0, 201);
    assert_eq!(status(&test.app, id).await, "bounced");
    let reason = suppression(&test.app, test.tenant(), READER).await;
    assert_eq!(reason.as_deref(), Some("unknown_bounce"));
}

#[tokio::test]
async fn the_shared_postal_key_checks_its_id_and_ignores_named_instances() {
    let public = public_pem();
    let test = configured(&[
        ("POSTAL_WEBHOOK_PUBLIC_KEY", &public),
        ("POSTAL_WEBHOOK_KEY_ID", "key-1"),
        ("SES_SNS_TOPIC_ARNS", TOPIC_A),
    ])
    .await;
    let named = sent(&test, "postal", "postal-a", &[READER]).await;
    let shared = sent(&test, "postal", "postal", &[READER]).await;
    let named_ses = sent(&test, "ses", "ses-a", &[READER]).await;
    let shared_ses = sent(&test, "ses", "ses", &[READER]).await;
    let send = async |message: Value, uuid: &str, kid: &str| {
        let raw = postal_event("MessageSent", uuid, message).to_string();
        let signature = sign(raw.as_bytes(), "2");
        let headers = [
            ("x-postal-signature-256", signature.as_str()),
            ("x-postal-signature-kid", kid),
        ];
        let answer = post(&test, "/v1/events/postal", raw.as_bytes(), &headers).await;
        answer.0
    };
    assert_eq!(send(token(READER), "1", "key-2").await, 401);
    assert_eq!(send(token(READER), "1", "key-1").await, 201);
    let misleading = json!({"message_id": format!("<{named}@example.com>"), "to": READER});
    assert_eq!(send(misleading, "2", "key-1").await, 503);
    let own = json!({"message_id": format!("<{shared}@example.com>"), "to": READER});
    assert_eq!(send(own, "3", "key-1").await, 201);
    let event = sns_event("Notification", "2", TOPIC_A, "sns", &delivery());
    receive(&test, None, &event).await.unwrap();
    for (id, expected) in [
        (named, "sent"),
        (shared, "delivered"),
        (named_ses, "sent"),
        (shared_ses, "delivered"),
    ] {
        assert_eq!(status(&test.app, id).await, expected);
    }
}

#[tokio::test]
async fn a_signed_sns_topic_is_bound_to_one_instance() {
    let test = configured(&[]).await;
    let first = sent(&test, "ses", "ses-a", &[READER]).await;
    let second = sent(&test, "ses", "ses-b", &[READER]).await;
    let event = sns_event("Notification", "2", TOPIC_A, "sns-1", &delivery());
    assert_eq!(receive(&test, Some("ses-b"), &event).await, Err(401));
    assert_eq!(receive(&test, None, &event).await, Err(401));
    assert_eq!(receive(&test, Some("postal-a"), &event).await, Err(404));
    let (answer, visited) = receive(&test, Some("ses-a"), &event).await.unwrap();
    assert_eq!(answer, json!({"received": true}));
    assert_eq!(visited, [CERTIFICATE]);
    assert_eq!(status(&test.app, first).await, "delivered");
    assert_eq!(status(&test.app, second).await, "sent");
    let legacy = sns_event("Notification", "1", TOPIC_B, "sns-1", &delivery());
    receive(&test, Some("ses-b"), &legacy).await.unwrap();
    assert_eq!(sources(&test).await, ["sns:ses-a", "sns:ses-b"]);
}

#[tokio::test]
async fn forged_sns_messages_are_refused_before_anything_is_fetched() {
    let test = configured(&[]).await;
    sent(&test, "ses", "ses-a", &[READER]).await;
    let genuine = sns_event("Notification", "2", TOPIC_A, "sns", &delivery());
    for (field, value) in [
        (
            "SigningCertURL",
            "https://sns.us-east-1.amazonaws.com.evil.test/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "https://evil.test/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "http://sns.us-east-1.amazonaws.com/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "https://sns.eu-west-1.amazonaws.com/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "https://sns.us-east-1.amazonaws.com:8443/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "https://a@sns.us-east-1.amazonaws.com/SimpleNotificationService-a.pem",
        ),
        (
            "SigningCertURL",
            "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-a.pem?x=1",
        ),
        (
            "SigningCertURL",
            "https://sns.us-east-1.amazonaws.com/other.pem",
        ),
    ] {
        let mut event = genuine.clone();
        event[field] = value.into();
        let answer = sns::receive(
            &test.app,
            Some("ses-a"),
            event.to_string().as_bytes(),
            |_| async { panic!("nothing may be fetched") },
        )
        .await;
        assert_eq!(answer.unwrap_err().status, 401, "{value}");
    }
    for (field, value) in [
        ("Message", "{}"),
        ("MessageId", "other"),
        ("Subject", "added"),
        ("Signature", "AAAA"),
        ("Signature", "not base64!"),
        ("SignatureVersion", "1"),
    ] {
        let mut event = genuine.clone();
        event[field] = value.into();
        assert_eq!(
            receive(&test, Some("ses-a"), &event).await,
            Err(401),
            "{field}"
        );
    }
    let mut broken = genuine.clone();
    broken["SignatureVersion"] = "3".into();
    assert_eq!(receive(&test, Some("ses-a"), &broken).await, Err(400));
    let raw = genuine.to_string();
    let missing = sns::receive(&test.app, Some("ses-a"), raw.as_bytes(), |_| async {
        anyhow::bail!("offline")
    });
    assert_eq!(missing.await.unwrap_err().status, 503);
    assert!(sources(&test).await.is_empty());
}

#[tokio::test]
async fn subscriptions_are_confirmed_only_on_the_host_that_signed_them() {
    let test = configured(&[]).await;
    let event = sns_event(
        "SubscriptionConfirmation",
        "2",
        TOPIC_A,
        "sns",
        &json!("hi"),
    );
    let (answer, visited) = receive(&test, Some("ses-a"), &event).await.unwrap();
    assert_eq!(answer, json!({"confirmed": true}));
    assert_eq!(visited.len(), 2);
    assert!(
        visited[1].starts_with("https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription")
    );
    let ended = sns_event("UnsubscribeConfirmation", "2", TOPIC_A, "sns", &json!("hi"));
    let (answer, visited) = receive(&test, Some("ses-a"), &ended).await.unwrap();
    assert_eq!((answer, visited.len()), (json!({"ignored": true}), 1));
    let mut unsigned = event;
    unsigned.as_object_mut().unwrap().remove("SubscribeURL");
    assert_eq!(receive(&test, Some("ses-a"), &unsigned).await, Err(400));
}

#[tokio::test]
async fn callbacks_wait_until_the_acceptance_is_saved_and_then_count_once() {
    let test = configured(&[]).await;
    let postal_id = sent(&test, "postal", "postal-a", &[READER]).await;
    let ses_id = sent(&test, "ses", "ses-a", &[READER]).await;
    run(
        &test,
        "update transport_attempts set status = 'started', provider_ids = '{}'",
    )
    .await;
    let event = postal_event("MessageSent", "early", token(READER));
    let notification = sns_event("Notification", "2", TOPIC_A, "early", &delivery());
    assert_eq!(postal(&test, "/postal-a", &event).await.0, 503);
    assert_eq!(receive(&test, Some("ses-a"), &notification).await, Err(503));
    run(&test, "update transport_attempts set status = 'accepted', provider_ids = '{\"reader@example.org\": \"same-provider-id\"}'").await;
    for _ in 0..2 {
        assert_eq!(postal(&test, "/postal-a", &event).await.0, 201);
        receive(&test, Some("ses-a"), &notification).await.unwrap();
    }
    assert_eq!(sources(&test).await.len(), 2);
    for id in [postal_id, ses_id] {
        assert_eq!(status(&test.app, id).await, "delivered");
    }
}

#[tokio::test]
async fn a_new_callback_id_does_not_undo_a_restored_address() {
    let test = configured(&[]).await;
    let id = sent(&test, "ses", "ses-a", &[READER]).await;
    let first = sns_event("Notification", "2", TOPIC_A, "first", &complaint());
    receive(&test, Some("ses-a"), &first).await.unwrap();
    let reason = suppression(&test.app, test.tenant(), READER).await;
    assert_eq!(reason.as_deref(), Some("complaint"));
    run(&test, "delete from suppressions").await;
    let before = emitted_kinds(&test.app, id).await;
    let again = sns_event("Notification", "2", TOPIC_A, "second", &complaint());
    receive(&test, Some("ses-a"), &again).await.unwrap();
    receive(&test, Some("ses-a"), &again).await.unwrap();
    assert_eq!(suppression(&test.app, test.tenant(), READER).await, None);
    assert_eq!(emitted_kinds(&test.app, id).await, before);
    assert_eq!(sources(&test).await.len(), 2);
}

#[tokio::test]
async fn a_clearer_bounce_still_counts_after_an_unknown_one() {
    let test = configured(&[]).await;
    sent(&test, "ses", "ses-a", &[READER]).await;
    let bounce = |kind: &str| {
        json!({"eventType": "Bounce", "mail": {"messageId": PROVIDER_ID, "destination": [READER]},
            "bounce": {"bounceType": kind, "bouncedRecipients": [{"emailAddress": READER}]}})
    };
    for (id, kind, expected) in [
        ("1", "Undetermined", "unknown_bounce"),
        ("2", "Permanent", "hard_bounce"),
    ] {
        let event = sns_event("Notification", "2", TOPIC_A, id, &bounce(kind));
        receive(&test, Some("ses-a"), &event).await.unwrap();
        let reason = suppression(&test.app, test.tenant(), READER).await;
        assert_eq!(reason.as_deref(), Some(expected));
    }
}

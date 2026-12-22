use super::{
    audience::{self, DELETED, OPTED_OUT, SUPPRESSED, UNSUBSCRIBED, refusal},
    compose::{Composer, Person, unsubscribe_headers},
    model::Broadcast,
    require_sender,
};
use crate::{input, templates::variables_in, token};
use axum::{Json, extract::State};
use flare_core::{
    ApiError, App, Body, Id, Principal, Result, config::DeliveryMode, db::Tx, extract::parse_value,
};
use flare_delivery::{
    EnvironmentSettings, Submission,
    policy::{load_policy, recipients_used},
    submit,
};
use flare_mail::lint;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Arc,
};
use uuid::Uuid;

const MAX_TESTS: usize = 10;

fn sample(email: &str, variant: Option<i16>) -> Person {
    Person {
        contact_id: Uuid::nil(),
        email: email.into(),
        first_name: String::new(),
        last_name: String::new(),
        properties: json!({}),
        variant,
    }
}

async fn person(tx: &mut Tx, email: &str, variant: Option<i16>) -> Result<Person> {
    let found: Option<Person> = sqlx::query_as(
        "select id as contact_id, email, first_name, last_name, properties, $2::smallint as variant
         from contacts where email = $1 and deleted_at is null",
    )
    .bind(email)
    .bind(variant)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(found.unwrap_or_else(|| sample(email, variant)))
}

#[derive(Deserialize)]
pub struct Test {
    #[serde(default, deserialize_with = "input::addresses")]
    to: Option<Vec<String>>,
    variant: Option<String>,
}

pub async fn test(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Body(body): Body<Test>,
) -> Result<Json<Value>> {
    let to = body.to.unwrap_or_default();
    if to.is_empty() {
        return Err(ApiError::missing_field("to"));
    }
    if to.len() > MAX_TESTS {
        return Err(ApiError::validation(format!(
            "Send a test to at most {MAX_TESTS} addresses."
        )));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let variant = match &body.variant {
        None => (!broadcast.variants.is_empty()).then_some(0),
        Some(name) => Some(
            broadcast
                .variants
                .iter()
                .position(|variant| variant.name == *name)
                .ok_or_else(|| ApiError::not_found("Variant"))? as i16,
        ),
    };
    let composer = Arc::new(Composer::load(&mut tx, broadcast).await?);
    let url = token::page_url(&app, token::PREVIEW);
    let mut people = Vec::new();
    for address in &to {
        people.push(person(&mut tx, &input::email(address)?, variant).await?);
    }
    tx.commit().await?;
    let mut requests = Vec::new();
    for person in people {
        let address = person.email.clone();
        let mut email = composer.render(person, &url).await?;
        email.subject = format!("[Test] {}", email.subject);
        requests.push(composer.request(&address, email, &url));
    }
    let submission = Submission {
        batch: true,
        ..Submission::default()
    };
    let outcome = submit(&app, &principal, requests, submission).await?;
    Ok(Json(
        json!({"object": "broadcast_test", "data": outcome.data}),
    ))
}

pub async fn check_rendering(tx: &mut Tx, broadcast: &Broadcast) -> Result<()> {
    let count = broadcast.variants.len() as i16;
    let composer = Arc::new(Composer::load(tx, broadcast.clone()).await?);
    let variants: Vec<Option<i16>> = match count {
        0 => vec![None],
        _ => (0..count).map(Some).collect(),
    };
    for variant in variants {
        composer
            .render(sample("ada@example.com", variant), "https://example.test")
            .await?;
    }
    Ok(())
}

struct Finding {
    id: &'static str,
    severity: &'static str,
    title: String,
    fix: &'static str,
}

impl Finding {
    fn json(self) -> Value {
        json!({"id": self.id, "severity": self.severity, "title": self.title, "detail": self.title, "fix": self.fix})
    }
}

pub struct Readiness {
    counts: HashMap<String, i64>,
    score: u8,
    blocking: Vec<Value>,
    findings: Vec<Value>,
}

impl Readiness {
    pub fn refusal(&self) -> Option<Value> {
        let first = self.blocking.first()?["title"].as_str()?;
        Some(json!({
            "statusCode": 409,
            "name": "campaign_not_ready",
            "message": format!("This broadcast is not ready to send. {first}"),
            "hint": "Fix the `checks`, or send `allow_blocked: true` to send it anyway.",
            "checks": self.blocking,
        }))
    }
}

pub async fn examine(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    broadcast: Broadcast,
) -> Result<Readiness> {
    let counts = audience_counts(tx, &broadcast).await?;
    let eligible = counts.get("").copied().unwrap_or_default();
    let mut blocking = Vec::new();
    let mut findings = Vec::new();
    let deleted = audience::deleted_choice(tx, &broadcast).await?;
    if let Some(message) = deleted {
        blocking.push(Finding {
            id: "deleted_audience",
            severity: "high",
            title: message.into(),
            fix: "Update the broadcast before sending it.",
        });
    } else if eligible == 0 {
        blocking.push(Finding {
            id: "empty_audience",
            severity: "high",
            title: "Nobody would receive this broadcast.".into(),
            fix: "Add contacts to the segment or choose another one.",
        });
    }
    if let Err(error) = require_sender(app, tx, principal, &broadcast.sender).await {
        if error.is_internal() {
            return Err(error);
        }
        blocking.push(Finding {
            id: "unverified_domain",
            severity: "high",
            title: error.message,
            fix: "Verify the domain before sending.",
        });
    }
    policy_findings(app, tx, principal, eligible, &mut blocking, &mut findings).await?;
    let variants: Vec<Option<i16>> = if broadcast.variants.is_empty() {
        vec![None]
    } else {
        (0..broadcast.variants.len() as i16).map(Some).collect()
    };
    let sender = broadcast.sender.clone();
    let used = used_variables(&broadcast)?;
    let composer = Arc::new(Composer::load(tx, broadcast).await?);
    let url = token::page_url(app, token::PREVIEW);
    let headers: BTreeMap<String, String> = parse_value(unsubscribe_headers(&url))?;
    let known = composer.values(&sample("ada@example.com", None), &url);
    let unknown: Vec<String> = used
        .into_iter()
        .filter(|name| !known.contains_key(name.split('.').next().unwrap_or(name)))
        .collect();
    if !unknown.is_empty() {
        findings.push(Finding {
            id: "unknown_variables",
            severity: "medium",
            title: format!("These variables have no value: {}.", unknown.join(", ")),
            fix: "Create the contact properties, or remove the variables.",
        });
    }
    let mut score = 100;
    let mut linted = Vec::new();
    for variant in variants {
        let email = match composer
            .render(sample("ada@example.com", variant), &url)
            .await
        {
            Ok(email) => email,
            Err(error) => {
                blocking.push(Finding {
                    id: "rendering_failed",
                    severity: "high",
                    title: error.message,
                    fix: "Correct the template.",
                });
                continue;
            }
        };
        let body = [email.html.as_deref(), email.text.as_deref()];
        if !body.into_iter().flatten().any(|part| part.contains(&url)) {
            findings.push(Finding {
                id: "missing_unsubscribe_link",
                severity: "medium",
                title: "The email has no visible unsubscribe link.".into(),
                fix: "Add a link to {{{RESEND_UNSUBSCRIBE_URL}}}.",
            });
        }
        let report = lint::check(&lint::Input {
            from: &sender,
            subject: &email.subject,
            html: email.html.as_deref(),
            text: email.text.as_deref(),
            headers: &headers,
            marketing: true,
            tracking_domain: None,
        });
        score = score.min(report.score);
        for finding in report.findings {
            let finding = serde_json::to_value(finding)?;
            if !linted.contains(&finding) {
                linted.push(finding);
            }
        }
    }
    Ok(Readiness {
        counts,
        score,
        blocking: blocking.into_iter().map(Finding::json).collect(),
        findings: findings
            .into_iter()
            .map(Finding::json)
            .chain(linted)
            .collect(),
    })
}

pub async fn check(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let rate = i64::from(broadcast.rate_per_second);
    let test_seconds = i64::from(broadcast.decide_after_seconds.unwrap_or_default());
    let readiness = examine(&app, &mut tx, &principal, broadcast).await?;
    let count = |reason: &str| readiness.counts.get(reason).copied().unwrap_or_default();
    let eligible = count("");
    let findings = [readiness.blocking.as_slice(), &readiness.findings].concat();
    Ok(Json(json!({
        "object": "broadcast_preflight",
        "ready": readiness.blocking.is_empty(),
        "audience": {
            "total": readiness.counts.values().sum::<i64>(),
            "eligible": eligible,
            "unsubscribed": count(UNSUBSCRIBED),
            "opted_out": count(OPTED_OUT),
            "suppressed": count(SUPPRESSED),
        },
        "estimated_seconds": (eligible + rate - 1) / rate + test_seconds,
        "score": readiness.score,
        "findings": findings,
    })))
}

async fn audience_counts(tx: &mut Tx, broadcast: &Broadcast) -> Result<HashMap<String, i64>> {
    audience::plan_for_many(tx).await?;
    let mut query = QueryBuilder::new(concat!(
        "select coalesce(reason, ''), count(*) from (select ",
        refusal!(),
        " as reason from broadcasts b cross join contacts where b.id = "
    ));
    query.push_bind(broadcast.id);
    query.push(" and contacts.deleted_at is null and ");
    audience::push(tx, &mut query, broadcast).await?;
    query.push(") audience group by 1");
    let mut counts: HashMap<String, i64> = query
        .build_query_as()
        .fetch_all(&mut **tx)
        .await?
        .into_iter()
        .collect();
    counts.remove(DELETED);
    Ok(counts)
}

async fn policy_findings(
    app: &App,
    tx: &mut Tx,
    principal: &Principal,
    eligible: i64,
    blocking: &mut Vec<Finding>,
    findings: &mut Vec<Finding>,
) -> Result<()> {
    let settings = EnvironmentSettings::load(app, tx, principal.tenant).await?;
    if settings.delivery_mode == DeliveryMode::Capture || app.config.mail_sandbox {
        findings.push(Finding {
            id: "captured",
            severity: "low",
            title: "This environment captures emails instead of delivering them.".into(),
            fix: "Change the delivery mode to `live` to reach real inboxes.",
        });
        return Ok(());
    }
    let policy = load_policy(tx, principal.tenant)
        .await?
        .filter(|policy| policy.state == "approved" && policy.marketing_enabled);
    let Some(policy) = policy else {
        blocking.push(Finding {
            id: "marketing_not_approved",
            severity: "high",
            title: "Marketing email is not approved for this organization.".into(),
            fix: "Ask the operator of this server for approval.",
        });
        return Ok(());
    };
    let left =
        (i64::from(policy.daily_limit) - recipients_used(tx, principal.tenant).await?).max(0);
    if eligible > left {
        findings.push(Finding {
            id: "daily_limit",
            severity: "medium",
            title: format!(
                "The daily limit leaves room for {left} of {eligible} emails. The broadcast pauses and continues when there is room."
            ),
            fix: "Send to a smaller segment or ask for a higher limit.",
        });
    }
    Ok(())
}

fn used_variables(broadcast: &Broadcast) -> Result<BTreeSet<String>> {
    let mut sources = vec![
        Some(broadcast.subject.as_str()),
        broadcast.html(),
        broadcast.text_body.as_deref(),
        broadcast.preview_text.as_deref(),
    ];
    for variant in broadcast.variants.iter() {
        sources.extend([
            Some(variant.subject.as_str()),
            variant.html.as_deref(),
            variant.text.as_deref(),
        ]);
    }
    let mut used = BTreeSet::new();
    for source in sources.into_iter().flatten() {
        used.extend(variables_in("content", source)?);
    }
    Ok(used)
}

use crate::{
    checks,
    contacts::Contact,
    email,
    engine::Engine,
    failure::Failure,
    graph::Branch,
    run::{self, Claim, Context, Outcome, Record, Run},
    step::{EmailConfig, Step},
};
use flare_core::{
    App, Principal, Tenant,
    auth::{Actor, Role},
    db::Tx,
};
use flare_delivery::{Campaign, Submission, policy::lock_policy};
use serde_json::{Value, json};
use uuid::Uuid;

pub enum Plan {
    Settle(Outcome),
    Send {
        request: Value,
        campaign: Campaign,
        output: Value,
    },
}

pub fn principal(tenant: Tenant) -> Principal {
    Principal {
        tenant,
        actor: Actor::Session {
            user_id: Uuid::nil(),
            session_id: Uuid::nil(),
        },
        role: Role::Owner,
        sending_only: false,
        domain_id: None,
        can_manage_keys: false,
        allow_publish: false,
        production: false,
    }
}

async fn refusal(
    tx: &mut Tx,
    contact: &Contact,
    topic_id: Option<Uuid>,
) -> Result<Option<&'static str>, Failure> {
    if contact.unsubscribed {
        return Ok(Some("unsubscribed"));
    }
    if let Some(topic_id) = topic_id {
        let subscribed: Option<bool> = sqlx::query_scalar(
            "select coalesce(p.enabled, t.default_opt_in) from audience_topics t
             left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = $2
             where t.id = $1",
        )
        .bind(topic_id)
        .bind(contact.id)
        .fetch_optional(&mut **tx)
        .await?;
        match subscribed {
            Some(true) => {}
            Some(false) => return Ok(Some("topic_unsubscribed")),
            None => {
                return Err(Failure::fatal(
                    "topic_not_found",
                    "The topic no longer exists.",
                ));
            }
        }
    }
    let suppressed: bool =
        sqlx::query_scalar("select exists(select 1 from suppressions where address = $1)")
            .bind(&contact.email)
            .fetch_one(&mut **tx)
            .await?;
    Ok(suppressed.then_some("suppressed"))
}

pub async fn plan(
    app: &App,
    tx: &mut Tx,
    run: &Run,
    config: &EmailConfig,
    context: &Context,
) -> Result<Plan, Failure> {
    let contact = &context.contact;
    if let Some(reason) = refusal(tx, contact, config.topic_id).await? {
        return Ok(Plan::Settle(Outcome::skipped_step(reason)));
    }
    let quiet = run.settings.quiet_hours.as_ref();
    if let Some(until) = quiet.and_then(|quiet| quiet.ends_at(run.now)) {
        return Ok(Plan::Settle(Outcome::Wait {
            until,
            waiting_for: None,
        }));
    }
    let template = checks::load_template(tx, &config.template)
        .await?
        .ok_or_else(|| {
            Failure::fatal(
                "template_not_found",
                "The template is not published any more.",
            )
        })?;
    let links = email::Links::new(app, run.tenant, contact.id);
    let variables = email::variables(
        &template,
        config,
        contact,
        &context.fallbacks,
        &context.scope,
        &links.page,
    )?;
    let mut headers = json!({});
    if template.links_to_preferences() {
        headers = json!({
            "List-Unsubscribe": format!("<{}>", links.one_click),
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        });
    }
    let mut request = json!({
        "from": email::sender(config, &template),
        "to": [contact.email],
        "headers": headers,
        "tags": [{"name": "automation", "value": run.automation_id}],
        "template": {"id": template.id, "version": template.version, "variables": variables},
    });
    for (field, value) in [
        ("subject", json!(email::subject(config, &variables)?)),
        ("reply_to", email::reply_to(config, &template)),
        ("topic_id", json!(config.topic_id)),
        ("traffic_class", json!(config.traffic_class)),
    ] {
        if !value.is_null() {
            request[field] = value;
        }
    }
    Ok(Plan::Send {
        request,
        campaign: Campaign {
            broadcast_id: None,
            automation_run_id: Some(run.id),
            contact_id: contact.id,
            topic_id: config.topic_id,
        },
        output: json!({
            "to": contact.email,
            "template": {"id": template.id, "version": template.version, "variables": config.template.variables},
        }),
    })
}

impl Engine {
    pub async fn deliver(
        &self,
        claim: &Claim,
        step: &Step,
        request: Value,
        campaign: Campaign,
        mut output: Value,
    ) -> Result<bool, Failure> {
        let app = &self.app;
        let principal = principal(claim.tenant);
        let submission = Submission {
            campaign: Some(campaign),
            ..Submission::default()
        };
        let prepared = flare_delivery::prepare(app, &principal, vec![request], submission)
            .await
            .map_err(Failure::of_sending)?;
        let mut tx = app.tenant(claim.tenant).await?;
        lock_policy(&mut tx, claim.tenant).await?;
        let Some(run) = run::lock_step(&mut tx, claim, step).await? else {
            return Ok(true);
        };
        let outcome = flare_delivery::commit(app, &mut tx, &principal, prepared)
            .await
            .map_err(Failure::of_sending)?;
        let id = outcome
            .data
            .first()
            .map(|accepted| accepted.id)
            .ok_or_else(|| Failure::retry("internal_error", "The email was not accepted."))?;
        output["email_id"] = json!(id);
        let record = Record {
            output: Some(output),
            message_id: Some(id),
            ..Record::default()
        };
        let more = run::settle(&mut tx, &run, step, Outcome::Done(Branch::Default, record)).await?;
        tx.commit().await?;
        app.mail_ready.notify_waiters();
        app.events_ready.notify_waiters();
        Ok(more)
    }
}

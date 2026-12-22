use crate::{
    checks,
    contacts::{self, Contact},
    failure::Failure,
    graph::Branch,
    run::{Context, Outcome, Record, Run},
    schema::FieldType,
    scope::Scope,
    step::{
        ContactConfig, SegmentConfig, Skip, SkipConfig, Step, Subscription, TopicConfig, WaitConfig,
    },
};
use chrono::{DateTime, TimeDelta, Utc};
use flare_core::{
    consent::{self, Source},
    db::{Tx, advisory_lock},
    outbox,
};
use futures::TryStreamExt;
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use uuid::Uuid;

const MAX_MATCHES: i64 = 1000;
const MAX_TEXT: usize = 4000;

#[derive(sqlx::FromRow)]
struct Wait {
    started_at: DateTime<Utc>,
    wake_at: DateTime<Utc>,
}

async fn current_wait(tx: &mut Tx, run: &Run, step: &Step) -> sqlx::Result<Option<Wait>> {
    sqlx::query_as(
        "select started_at, wake_at from automation_steps
         where run_id = $1 and step_id = $2 and status in ('waiting', 'failed') and wake_at is not null",
    )
    .bind(run.id)
    .bind(&step.key)
    .fetch_optional(&mut **tx)
    .await
}

pub async fn delay(tx: &mut Tx, run: &Run, step: &Step, seconds: i64) -> Result<Outcome, Failure> {
    Ok(match current_wait(tx, run, step).await? {
        Some(wait) if wait.wake_at <= run.now => Outcome::done(None),
        Some(wait) => Outcome::Wait {
            until: wait.wake_at,
            waiting_for: None,
        },
        None => Outcome::Wait {
            until: run.now + TimeDelta::seconds(seconds),
            waiting_for: None,
        },
    })
}

pub async fn wait_for_event(
    tx: &mut Tx,
    run: &Run,
    step: &Step,
    config: &WaitConfig,
    context: &Context,
) -> Result<Outcome, Failure> {
    let waiting = |until| Outcome::Wait {
        until,
        waiting_for: Some(config.event_name.clone()),
    };
    let Some(wait) = current_wait(tx, run, step).await? else {
        return Ok(waiting(
            run.now + TimeDelta::seconds(config.timeout_seconds()),
        ));
    };
    let mut matched = None;
    let mut arrived = sqlx::query_as::<_, (Uuid, Value)>(
        "select id, data from automation_events
         where contact_id = $1 and name = $2 and created_at >= $3 and created_at <= $4 and id <> $5
         order by created_at, id limit $6",
    )
    .bind(run.contact_id)
    .bind(&config.event_name)
    .bind(wait.started_at)
    .bind(wait.wake_at)
    .bind(run.event_id)
    .bind(MAX_MATCHES)
    .fetch(&mut **tx);
    let mut incoming = Scope {
        contact: context.scope.contact.clone(),
        ..Scope::default()
    };
    while let Some((id, data)) = arrived.try_next().await? {
        incoming.event = data;
        let accepted = config
            .filter_rule
            .as_ref()
            .is_none_or(|rule| rule.matches(&incoming, &context.scope));
        if accepted {
            matched = Some(id);
            break;
        }
        tokio::task::yield_now().await;
    }
    Ok(match matched {
        Some(id) => Outcome::Done(
            Branch::EventReceived,
            Record {
                output: Some(json!({"event_name": config.event_name, "received": true})),
                matched_event_id: Some(id),
                ..Record::default()
            },
        ),
        None if wait.wake_at <= run.now => Outcome::Done(
            Branch::Timeout,
            Record {
                output: Some(json!({"event_name": config.event_name, "received": false})),
                ..Record::default()
            },
        ),
        None => waiting(wait.wake_at),
    })
}

pub async fn skip_repeats(
    tx: &mut Tx,
    run: &Run,
    step: &Step,
    config: &SkipConfig,
) -> Result<Outcome, Failure> {
    advisory_lock(
        tx,
        &format!("{}/{}/skip-repeats", run.automation_id, run.contact_id),
    )
    .await?;
    let window = match config.skip {
        Skip::Always => None,
        Skip::For => config.duration.as_deref().and_then(crate::duration::parse),
    };
    let blocking: Option<Uuid> = sqlx::query_scalar(
        "select r.id from automation_steps s join automation_runs r on r.id = s.run_id
         where r.automation_id = $1 and r.contact_id = $2 and r.id <> $3 and s.step_id = $4 and s.status = 'completed'
            and ($5::bigint is null or s.finished_at > clock_timestamp() - $5 * interval '1 second')
            and (r.status <> 'failed' or exists(select 1 from messages m where m.automation_run_id = r.id))
         order by s.finished_at desc limit 1",
    )
    .bind(run.automation_id)
    .bind(run.contact_id)
    .bind(run.id)
    .bind(&step.key)
    .bind(window)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(match blocking {
        None => Outcome::done(None),
        Some(id) => Outcome::Skip {
            reason: "skip_repeats",
            output: Some(json!({
                "skipped": true, "reason": "skip_repeats", "blocking_run_id": id, "contact_id": run.contact_id,
            })),
        },
    })
}

pub async fn add_to_segment(
    tx: &mut Tx,
    run: &Run,
    config: &SegmentConfig,
) -> Result<Outcome, Failure> {
    let known: bool =
        sqlx::query_scalar("select exists(select 1 from contact_lists where id = $1)")
            .bind(config.segment_id)
            .fetch_one(&mut **tx)
            .await?;
    if !known {
        return Err(Failure::fatal(
            "segment_not_found",
            "The segment no longer exists.",
        ));
    }
    let added = sqlx::query(
        "insert into contact_list_members(org_id, environment_id, list_id, contact_id) values ($1, $2, $3, $4)
         on conflict do nothing",
    )
    .bind(run.tenant.org_id)
    .bind(run.tenant.environment_id)
    .bind(config.segment_id)
    .bind(run.contact_id)
    .execute(&mut **tx)
    .await?;
    Ok(Outcome::done(Some(json!({
        "contact_id": run.contact_id,
        "segment_id": config.segment_id,
        "added": added.rows_affected() > 0,
    }))))
}

pub async fn topic_update(
    tx: &mut Tx,
    run: &Run,
    config: &TopicConfig,
    context: &Context,
) -> Result<Outcome, Failure> {
    let enabled = config.subscription == Subscription::OptIn;
    let current: Option<bool> = sqlx::query_scalar(
        "select coalesce(p.enabled, t.default_opt_in) from audience_topics t
         left join contact_topic_preferences p on p.topic_id = t.id and p.contact_id = $2
         where t.id = $1",
    )
    .bind(config.topic_id)
    .bind(run.contact_id)
    .fetch_optional(&mut **tx)
    .await?;
    let current =
        current.ok_or_else(|| Failure::fatal("topic_not_found", "The topic no longer exists."))?;
    sqlx::query(
        "insert into contact_topic_preferences(org_id, environment_id, contact_id, topic_id, enabled)
         values ($1, $2, $3, $4, $5)
         on conflict (org_id, environment_id, contact_id, topic_id) do update set enabled = excluded.enabled",
    )
    .bind(run.tenant.org_id)
    .bind(run.tenant.environment_id)
    .bind(run.contact_id)
    .bind(config.topic_id)
    .bind(enabled)
    .execute(&mut **tx)
    .await?;
    if current != enabled {
        outbox::emit(
            tx,
            run.tenant,
            "contact.topics.updated",
            json!({
                "id": run.contact_id,
                "email": context.contact.email,
                "topics": [{"id": config.topic_id, "subscription": config.subscription}],
                "automation_run_id": run.id,
            }),
        )
        .await?;
    }
    Ok(Outcome::done(Some(json!({
        "contact_id": run.contact_id,
        "topic_id": config.topic_id,
        "subscription": config.subscription,
        "changed": current != enabled,
    }))))
}

#[derive(Debug, Default, PartialEq)]
pub struct Changes {
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub unsubscribed: Option<bool>,
    pub properties: Map<String, Value>,
    pub missing: Vec<String>,
}

impl Changes {
    pub fn resolve(
        config: &ContactConfig,
        types: &HashMap<String, FieldType>,
        scope: &Scope,
    ) -> Result<Self, Failure> {
        let mut changes = Self::default();
        let mut read = |name: &str, kind: FieldType, value: &Option<Value>| {
            let Some(value) = value else {
                return Ok(None);
            };
            let Some(found) = scope.resolve(value) else {
                changes.missing.push(name.to_owned());
                return Ok(None);
            };
            let invalid = |problem: String| {
                Failure::fatal(
                    "invalid_contact_value",
                    format!("The value for \"{name}\" {problem}."),
                )
            };
            let found = kind
                .coerce(found)
                .ok_or_else(|| invalid("has the wrong type".into()))?;
            if found
                .as_str()
                .is_some_and(|text| text.chars().count() > MAX_TEXT)
            {
                return Err(invalid(format!("has more than {MAX_TEXT} characters")));
            }
            Ok(Some(found))
        };
        let text = |value: Value| value.as_str().unwrap_or_default().to_owned();
        let first_name = read("first_name", FieldType::String, &config.first_name)?.map(text);
        let last_name = read("last_name", FieldType::String, &config.last_name)?.map(text);
        let unsubscribed = read("unsubscribed", FieldType::Boolean, &config.unsubscribed)?
            .and_then(|value| value.as_bool());
        let mut properties = Map::new();
        for (name, value) in &config.properties {
            let kind = types.get(name).ok_or_else(|| {
                Failure::fatal(
                    "property_not_found",
                    format!("The contact property \"{name}\" no longer exists."),
                )
            })?;
            let found = read(name, *kind, &Some(value.clone()))?;
            properties.extend(found.map(|value| (name.clone(), value)));
        }
        Ok(Self {
            first_name,
            last_name,
            unsubscribed,
            properties,
            ..changes
        })
    }

    pub fn fields(&self, contact: &Contact) -> Vec<&str> {
        let mut changed = Vec::new();
        for (name, new, old) in [
            ("first_name", &self.first_name, &contact.first_name),
            ("last_name", &self.last_name, &contact.last_name),
        ] {
            if new.as_ref().is_some_and(|new| new != old) {
                changed.push(name);
            }
        }
        if self
            .unsubscribed
            .is_some_and(|new| new != contact.unsubscribed)
        {
            changed.push("unsubscribed");
        }
        changed.extend(
            self.properties
                .iter()
                .filter(|(name, value)| {
                    contact.properties.get(name).unwrap_or(&Value::Null) != *value
                })
                .map(|(name, _)| name.as_str()),
        );
        changed
    }
}

pub async fn contact_update(
    tx: &mut Tx,
    run: &Run,
    config: &ContactConfig,
    context: &Context,
) -> Result<Outcome, Failure> {
    let changes = Changes::resolve(config, &checks::property_types(tx).await?, &context.scope)?;
    let contact = contacts::load_for_update(tx, run.contact_id)
        .await?
        .ok_or_else(|| Failure::fatal("contact_not_found", "The contact no longer exists."))?;
    let changed = changes.fields(&contact);
    if !changed.is_empty() {
        consent::given_by(tx, Source::Automation).await?;
        sqlx::query(
            "update contacts set first_name = coalesce($2, first_name), last_name = coalesce($3, last_name),
                unsubscribed = coalesce($4, unsubscribed), properties = jsonb_strip_nulls(properties || $5), updated_at = now() where id = $1",
        )
        .bind(run.contact_id)
        .bind(&changes.first_name)
        .bind(&changes.last_name)
        .bind(changes.unsubscribed)
        .bind(Value::Object(changes.properties.clone()))
        .execute(&mut **tx)
        .await?;
        contacts::emit(
            tx,
            run.tenant,
            "contact.updated",
            run.contact_id,
            Some(run.id),
        )
        .await?;
    }
    Ok(Outcome::done(Some(json!({
        "contact_id": run.contact_id,
        "changed": changed,
        "missing": changes.missing,
    }))))
}

pub async fn contact_delete(tx: &mut Tx, run: &Run) -> Result<Outcome, Failure> {
    sqlx::query("update contacts set deleted_at = now(), updated_at = now() where id = $1")
        .bind(run.contact_id)
        .execute(&mut **tx)
        .await?;
    contacts::emit(
        tx,
        run.tenant,
        "contact.deleted",
        run.contact_id,
        Some(run.id),
    )
    .await?;
    Ok(Outcome::done(Some(json!({"contact_id": run.contact_id}))))
}

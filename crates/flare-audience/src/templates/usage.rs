use super::{Template, find};
use axum::{
    Json,
    extract::{Path, State},
};
use flare_core::{ApiError, App, Principal, Result, db::Tx};
use serde::Serialize;
use serde_json::{Value, json};
use uuid::Uuid;

const NAMED: usize = 5;

const CAMPAIGNS: &str = "select id::text, name, template_version as version, status in ('scheduled', 'sending') as active,
        case when status in ('scheduled', 'sending') and error is not null then 'waiting'
            when status = 'sending' or status = 'scheduled' and coalesce(scheduled_at <= now(), true) then 'queued'
            else status end as status
     from broadcasts where template_id = ($1 ->> 'id')::uuid
     order by active desc, created_at desc, broadcasts.id limit 100";

const AUTOMATIONS: &str = "select id::text, name, used.version, enabled or draining as active,
        case when enabled then 'enabled'
            when draining and exists(select 1 from automation_runs r
                where r.automation_id = automations.id and r.status in ('queued', 'waiting')) then 'draining'
            else 'disabled' end as status
     from automations cross join lateral (
        select distinct (version #>> '{}')::int as version
        from jsonb_path_query(definition, '$.steps[*] ? (@.template_id == $id).template_version', $1) version
        union
        select null where not jsonb_path_exists(definition, '$.steps[*] ? (@.template_id == $id)', $1)
            and jsonb_path_exists(graph, '$.**.template.id ? (@ == $id || @ == $alias)', $1)
     ) used
     order by active desc, created_at desc, automations.id, used.version limit 100";

const WORKFLOWS: &str = "select identifier as id, coalesce(definition ->> 'name', identifier) as name, used.version, used.active,
        case when used.active then 'active' else 'inactive' end as status
     from workflows cross join lateral (
        select distinct (step #>> '{controlValues,templateVersion}')::int as version,
            coalesce((definition ->> 'active')::boolean, true) as active
        from jsonb_path_query(coalesce(source_definition, definition), '$.steps[*] ? (@.controlValues.templateId == $id)', $1) step
     ) used
     order by used.active desc, created_at desc, workflows.id, used.version limit 100";

const RESULTS: &str = "with emails as (
        select id from messages
        where template_id = $1::uuid and created_at > now() - interval '30 days' and not sandbox
        union
        select m.id from broadcasts b join messages m on m.broadcast_id = b.id
        where b.template_id = $1 and m.created_at > now() - interval '30 days' and not m.sandbox
        union
        select m.id from workflows w
        cross join lateral jsonb_path_query(coalesce(w.source_definition, w.definition),
            '$.steps[*] ? (@.controlValues.templateId == $id)', jsonb_build_object('id', $1::uuid)) step
        join workflow_executions e on e.workflow_id = w.identifier and e.created_at > now() - interval '60 days'
        join workflow_execution_steps s on s.execution_id = e.id and s.step_id = step ->> 'stepId'
        join messages m on m.id = s.message_id
        where m.created_at > now() - interval '30 days' and not m.sandbox
     )
     select count(r.sent_at) as sent, count(r.delivered_at) as delivered, count(r.opened_at) as opened, count(r.clicked_at) as clicked
     from emails join message_recipients r on r.message_id = emails.id";

#[derive(Serialize, sqlx::FromRow)]
struct Use {
    id: String,
    name: String,
    status: String,
    version: Option<i32>,
    #[serde(skip)]
    active: bool,
}

#[derive(Serialize)]
pub struct Uses {
    campaigns: Vec<Use>,
    automations: Vec<Use>,
    workflows: Vec<Use>,
}

impl Uses {
    pub async fn load(tx: &mut Tx, id: Uuid, identifier: &str) -> Result<Self> {
        let wanted = json!({"id": id, "alias": identifier});
        let mut found = Vec::with_capacity(3);
        for query in [CAMPAIGNS, AUTOMATIONS, WORKFLOWS] {
            found.push(
                sqlx::query_as(query)
                    .bind(&wanted)
                    .fetch_all(&mut **tx)
                    .await?,
            );
        }
        let mut next = || found.pop().unwrap_or_default();
        let (workflows, automations, campaigns) = (next(), next(), next());
        Ok(Self {
            campaigns,
            automations,
            workflows,
        })
    }

    pub fn is_empty(&self) -> bool {
        self.campaigns.is_empty() && self.automations.is_empty() && self.workflows.is_empty()
    }

    pub async fn require_none_active(tx: &mut Tx, template: &Template) -> Result<()> {
        let uses = Self::load(tx, template.id, &template.identifier).await?;
        let mut names: Vec<String> = [
            ("campaign", uses.campaigns),
            ("automation", uses.automations),
            ("workflow", uses.workflows),
        ]
        .into_iter()
        .flat_map(|(kind, uses)| {
            uses.into_iter()
                .filter(|used| used.active)
                .map(move |used| format!("the {kind} `{}`", used.name))
        })
        .collect();
        names.dedup();
        if names.is_empty() {
            return Ok(());
        }
        names.truncate(NAMED);
        Err(ApiError::conflict(
            "resource_in_use",
            format!("This template is used by {}.", names.join(", ")),
        )
        .hint("Cancel the campaign, or turn the automation or workflow off or give it another template, then delete the template."))
    }
}

#[derive(Serialize, sqlx::FromRow)]
struct Results {
    sent: i64,
    delivered: i64,
    opened: i64,
    clicked: i64,
}

pub async fn usage(
    State(app): State<App>,
    principal: Principal,
    Path(template): Path<String>,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let template = find(&mut tx, &template).await?;
    let uses = Uses::load(&mut tx, template.id, &template.identifier).await?;
    let results = last_month(&mut tx, template.id).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "object": "template_usage",
        "id": template.id,
        "campaigns": uses.campaigns,
        "automations": uses.automations,
        "workflows": uses.workflows,
        "last_30_days": results,
    })))
}

async fn last_month(tx: &mut Tx, template: Uuid) -> Result<Results> {
    Ok(sqlx::query_as(RESULTS)
        .bind(template)
        .fetch_one(&mut **tx)
        .await?)
}

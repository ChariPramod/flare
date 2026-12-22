use super::{
    kind::Kind,
    relation::{Object, Relation},
};

const STEPS: &str = "coalesce(workflows.source_definition, workflows.definition)";

pub fn workflow(object: &Object) -> Vec<Relation> {
    let steps = |path: &str| {
        format!(
            "(select jsonb_path_query({STEPS}, '$.steps[*].{path}') #>> '{{}}' from workflows where workflows.id = :key)"
        )
    };
    let runs = |when: &str| {
        Relation::counted(
            Kind::WorkflowRun,
            format!("workflow_executions.workflow_id = :id{when}"),
        )
        .inside(&object.id)
        .filter("view", "people")
        .filter("workflow", &object.id)
    };
    vec![
        runs(""),
        runs(" and workflow_executions.status = 'failed'")
            .filter("status", "failed")
            .status("failed")
            .rare(),
        Relation::counted(
            Kind::Subscriber,
            "exists (select 1 from workflow_executions e where e.org_id = subscribers.org_id
                and e.environment_id = subscribers.environment_id and e.subscriber_id = subscribers.subscriber_id
                and e.workflow_id = :id)",
        )
        .filter("workflow", &object.id),
        Relation::named(
            Kind::Layout,
            format!("layouts.identifier in {}", steps("controlValues.layoutIdentifier")),
        )
        .at_most_five(),
        Relation::named(
            Kind::Template,
            format!("email_templates.id::text in {}", steps("controlValues.templateId")),
        )
        .at_most_five()
        .rare(),
        Relation::named(
            Kind::Integration,
            format!("integrations.active and integrations.channel in {}", steps("type")),
        )
        .at_most_five(),
        Relation::named(Kind::Translation, "translations.workflow_identifier = :id")
            .filter("workflow", &object.id),
    ]
}

pub fn subscriber(object: &Object) -> Vec<Relation> {
    let mut relations = vec![
        Relation::counted(
            Kind::WorkflowRun,
            "workflow_executions.subscriber_id = :id",
        )
        .filter("view", "people")
        .filter("subscriber", &object.id),
        Relation::named(
            Kind::Topic,
            "topics.id in (select s.topic_id from topic_subscriptions s where s.subscriber_id = :id)",
        )
        .at_most_five(),
        Relation::named(Kind::Contact, "contacts.email = :address"),
    ];
    if let Some(address) = &object.address {
        relations.push(
            Relation::counted(
                Kind::Email,
                "messages.id in (select r.message_id from message_recipients r where r.address = :address)",
            )
            .filter("to", address),
        );
    }
    relations
}

pub fn topic(object: &Object) -> Vec<Relation> {
    vec![
        Relation::counted(
            Kind::Subscriber,
            "subscribers.subscriber_id in (select s.subscriber_id from topic_subscriptions s where s.topic_id = :key)",
        )
        .filter("topic", &object.id),
        Relation::counted(
            Kind::WorkflowRun,
            "exists (select 1 from workflow_runs r where r.id = workflow_executions.run_id and r.topics <> '{}'
                and :id = any(r.topics))",
        )
        .filter("view", "people")
        .filter("topic", &object.id),
    ]
}

pub fn layout() -> Vec<Relation> {
    vec![
        Relation::named(
            Kind::Workflow,
            format!(
                "jsonb_path_exists({STEPS}, '$.steps[*].controlValues.layoutIdentifier ? (@ == $id)', jsonb_build_object('id', :id))"
            ),
        )
        .at_most_five(),
    ]
}

pub fn integration(object: &Object) -> Vec<Relation> {
    let carried = |when: &str| {
        Relation::counted(
            Kind::WorkflowRun,
            format!(
                "workflow_executions.id in (select s.execution_id from workflow_execution_steps s
                    where s.org_id = workflow_executions.org_id and s.environment_id = workflow_executions.environment_id
                        and s.integration_id = :key){when}"
            ),
        )
        .filter("view", "people")
        .filter("integration", object.address.as_deref().unwrap_or_default())
    };
    vec![
        Relation::named(
            Kind::Workflow,
            format!(
                "exists (select 1 from integrations i where i.id = :key and i.active
                    and jsonb_path_exists({STEPS}, '$.steps[*].type ? (@ == $channel)', jsonb_build_object('channel', i.channel)))"
            ),
        )
        .at_most_five(),
        carried(""),
        carried(" and workflow_executions.status = 'failed'")
            .filter("status", "failed")
            .status("failed")
            .rare(),
    ]
}

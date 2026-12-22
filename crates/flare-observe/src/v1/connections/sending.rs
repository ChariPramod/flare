use super::{
    kind::Kind,
    relation::{Object, Relation},
};
use flare_delivery::related;

pub fn email(object: &Object) -> Vec<Relation> {
    let sent = |column: &str| format!("= (select m.{column} from messages m where m.id = :key)");
    let addresses = "(select r.address from message_recipients r where r.message_id = :key)";
    vec![
        Relation::named(Kind::Domain, format!("domains.id {}", sent("domain_id"))),
        Relation::named(Kind::ApiKey, format!("api_keys.id {}", sent("submitting_key_id"))),
        Relation::named(
            Kind::Template,
            format!("email_templates.id {}", sent("template_id")),
        ),
        Relation::named(Kind::Broadcast, format!("broadcasts.id {}", sent("broadcast_id"))).rare(),
        Relation::named(
            Kind::Automation,
            format!(
                "automations.id = (select r.automation_id from automation_runs r where r.id {})",
                sent("automation_run_id")
            ),
        )
        .rare(),
        Relation::named(
            Kind::AutomationRun,
            format!("automation_runs.id {}", sent("automation_run_id")),
        )
        .rare(),
        Relation::named(
            Kind::WorkflowRun,
            "workflow_executions.id in (select s.execution_id from workflow_execution_steps s where s.message_id = :key)",
        )
        .rare(),
        Relation::named(Kind::Contact, format!("contacts.email in {addresses}")).at_most_five(),
        Relation::named(
            Kind::Log,
            "request_logs.id = (select m.request_id::uuid from messages m where m.id = :key and m.request_id ~ '^[0-9a-fA-F-]{36}$')",
        ),
        Relation::named(Kind::WebhookDelivery, "webhook_deliveries.event_id in :events").filter("email_id", &object.id),
        Relation::named(Kind::Suppression, format!("suppressions.address in {addresses}")).at_most_five().rare(),
        Relation::named(
            Kind::InboxThread,
            "inbox_threads.id in (select e.thread_id from inbox_emails e join inboxes i on i.id = e.inbox_id where e.id = :key)",
        )
        .rare(),
        Relation::named(Kind::DeadLetter, "messages.id = :key and messages.status = 'failed'").rare(),
    ]
}

pub fn domain(object: &Object) -> Vec<Relation> {
    vec![
        Relation::counted(Kind::Email, "messages.domain_id = :key").filter("domain_id", &object.id),
        Relation::named(
            Kind::ApiKey,
            "api_keys.domain_id = :key and api_keys.revoked_at is null",
        )
        .filter("domain_id", &object.id),
        Relation::named(Kind::Webhook, ":key = any(webhook_endpoints.domain_ids)")
            .filter("domain_id", &object.id),
        Relation::named(Kind::Inbox, "inboxes.domain_id = :key").filter("domain_id", &object.id),
        Relation::named(Kind::ReceivingRule, "rules.domain_id = :key")
            .filter("domain_id", &object.id),
        Relation::counted(Kind::Inbound, "inbound_messages.domain_id = :key")
            .filter("domain_id", &object.id),
        Relation::counted(Kind::DmarcReport, "dmarc_reports.domain_id = :key").inside(&object.id),
    ]
}

pub fn api_key(object: &Object) -> Vec<Relation> {
    let failed = |class: &'static str, status: &'static str, range: &str| {
        Relation::counted(
            Kind::Log,
            format!("request_logs.key_id = :key and request_logs.status {range}"),
        )
        .filter("api_key_id", &object.id)
        .filter("status_class", class)
        .status(status)
        .rare()
    };
    vec![
        Relation::counted(Kind::Log, "request_logs.key_id = :key").filter("api_key_id", &object.id),
        failed("4", "4xx", "between 400 and 499"),
        failed("5", "5xx", "between 500 and 599"),
        Relation::counted(Kind::Email, "messages.submitting_key_id = :key")
            .filter("api_key_id", &object.id),
        Relation::named(
            Kind::Domain,
            "domains.id = (select k.domain_id from api_keys k where k.id = :key)",
        ),
    ]
}

pub fn suppression(object: &Object) -> Vec<Relation> {
    let sent = "select r.message_id from message_recipients r where r.address = :address";
    vec![
        Relation::named(Kind::Contact, "contacts.email = :address"),
        Relation::counted(Kind::Email, format!("messages.id in ({sent})"))
            .filter("to", object.address.clone().unwrap_or_default()),
        Relation::named(
            Kind::Broadcast,
            format!(
                "broadcasts.id in (select m.broadcast_id from messages m where m.id in ({sent}))"
            ),
        )
        .at_most_five(),
    ]
}

pub fn log(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(
            Kind::ApiKey,
            "api_keys.id = (select l.key_id from request_logs l where l.id = :key)",
        ),
        Relation::named(Kind::Email, related::EMAILS_OF_LOG.replace("{}", ":key"))
            .filter("log_id", &object.id)
            .rare(),
    ]
}

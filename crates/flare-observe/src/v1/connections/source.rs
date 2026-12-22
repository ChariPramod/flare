use super::kind::Kind;

const EMAIL: &str = "case when messages.status in ('canceled', 'failed', 'suppressed', 'bounced', 'complained') then messages.status
    when coalesce(messages.last_event, messages.status) = 'held' or messages.status = 'held' then 'queued'
    else coalesce(messages.last_event, messages.status) end";
const CONTACT: &str = "case when contacts.unsubscribed then 'unsubscribed'
    when exists(select 1 from suppressions s where s.org_id = contacts.org_id and s.address = contacts.email) then 'blocked'
    else 'subscribed' end";
const API_KEY: &str = "case when expires_at <= least(revoked_at, now()) then 'expired'
    when revoked_at is not null then 'revoked' else 'active' end";
const TEMPLATE: &str = "case when current_version > 0 then 'published' else 'draft' end";
const BROADCAST: &str = "case when broadcasts.status in ('scheduled', 'sending') and broadcasts.error is not null then 'waiting'
    when broadcasts.status = 'sending' or broadcasts.status = 'scheduled' and coalesce(broadcasts.scheduled_at <= now(), true) then 'queued'
    else broadcasts.status end";
const AUTOMATION: &str = "case when enabled then 'enabled'
    when draining and exists(select 1 from automation_runs r
        where r.automation_id = automations.id and r.status in ('queued', 'waiting')) then 'draining'
    else 'disabled' end";
const WORKFLOW: &str = "case when coalesce((definition ->> 'active')::boolean, true) then 'active' else 'inactive' end";
const AUTOMATION_RUN: &str =
    "case when automation_runs.status in ('queued', 'waiting') then 'running'
    when automation_runs.status = 'canceled' then 'cancelled' else automation_runs.status end";
const WORKFLOW_RUN: &str = "case when workflow_executions.status in ('queued', 'waiting') then 'running'
    when workflow_executions.status = 'canceled' then 'cancelled' else workflow_executions.status end";
const SWITCH: &str = "case when enabled then 'enabled' else 'disabled' end";
const PERSON: &str = "coalesce(nullif(concat_ws(' ', nullif(profile ->> 'firstName', ''), nullif(profile ->> 'lastName', '')), ''),
    nullif(profile ->> 'email', ''), subscriber_id)";
const DELIVERIES: &str = "webhook_deliveries
    join event_outbox on event_outbox.id = webhook_deliveries.event_id
    join webhook_endpoints on webhook_endpoints.id = webhook_deliveries.endpoint_id";
const RUNS: &str =
    "automation_runs join automations on automations.id = automation_runs.automation_id";
const EXECUTIONS: &str = "workflow_executions left join workflows
    on workflows.identifier = workflow_executions.workflow_id";
const RULES: &str = "(select id, domain_id, recipient, enabled, created_at, null::uuid as webhook_id, null::uuid as inbox_id
        from forwarding_rules
    union all
    select id, domain_id, recipient, enabled, created_at, webhook_id, inbox_id from inbound_routes) rules
    join domains on domains.id = rules.domain_id";

struct Source {
    table: &'static str,
    from: &'static str,
    id: &'static str,
    parent: &'static str,
    name: &'static str,
    status: &'static str,
    at: &'static str,
    only: &'static str,
}

fn source(table: &'static str, name: &'static str, status: &'static str) -> Source {
    Source {
        table,
        from: table,
        id: "id",
        parent: "null",
        name,
        status,
        at: "created_at",
        only: "true",
    }
}

fn described(kind: Kind) -> Source {
    match kind {
        Kind::Email => source(
            "messages",
            "coalesce(subject, request ->> 'subject')",
            EMAIL,
        ),
        Kind::Contact => Source {
            only: "contacts.deleted_at is null",
            ..source("contacts", "contacts.email", CONTACT)
        },
        Kind::Domain => source("domains", "domains.name", "domains.status"),
        Kind::ApiKey => source("api_keys", "api_keys.name", API_KEY),
        Kind::Webhook => source(
            "webhook_endpoints",
            "coalesce(nullif(name, ''), url)",
            SWITCH,
        ),
        Kind::Template => Source {
            only: "not email_templates.archived and email_templates.identifier !~ '^campaign-[0-9a-f-]{36}$'",
            ..source("email_templates", "email_templates.name", TEMPLATE)
        },
        Kind::Broadcast => Source {
            at: "coalesce(broadcasts.started_at, broadcasts.scheduled_at, broadcasts.created_at)",
            ..source("broadcasts", "broadcasts.name", BROADCAST)
        },
        Kind::Automation => source("automations", "automations.name", AUTOMATION),
        Kind::Workflow => Source {
            id: "identifier",
            ..source(
                "workflows",
                "coalesce(nullif(definition ->> 'name', ''), identifier)",
                WORKFLOW,
            )
        },
        Kind::Subscriber => Source {
            id: "subscriber_id",
            ..source("subscribers", PERSON, "null")
        },
        Kind::Topic => Source {
            id: "key",
            ..source("topics", "topics.name", "null")
        },
        Kind::Layout => Source {
            id: "identifier",
            ..source("layouts", "layouts.name", "null")
        },
        Kind::Integration => source(
            "integrations",
            "integrations.name",
            "case when active then 'active' else 'inactive' end",
        ),
        Kind::Image => source("images", "images.name", "null"),
        Kind::Inbox => source("inboxes", "email_address", "null"),
        Kind::Inbound => source(
            "inbound_messages",
            "coalesce(nullif(subject, ''), mail_from)",
            "inbound_messages.status",
        ),
        Kind::Suppression => source("suppressions", "address", "reason"),
        Kind::Segment => source("audience_segments", "audience_segments.name", "null"),
        Kind::List => source("contact_lists", "contact_lists.name", "null"),
        Kind::AudienceTopic => source("audience_topics", "audience_topics.name", "null"),
        Kind::Log => source(
            "request_logs",
            "method || ' ' || path",
            "request_logs.status",
        ),
        Kind::WebhookDelivery => Source {
            from: DELIVERIES,
            parent: "webhook_deliveries.endpoint_id",
            ..source(
                "webhook_deliveries",
                "event_outbox.type || ' to ' || coalesce(nullif(webhook_endpoints.name, ''), webhook_endpoints.url)",
                "webhook_deliveries.status",
            )
        },
        Kind::AutomationRun => Source {
            from: RUNS,
            parent: "automation_runs.automation_id",
            ..source("automation_runs", "automations.name", AUTOMATION_RUN)
        },
        Kind::WorkflowRun => Source {
            from: EXECUTIONS,
            parent: "workflow_executions.workflow_id",
            ..source(
                "workflow_executions",
                "coalesce(nullif(workflows.definition ->> 'name', ''), workflow_executions.workflow_id)",
                WORKFLOW_RUN,
            )
        },
        Kind::InboxThread => Source {
            parent: "inbox_id",
            at: "last_activity_at",
            ..source("inbox_threads", "inbox_threads.subject", "folder")
        },
        Kind::DmarcReport => Source {
            parent: "domain_id",
            at: "ends_at",
            ..source("dmarc_reports", "reporter", "null")
        },
        Kind::Translation => Source {
            id: "locale",
            parent: "workflow_identifier",
            at: "updated_at",
            ..source("translations", "locale", "null")
        },
        Kind::ReceivingRule => Source {
            from: RULES,
            parent: "rules.domain_id",
            ..source(
                "rules",
                "coalesce(rules.recipient, '*@' || domains.name)",
                SWITCH,
            )
        },
        Kind::DeadLetter => source(
            "messages",
            "coalesce(messages.error, subject)",
            "messages.status",
        ),
        Kind::Person => source("users", "users.name", "null"),
    }
}

fn read(kind: Kind, first: &str) -> String {
    let Source {
        table,
        from,
        id,
        parent,
        name,
        status,
        at,
        only,
    } = described(kind);
    let at = match at.contains('(') {
        true => at.to_owned(),
        false => format!("{table}.{at}"),
    };
    format!(
        "select {first}({table}.{id})::text as id, ({parent})::text as parent_id, ({name})::text as name,
            ({status})::text as status, {at} as at from {from} where {only} and "
    )
}

pub fn rows(kind: Kind) -> String {
    read(kind, "")
}

pub fn object(kind: Kind) -> (String, String) {
    let key = format!("{}.id", described(kind).table);
    let address = match kind {
        Kind::Contact => "contacts.email",
        Kind::Inbox => "inboxes.email_address",
        Kind::Inbound => "lower(inbound_messages.sender_address)",
        Kind::Subscriber => "lower(nullif(subscribers.profile ->> 'email', ''))",
        Kind::Suppression => "suppressions.address",
        Kind::Integration => "integrations.identifier",
        _ => "null",
    };
    let first = format!("{key} as key, ({address})::text as address, ");
    (read(kind, &first), key)
}

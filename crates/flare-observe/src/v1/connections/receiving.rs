use super::{
    kind::Kind,
    relation::{Object, Relation},
};

const MATCHES: &str = "(rules.recipient is null or rules.recipient = m.rcpt_to
    or rules.recipient = regexp_replace(m.rcpt_to, '\\+[^@]*@', '@')
    or strpos(rules.recipient, '*') > 0 and m.rcpt_to like
        replace(replace(replace(replace(rules.recipient, '\\', '\\\\'), '%', '\\%'), '_', '\\_'), '*', '%'))";

pub fn inbox(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(
            Kind::Domain,
            "domains.id = (select i.domain_id from inboxes i where i.id = :key)",
        ),
        Relation::counted(Kind::InboxThread, "inbox_threads.inbox_id = :key").inside(&object.id),
        Relation::counted(Kind::Email, "messages.envelope_from = :address")
            .filter("from", object.address.clone().unwrap_or_default()),
        Relation::named(Kind::ReceivingRule, "rules.inbox_id = :key")
            .at_most_five()
            .rare(),
    ]
}

pub fn inbound(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(
            Kind::Domain,
            "domains.id = (select m.domain_id from inbound_messages m where m.id = :key)",
        ),
        Relation::named(
            Kind::InboxThread,
            "inbox_threads.id in (select e.thread_id from inbox_emails e join inboxes i on i.id = e.inbox_id where e.id = :key)",
        )
        .at_most_five(),
        Relation::named(
            Kind::ReceivingRule,
            format!(
                "rules.enabled and exists (select 1 from inbound_messages m
                    where m.id = :key and m.domain_id = rules.domain_id and {MATCHES})"
            ),
        )
        .at_most_five(),
        Relation::named(
            Kind::WebhookDelivery,
            "webhook_deliveries.event_id in :events",
        )
        .filter("email_id", &object.id),
        Relation::named(Kind::Contact, "contacts.email = :address"),
    ]
}

pub fn webhook(object: &Object) -> Vec<Relation> {
    vec![
        Relation::counted(
            Kind::WebhookDelivery,
            "webhook_deliveries.endpoint_id = :key",
        )
        .inside(&object.id),
        Relation::counted(
            Kind::WebhookDelivery,
            "webhook_deliveries.endpoint_id = :key and webhook_deliveries.status = 'failed'",
        )
        .inside(&object.id)
        .filter("status", "failed")
        .status("failed")
        .rare(),
        Relation::named(
            Kind::Domain,
            "domains.id = any(array(select unnest(w.domain_ids) from webhook_endpoints w where w.id = :key))",
        )
        .at_most_five(),
        Relation::named(Kind::ReceivingRule, "rules.webhook_id = :key").at_most_five(),
        Relation::counted(
            Kind::Log,
            "starts_with(request_logs.path, '/webhooks/' || :id)",
        )
        .filter("path", format!("/webhooks/{}*", object.id)),
    ]
}

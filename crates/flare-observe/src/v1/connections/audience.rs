use super::{
    kind::Kind,
    relation::{Object, Relation},
};
use flare_delivery::related;

const IMAGE_ADDRESS: &str = "'/i/' || (select i.token from images i where i.id = :key)";
const TOKENS: &str =
    "images.token in (select (regexp_matches(used.html, '/i/([A-Za-z0-9_-]+)', 'g'))[1] from (";

fn of(condition: &str) -> String {
    condition.replace("{}", ":key")
}

fn inside(condition: &str, table: &str, column: &str) -> String {
    let condition = condition.replace("{}", column);
    format!("exists (select 1 from {table} where {table}.id = :key and {condition})")
}

pub fn contact(object: &Object) -> Vec<Relation> {
    let address = object.address.as_deref().unwrap_or_default();
    vec![
        Relation::counted(Kind::Email, of(related::EMAILS_OF_CONTACT))
            .filter("contact_id", &object.id),
        Relation::named(Kind::Broadcast, of(related::BROADCASTS_OF_CONTACT))
            .filter("contact_id", &object.id),
        Relation::named(Kind::AutomationRun, "automation_runs.contact_id = :key")
            .filter("contact_id", &object.id),
        Relation::named(
            Kind::InboxThread,
            "inbox_threads.id in (select e.thread_id from inbox_emails e where e.participants @> array[:address])",
        )
        .filter("q", address)
        .rare(),
        Relation::named(Kind::Suppression, "suppressions.address = :address").rare(),
        Relation::named(
            Kind::Subscriber,
            "lower(subscribers.profile ->> 'email') = :address",
        )
        .filter("search", address),
        Relation::named(
            Kind::List,
            "contact_lists.id in (select m.list_id from contact_list_members m where m.contact_id = :key)",
        )
        .at_most_five(),
        Relation::named(
            Kind::AudienceTopic,
            "coalesce((select p.enabled from contact_topic_preferences p
                where p.contact_id = :key and p.topic_id = audience_topics.id), audience_topics.default_opt_in)",
        )
        .at_most_five(),
    ]
}

pub fn template(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(Kind::Broadcast, "broadcasts.template_id = :key")
            .filter("template_id", &object.id),
        Relation::named(Kind::Automation, of(related::AUTOMATIONS_OF_TEMPLATE))
            .filter("template_id", &object.id),
        Relation::named(
            Kind::Workflow,
            "jsonb_path_exists(coalesce(workflows.source_definition, workflows.definition),
                '$.steps[*] ? (@.controlValues.templateId == $id)', jsonb_build_object('id', :id))",
        )
        .at_most_five()
        .rare(),
        Relation::counted(Kind::Email, of(related::EMAILS_OF_TEMPLATE))
            .filter("template_id", &object.id),
        Relation::named(
            Kind::Image,
            format!(
                "{TOKENS}select v.html from template_versions v join email_templates t
                    on t.id = v.template_id and t.current_version = v.version where t.id = :key
                 union all select t.draft::text from email_templates t where t.id = :key) used)"
            ),
        )
        .at_most_five(),
    ]
}

pub fn broadcast(object: &Object) -> Vec<Relation> {
    let chosen =
        |column: &str| format!("= (select b.{column} from broadcasts b where b.id = :key)");
    vec![
        Relation::named(
            Kind::Template,
            format!("email_templates.id {}", chosen("template_id")),
        ),
        Relation::named(
            Kind::Segment,
            format!("audience_segments.id {}", chosen("segment_id")),
        ),
        Relation::named(Kind::List, format!("contact_lists.id {}", chosen("list_id"))),
        Relation::named(
            Kind::AudienceTopic,
            format!("audience_topics.id {}", chosen("topic_id")),
        ),
        Relation::named(
            Kind::Domain,
            "domains.name = (select lower(substring(b.sender from '@([^@<>]+)>?\\s*$')) from broadcasts b where b.id = :key)",
        ),
        Relation::counted(Kind::Email, "messages.broadcast_id = :key")
            .filter("broadcast_id", &object.id),
        Relation::counted(Kind::Contact, of(related::CONTACTS_OF_BROADCAST))
            .filter("broadcast_id", &object.id),
        Relation::named(
            Kind::Broadcast,
            format!("(broadcasts.follow_up_of = :key or broadcasts.id {})", chosen("follow_up_of")),
        )
        .at_most_five()
        .rare(),
        Relation::named(
            Kind::Image,
            format!(
                "{TOKENS}select v.html from template_versions v join broadcasts b
                    on b.template_id = v.template_id and b.template_version = v.version where b.id = :key
                 union all select b.variants::text from broadcasts b where b.id = :key) used)"
            ),
        )
        .at_most_five()
        .rare(),
    ]
}

pub fn automation(object: &Object) -> Vec<Relation> {
    vec![
        Relation::counted(Kind::AutomationRun, "automation_runs.automation_id = :key")
            .inside(&object.id),
        Relation::counted(
            Kind::AutomationRun,
            "automation_runs.automation_id = :key and automation_runs.status = 'failed'",
        )
        .inside(&object.id)
        .filter("status", "failed")
        .status("failed")
        .rare(),
        Relation::named(
            Kind::Template,
            inside(
                related::AUTOMATIONS_OF_TEMPLATE,
                "automations",
                "email_templates.id",
            ),
        )
        .at_most_five(),
        Relation::counted(Kind::Email, of(related::EMAILS_OF_AUTOMATION))
            .filter("automation_id", &object.id),
        Relation::named(
            Kind::List,
            inside(
                related::AUTOMATIONS_OF_LIST,
                "automations",
                "contact_lists.id",
            ),
        )
        .at_most_five(),
        Relation::named(
            Kind::AudienceTopic,
            inside(
                related::AUTOMATIONS_OF_TOPIC,
                "automations",
                "audience_topics.id",
            ),
        )
        .at_most_five()
        .rare(),
    ]
}

pub fn image() -> Vec<Relation> {
    let used = |html: &str| format!("strpos({html}, {IMAGE_ADDRESS}) > 0");
    vec![
        Relation::named(
            Kind::Template,
            format!(
                "({} or exists (select 1 from template_versions v where v.template_id = email_templates.id
                    and v.version = email_templates.current_version and {}))",
                used("email_templates.draft::text"),
                used("v.html")
            ),
        )
        .at_most_five(),
        Relation::named(
            Kind::Broadcast,
            format!(
                "({} or exists (select 1 from template_versions v where v.template_id = broadcasts.template_id
                    and v.version = broadcasts.template_version and {}))",
                used("broadcasts.variants::text"),
                used("v.html")
            ),
        )
        .at_most_five(),
        Relation::named(
            Kind::Layout,
            format!(
                "exists (select 1 from layout_versions v where v.layout_id = layouts.id
                    and v.version = layouts.current_version and {})",
                used("v.html")
            ),
        )
        .at_most_five(),
    ]
}

pub fn segment(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(Kind::Broadcast, "broadcasts.segment_id = :key")
            .filter("segment_id", &object.id),
    ]
}

pub fn list(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(Kind::Broadcast, "broadcasts.list_id = :key").filter("list_id", &object.id),
        Relation::named(Kind::Automation, of(related::AUTOMATIONS_OF_LIST))
            .filter("list_id", &object.id),
    ]
}

pub fn topic(object: &Object) -> Vec<Relation> {
    vec![
        Relation::named(Kind::Broadcast, "broadcasts.topic_id = :key")
            .filter("topic_id", &object.id),
        Relation::named(Kind::Automation, of(related::AUTOMATIONS_OF_TOPIC))
            .filter("topic_id", &object.id),
    ]
}

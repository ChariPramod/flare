use crate::{contacts, input::Reference};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::get,
};
use chrono::{DateTime, Utc};
use flare_core::{App, Listing, Page, Params, Principal, Result, page::PageQuery};
use serde_json::{Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/contacts/{contact}/activity", get(list))
}

#[derive(sqlx::FromRow)]
struct Entry {
    id: Uuid,
    kind: String,
    subject_id: Option<Uuid>,
    name: Option<String>,
    detail: Value,
    broadcast_id: Option<Uuid>,
    broadcast_name: Option<String>,
    created_at: DateTime<Utc>,
}

impl Entry {
    fn json(self) -> Value {
        let mut value = json!({"id": self.id, "type": self.kind, "created_at": self.created_at});
        if let Some(id) = self.broadcast_id {
            value["broadcast"] = json!({"id": id, "name": self.broadcast_name});
        }
        let about = match self.kind.split_once('.') {
            Some(("email", _)) => "email",
            Some(("segment", _)) => "segment",
            Some(("topic", _)) => "topic",
            Some(("automation", _)) => "automation",
            _ => return value,
        };
        let mut subject = self.detail;
        subject["id"] = json!(self.subject_id);
        subject[if about == "email" { "subject" } else { "name" }] = json!(self.name);
        value[about] = subject;
        value
    }
}

const TIMELINE: &str = "), emails as (
        select m.id, coalesce(m.subject, m.request ->> 'subject') as subject, m.broadcast_id, r.address
        from messages m join message_recipients r on r.message_id = m.id and r.org_id = m.org_id and r.environment_id = m.environment_id
        where m.contact_id = (select id from person)
        union
        select m.id, coalesce(m.subject, m.request ->> 'subject'), m.broadcast_id, r.address
        from message_recipients r join messages m on m.id = r.message_id
        where r.address = (select email from person)
     ), timeline as (
        select e.id, 'email.' || e.type as kind, m.id as subject_id, m.subject as name, e.created_at,
            jsonb_strip_nulls(jsonb_build_object('broadcast_id', m.broadcast_id,
                'link', e.data #> '{click,link}', 'reason', e.data #> '{bounce,message}')) as detail, m.broadcast_id
        from emails m join delivery_events e on e.message_id = m.id and (e.recipient = m.address or e.recipient is null)
        where e.type <> 'unsubscribed'
        union all
        select e.id, case when e.subject_id is null then 'contact.' || e.type
                else replace(replace(e.type, 'segment_', 'segment.'), 'topic_', 'topic.') end,
            e.subject_id, coalesce(l.name, t.name), e.created_at, '{}',
            (select r.broadcast_id from broadcast_recipients r where e.type in ('unsubscribed', 'topic_opted_out')
                and r.contact_id = e.contact_id and r.unsubscribed_at = e.created_at limit 1)
        from contact_events e
        left join contact_lists l on l.id = e.subject_id
        left join audience_topics t on t.id = e.subject_id
        where e.contact_id = (select id from person)
        union all
        select r.id, 'automation.started', r.automation_id, a.name, r.created_at,
            jsonb_build_object('run_id', r.id, 'status', r.status), null
        from automation_runs r left join automations a on a.id = r.automation_id
        where r.contact_id = (select id from person)
     )
     select id, kind, subject_id, name, detail, created_at, broadcast_id,
        (select b.name from broadcasts b where b.id = timeline.broadcast_id) as broadcast_name
     from timeline where true";

async fn list(
    State(app): State<App>,
    principal: Principal,
    Path(contact): Path<String>,
    Params(page): Params<PageQuery>,
) -> Result<Json<Listing<Value>>> {
    let page = Page::try_from(page)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let contact = contacts::find(&mut tx, &Reference::parse(&contact)?).await?;
    let mut query = QueryBuilder::new("with person(id, email) as (select ");
    query.push_bind(contact.id);
    query.push(", ");
    query.push_bind(contact.email);
    query.push(TIMELINE);
    page.push(&mut query, "timeline");
    let entries: Vec<Entry> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(Json(page.finish(entries).map(Entry::json)))
}

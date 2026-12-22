use crate::{contacts::Contact, input, properties::Definitions, segments, topics};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Listing, Principal, Result,
    db::Tx,
    page::{Cursor, PageQuery},
    range::instant,
};
use flare_delivery::related;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

pub const BLOCKED_REASON: &str = "(select s.reason from suppressions s where s.org_id = contacts.org_id and s.address = contacts.email)";

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Subscribed,
    Unsubscribed,
    Blocked,
}

impl Status {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "subscribed" => Ok(Self::Subscribed),
            "unsubscribed" => Ok(Self::Unsubscribed),
            "blocked" => Ok(Self::Blocked),
            _ => Err(ApiError::validation(
                "The `status` must be subscribed, unsubscribed or blocked.",
            )),
        }
    }
}

#[derive(Default)]
struct Period {
    after: Option<DateTime<Utc>>,
    before: Option<DateTime<Utc>>,
}

impl Period {
    fn push(&self, query: &mut QueryBuilder<Postgres>, column: &str) {
        for (comparison, at) in [(" >= ", self.after), (" < ", self.before)] {
            if let Some(at) = at {
                query.push(" and ");
                query.push(column);
                query.push(comparison);
                query.push_bind(at);
            }
        }
    }

    fn is_open(&self) -> bool {
        self.after.is_none() && self.before.is_none()
    }
}

const OPENS: &str =
    "(select coalesce(sum(r.open_count), 0) from message_recipients r where r.address = {}.email)";
const CLICKS: &str =
    "(select coalesce(sum(r.click_count), 0) from message_recipients r where r.address = {}.email)";
const LAST_ACTIVITY: &str = "(select max(e.created_at) from message_recipients r join delivery_events e
    on e.org_id = r.org_id and e.environment_id = r.environment_id and e.message_id = r.message_id and (e.recipient is null or lower(e.recipient) = r.address)
    where r.address = {}.email and (r.open_count > 0 or r.click_count > 0) and e.type in ('opened', 'clicked') and e.data ->> 'automated' is distinct from 'true')";
const SEGMENTS: &str = "(select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name) order by l.name, l.id), '[]')
    from contact_list_members m join contact_lists l on l.id = m.list_id where m.contact_id = {}.id)";

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    CreatedAt,
    Email,
    Segments,
    Opens,
    Clicks,
    ConsentSource,
    LastActivityAt,
}

const SORTS: &[(&str, Sort)] = &[
    ("created_at", Sort::CreatedAt),
    ("email", Sort::Email),
    ("segments", Sort::Segments),
    ("opens", Sort::Opens),
    ("clicks", Sort::Clicks),
    ("consent_source", Sort::ConsentSource),
    ("last_activity_at", Sort::LastActivityAt),
];

impl Sort {
    fn key(self, table: &str) -> String {
        match self {
            Self::CreatedAt => "{}.created_at".to_owned(),
            Self::Email => "{}.email".to_owned(),
            Self::Segments => {
                "(select count(*) from contact_list_members m where m.contact_id = {}.id)"
                    .to_owned()
            }
            Self::Opens => OPENS.to_owned(),
            Self::Clicks => CLICKS.to_owned(),
            Self::ConsentSource => "coalesce({}.consent_source, '')".to_owned(),
            Self::LastActivityAt => format!("coalesce({LAST_ACTIVITY}, '-infinity')"),
        }
        .replace("{}", table)
    }
}

#[derive(Clone, Copy)]
struct Order {
    sort: Sort,
    descending: bool,
}

impl Order {
    fn parse(sort: Option<&str>, order: Option<&str>) -> Result<Self> {
        let sort = match sort {
            None => Sort::CreatedAt,
            Some(name) => SORTS
                .iter()
                .find(|(known, _)| *known == name)
                .map(|(_, sort)| *sort)
                .ok_or_else(|| {
                    let names: Vec<&str> = SORTS.iter().map(|(name, _)| *name).collect();
                    ApiError::validation(format!("The `sort` must be one of {}.", names.join(", ")))
                })?,
        };
        let descending = match order {
            None => !matches!(sort, Sort::Email | Sort::ConsentSource),
            Some("desc") => true,
            Some("asc") => false,
            Some(_) => return Err(ApiError::validation("The `order` must be asc or desc.")),
        };
        Ok(Self { sort, descending })
    }
}

impl Default for Order {
    fn default() -> Self {
        Self {
            sort: Sort::CreatedAt,
            descending: true,
        }
    }
}

#[derive(Default)]
pub struct Search {
    pub segments: Vec<Uuid>,
    pub text: Option<String>,
    pub status: Option<Status>,
    email: Option<String>,
    email_contains: Option<String>,
    unsubscribed: Option<bool>,
    topics: Vec<Uuid>,
    broadcast: Option<Uuid>,
    properties: Vec<(String, String)>,
    created: Period,
    engaged: Period,
    order: Order,
}

fn id(key: &str, value: &str) -> Result<Uuid> {
    value
        .parse()
        .map_err(|_| ApiError::validation(format!("The `{key}` must be a valid UUID.")))
}

impl Search {
    pub fn in_segment(id: Uuid) -> Self {
        Self {
            segments: vec![id],
            ..Self::default()
        }
    }

    pub fn in_topic(id: Uuid) -> Self {
        Self::default().with_topic(Some(id))
    }

    pub fn with_topic(mut self, id: Option<Uuid>) -> Self {
        self.topics.extend(id);
        self
    }

    pub fn with_broadcast(mut self, id: Option<Uuid>) -> Self {
        self.broadcast = id;
        self
    }

    pub fn parse(params: Vec<(String, String)>) -> Result<(Self, Vec<String>)> {
        let mut search = Self::default();
        let mut unknown = Vec::new();
        let (mut sort, mut order) = (None, None);
        for (key, value) in params {
            match key.as_str() {
                "search" => {
                    search.text =
                        Some(input::text(&key, &value, 200)?).filter(|text| !text.is_empty());
                }
                "email" => search.email = Some(value.trim().to_lowercase()),
                "email_contains" => {
                    search.email_contains = Some(input::required_text(&key, &value, 200)?);
                }
                "unsubscribed" => {
                    search.unsubscribed = Some(value.parse().map_err(|_| {
                        ApiError::validation("The `unsubscribed` filter must be true or false.")
                    })?);
                }
                "status" => search.status = Some(Status::parse(&value)?),
                "segment_id" | "audience_id" | "list_id" => {
                    search.segments.push(id(&key, &value)?);
                }
                "topic_id" => search.topics.push(id(&key, &value)?),
                "broadcast_id" => search.broadcast = Some(id(&key, &value)?),
                "created_after" => search.created.after = Some(instant(&key, &value)?),
                "created_before" => search.created.before = Some(instant(&key, &value)?),
                "engaged_after" => search.engaged.after = Some(instant(&key, &value)?),
                "engaged_before" => search.engaged.before = Some(instant(&key, &value)?),
                "sort" => sort = Some(value),
                "order" => order = Some(value),
                _ => match key.strip_prefix("properties.") {
                    Some(name) => search.properties.push((name.to_owned(), value)),
                    None => unknown.push(key),
                },
            }
        }
        search.order = Order::parse(sort.as_deref(), order.as_deref())?;
        Ok((search, unknown))
    }

    pub async fn push(&self, tx: &mut Tx, query: &mut QueryBuilder<Postgres>) -> Result<()> {
        query.push("contacts.deleted_at is null");
        for id in &self.segments {
            query.push(" and ");
            segments::find(tx, *id).await?.push(query)?;
        }
        for id in &self.topics {
            let default_opt_in = topics::find(tx, *id).await?.default_opt_in;
            query.push(" and coalesce((select p.enabled from contact_topic_preferences p where p.org_id = contacts.org_id and p.environment_id = contacts.environment_id and p.contact_id = contacts.id and p.topic_id = ");
            query.push_bind(*id);
            query.push("), ");
            query.push_bind(default_opt_in);
            query.push(")");
        }
        if let Some(id) = self.broadcast {
            related::push(query, related::CONTACTS_OF_BROADCAST, id);
        }
        if let Some(text) = &self.text {
            query.push(" and (contacts.email ilike ");
            query.push_bind(input::pattern(text));
            query.push(" or contacts.first_name || ' ' || contacts.last_name ilike ");
            query.push_bind(input::pattern(text));
            query.push(")");
        }
        if let Some(status) = self.status {
            let (unsubscribed, blocked) = match status {
                Status::Unsubscribed => ("", None),
                Status::Subscribed => ("not ", Some(" is null")),
                Status::Blocked => ("not ", Some(" is not null")),
            };
            query.push(" and ");
            query.push(unsubscribed);
            query.push("contacts.unsubscribed");
            if let Some(blocked) = blocked {
                query.push(" and ");
                query.push(BLOCKED_REASON);
                query.push(blocked);
            }
        }
        if let Some(email) = &self.email {
            query.push(" and contacts.email = ");
            query.push_bind(email.clone());
        }
        if let Some(part) = &self.email_contains {
            query.push(" and contacts.email ilike ");
            query.push_bind(input::pattern(part));
        }
        if let Some(unsubscribed) = self.unsubscribed {
            query.push(" and contacts.unsubscribed = ");
            query.push_bind(unsubscribed);
        }
        for (name, value) in &self.properties {
            query.push(" and contacts.properties ->> ");
            query.push_bind(name.clone());
            query.push(" = ");
            query.push_bind(value.clone());
        }
        self.created.push(query, "contacts.created_at");
        if !self.engaged.is_open() {
            query.push(" and contacts.email in (select e.recipient from delivery_events e where e.type in ('opened', 'clicked') and e.recipient is not null and e.data ->> 'automated' is distinct from 'true' group by e.recipient having true");
            self.engaged.push(query, "max(e.created_at)");
            query.push(")");
        }
        Ok(())
    }

    fn push_order(&self, query: &mut QueryBuilder<Postgres>, cursor: Cursor) {
        let key = self.order.sort.key("contacts");
        let descending = self.order.descending != matches!(cursor, Cursor::Before(_));
        let direction = if descending { "desc" } else { "asc" };
        query.push(format!(
            " order by {key} {direction}, contacts.id {direction}"
        ));
    }

    pub fn push_page(&self, query: &mut QueryBuilder<Postgres>, cursor: Cursor, limit: i64) {
        let Order { sort, descending } = self.order;
        let key = sort.key("contacts");
        let descending = descending != matches!(cursor, Cursor::Before(_));
        if let Cursor::After(id) | Cursor::Before(id) = cursor {
            let comparison = if descending { "<" } else { ">" };
            query.push(format!(
                " and ({key}, contacts.id) {comparison} (select {}, c.id from contacts c where c.id = ",
                sort.key("c")
            ));
            query.push_bind(id);
            query.push(")");
        }
        self.push_order(query, cursor);
        query.push(" limit ");
        query.push_bind(limit);
    }
}

#[derive(sqlx::FromRow)]
pub struct Detailed {
    #[sqlx(flatten)]
    pub contact: Contact,
    consent_source: Option<String>,
    segments: Value,
    opens: i64,
    clicks: i64,
    last_activity_at: Option<DateTime<Utc>>,
    unsubscribed_at: Option<DateTime<Utc>>,
    suppression_reason: Option<String>,
    suppressed_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Default)]
pub struct Include {
    pub total: bool,
    pub properties: bool,
}

#[derive(Serialize)]
pub struct Found {
    #[serde(flatten)]
    pub listing: Listing<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    total: Option<i64>,
}

impl Detailed {
    pub fn summary(&self) -> Value {
        let mut value = self.contact.summary();
        value["consent_source"] = json!(self.consent_source);
        value["segments"] = self.segments.clone();
        value["opens"] = self.opens.into();
        value["clicks"] = self.clicks.into();
        value["last_activity_at"] = json!(self.last_activity_at);
        value["unsubscribed_at"] = json!(self.unsubscribed_at);
        value["suppression"] = self
            .suppression_reason
            .as_ref()
            .map(|reason| json!({"reason": reason, "created_at": self.suppressed_at}))
            .into();
        value
    }
}

const LISTED: &str = ") contacts
    left join suppressions blocked on blocked.org_id = contacts.org_id and blocked.address = contacts.email";

fn details() -> QueryBuilder<Postgres> {
    let columns = [
        (SEGMENTS, "segments"),
        (OPENS, "opens"),
        (CLICKS, "clicks"),
        (LAST_ACTIVITY, "last_activity_at"),
    ]
    .map(|(value, name)| format!("{} as {name}", value.replace("{}", "contacts")))
    .join(", ");
    QueryBuilder::new(format!(
        "select contacts.id, contacts.email, contacts.first_name, contacts.last_name, contacts.properties, contacts.unsubscribed,
            contacts.created_at, contacts.consent_source, contacts.unsubscribed_at, blocked.reason as suppression_reason,
            blocked.created_at as suppressed_at, {columns} from (select contacts.* from contacts where "
    ))
}

pub async fn describe(tx: &mut Tx, id: Uuid) -> Result<Detailed> {
    let mut query = details();
    query.push("id = ").push_bind(id).push(LISTED);
    Ok(query.build_query_as().fetch_one(&mut **tx).await?)
}

pub async fn run(
    app: &App,
    principal: &Principal,
    page: PageQuery,
    default_limit: i64,
    search: Search,
    include: Include,
) -> Result<Found> {
    let page = input::page(page, default_limit)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = details();
    search.push(&mut tx, &mut query).await?;
    search.push_page(&mut query, page.cursor, page.limit + 1);
    query.push(LISTED);
    search.push_order(&mut query, page.cursor);
    let rows: Vec<Detailed> = query.build_query_as().fetch_all(&mut *tx).await?;
    let total = if include.total {
        let mut query = QueryBuilder::new("select count(*) from contacts where ");
        search.push(&mut tx, &mut query).await?;
        Some(query.build_query_scalar().fetch_one(&mut *tx).await?)
    } else {
        None
    };
    let definitions = if include.properties {
        Some(Definitions::load(&mut tx).await?)
    } else {
        None
    };
    let listing = page.finish(rows).map(|contact| {
        let mut value = contact.summary();
        if let Some(definitions) = &definitions {
            value["properties"] = definitions.describe(&contact.contact.properties);
        }
        value
    });
    Ok(Found { listing, total })
}

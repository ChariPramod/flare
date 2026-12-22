use crate::{contacts::Contact, input, segments, topics};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Listing, Principal, Result,
    db::Tx,
    page::{Cursor, PageQuery},
    range::instant,
};
use serde::Deserialize;
use serde_json::Value;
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

#[derive(Clone, Copy)]
struct Order {
    column: &'static str,
    descending: bool,
}

impl Order {
    fn parse(sort: Option<&str>, order: Option<&str>) -> Result<Self> {
        let column = match sort {
            None | Some("created_at") => "created_at",
            Some("email") => "email",
            Some(_) => {
                return Err(ApiError::validation(
                    "The `sort` must be created_at or email.",
                ));
            }
        };
        let descending = match order {
            None => column == "created_at",
            Some("desc") => true,
            Some("asc") => false,
            Some(_) => return Err(ApiError::validation("The `order` must be asc or desc.")),
        };
        Ok(Self { column, descending })
    }
}

impl Default for Order {
    fn default() -> Self {
        Self {
            column: "created_at",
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
            query.push(" and contacts.email in (select e.recipient from delivery_events e where e.type in ('opened', 'clicked') and e.recipient is not null group by e.recipient having true");
            self.engaged.push(query, "max(e.created_at)");
            query.push(")");
        }
        Ok(())
    }

    pub fn push_page(&self, query: &mut QueryBuilder<Postgres>, cursor: Cursor, limit: i64) {
        let Order { column, descending } = self.order;
        let descending = descending != matches!(cursor, Cursor::Before(_));
        if let Cursor::After(id) | Cursor::Before(id) = cursor {
            let comparison = if descending { "<" } else { ">" };
            query.push(format!(
                " and (contacts.{column}, contacts.id) {comparison} (select c.{column}, c.id from contacts c where c.id = "
            ));
            query.push_bind(id);
            query.push(")");
        }
        let direction = if descending { "desc" } else { "asc" };
        query.push(format!(
            " order by contacts.{column} {direction}, contacts.id {direction} limit "
        ));
        query.push_bind(limit);
    }
}

pub async fn run(
    app: &App,
    principal: &Principal,
    page: PageQuery,
    default_limit: i64,
    search: Search,
) -> Result<Listing<Value>> {
    let page = input::page(page, default_limit)?;
    let mut tx = app.tenant(principal.tenant).await?;
    let mut query = QueryBuilder::new(
        "select id, email, first_name, last_name, properties, unsubscribed, created_at from contacts where ",
    );
    search.push(&mut tx, &mut query).await?;
    search.push_page(&mut query, page.cursor, page.limit + 1);
    let rows: Vec<Contact> = query.build_query_as().fetch_all(&mut *tx).await?;
    Ok(page.finish(rows).map(|contact| contact.summary()))
}

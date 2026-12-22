use super::list::in_time;
use crate::input;
use axum::http::StatusCode;
use chrono::{DateTime, Utc};
use flare_core::{ApiError, Page, Result, db::Tx, page::Cursor};
use flare_delivery::related;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{FromRow, Postgres, QueryBuilder, postgres::PgRow};
use uuid::Uuid;

type Status = (&'static str, &'static str);

const STATUSES: &[Status] = &[
    ("draft", "broadcasts.status = 'draft'"),
    (
        "scheduled",
        "broadcasts.status = 'scheduled' and broadcasts.scheduled_at > now() and broadcasts.error is null",
    ),
    (
        "queued",
        "(broadcasts.status = 'sending' or broadcasts.status = 'scheduled' and broadcasts.scheduled_at <= now())
            and broadcasts.error is null",
    ),
    (
        "waiting",
        "broadcasts.status in ('scheduled', 'sending') and broadcasts.error is not null",
    ),
    ("sent", "broadcasts.status = 'sent'"),
    ("canceled", "broadcasts.status = 'canceled'"),
    (
        "failed",
        "case when broadcasts.status <> 'sent' or exists(select 1 from broadcast_recipients r
                where r.broadcast_id = broadcasts.id and r.status = 'queued' offset 0) then false
            else exists(select 1 from broadcast_recipients r
                where r.broadcast_id = broadcasts.id and r.status = 'failed' offset 0) end",
    ),
];

const BROADCASTS: &str = " from broadcasts
    join template_versions v on v.template_id = broadcasts.template_id and v.version = broadcasts.template_version";
const COUNTED: &str = " left join counted on counted.id = ";
const DELIVERED: &str =
    "count(*) filter (where mail_delivered(m.sent_at, m.delivered_at, m.bounced_at))";
const MESSAGES: &str = " left join message_recipients m on m.org_id = r.org_id
    and m.environment_id = r.environment_id and m.message_id = r.message_id";

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Sort {
    #[default]
    CreatedAt,
    Name,
    Date,
    Recipients,
    DeliveryRate,
    OpenRate,
    ClickRate,
}

impl Sort {
    fn counted(self) -> Option<String> {
        let rate = |part: &str, whole: &str| format!("{part}::float8 / nullif({whole}, 0)");
        match self {
            Self::CreatedAt | Self::Name | Self::Date => None,
            Self::Recipients => Some("count(*)::float8".into()),
            Self::DeliveryRate => Some(rate(DELIVERED, "count(m.sent_at)")),
            Self::OpenRate => Some(rate("count(m.opened_at)", DELIVERED)),
            Self::ClickRate => Some(rate("count(m.clicked_at)", DELIVERED)),
        }
    }

    fn key(self, table: &str, descending: bool) -> String {
        match self {
            Self::CreatedAt => format!("{table}.created_at"),
            Self::Name => format!("lower({table}.name)"),
            Self::Date => {
                format!("coalesce({table}.started_at, {table}.scheduled_at, {table}.updated_at)")
            }
            _ if descending => "coalesce(counted.value, '-infinity')".into(),
            _ => "coalesce(counted.value, 'infinity')".into(),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Order {
    Asc,
    Desc,
}

enum Audience {
    Everybody,
    Segment(Uuid),
}

#[derive(Deserialize)]
pub struct Filter {
    status: Option<String>,
    segment_id: Option<String>,
    list_id: Option<Uuid>,
    topic_id: Option<Uuid>,
    template_id: Option<Uuid>,
    contact_id: Option<Uuid>,
    q: Option<String>,
    created_after: Option<DateTime<Utc>>,
    created_before: Option<DateTime<Utc>>,
    created_by: Option<Uuid>,
    include: Option<String>,
    #[serde(default)]
    sort: Sort,
    order: Option<Order>,
}

pub struct Search {
    statuses: Vec<Status>,
    audience: Option<Audience>,
    filter: Filter,
    sort: Sort,
    descending: bool,
    pub with_results: bool,
    with_total: bool,
    with_statuses: bool,
}

fn statuses(names: &str) -> Result<Vec<Status>> {
    names
        .split(',')
        .map(|name| {
            STATUSES
                .iter()
                .find(|(known, _)| *known == name.trim())
                .copied()
                .ok_or_else(|| {
                    let known: Vec<&str> = STATUSES.iter().map(|(name, _)| *name).collect();
                    ApiError::validation(format!(
                        "The `status` must be one or more of {}, separated by commas.",
                        known.join(", ")
                    ))
                })
        })
        .collect()
}

fn audience(value: &str) -> Result<Audience> {
    if value == "all" {
        return Ok(Audience::Everybody);
    }
    value.parse().map(Audience::Segment).map_err(|_| {
        ApiError::validation(
            "The `segment_id` must be the id of a segment, or `all` for broadcasts to everybody.",
        )
    })
}

fn too_slow() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "sort_unavailable",
        "Counting the results of every broadcast takes too long right now.",
    )
    .hint("Sort by `created_at`, `name` or `date`, or narrow the list with `status`, `segment_id`, `created_after` or `q`.")
}

impl TryFrom<Filter> for Search {
    type Error = ApiError;

    fn try_from(filter: Filter) -> Result<Self> {
        if let (Some(after), Some(before)) = (filter.created_after, filter.created_before)
            && after >= before
        {
            return Err(ApiError::validation(
                "`created_after` must be before `created_before`.",
            ));
        }
        let known = ["results", "total", "statuses"];
        let included = input::included(filter.include.as_deref(), &known)?;
        let [with_results, with_total, with_statuses] = known.map(|name| included.contains(&name));
        Ok(Self {
            statuses: filter
                .status
                .as_deref()
                .map(statuses)
                .transpose()?
                .unwrap_or_default(),
            audience: filter.segment_id.as_deref().map(audience).transpose()?,
            sort: filter.sort,
            descending: match filter.order {
                Some(order) => order == Order::Desc,
                None => filter.sort != Sort::Name,
            },
            with_results,
            with_total,
            with_statuses,
            filter,
        })
    }
}

impl Search {
    fn status(&self) -> String {
        if self.statuses.is_empty() {
            return "true".into();
        }
        let conditions: Vec<&str> = self.statuses.iter().map(|(_, sql)| *sql).collect();
        format!("({})", conditions.join(" or "))
    }

    fn push_filter(&self, query: &mut QueryBuilder<Postgres>) {
        let filter = &self.filter;
        match self.audience {
            None => {}
            Some(Audience::Everybody) => {
                query.push(" and broadcasts.list_id is null and broadcasts.segment_id is null");
            }
            Some(Audience::Segment(id)) => {
                query
                    .push(" and ")
                    .push_bind(id)
                    .push(" in (broadcasts.list_id, broadcasts.segment_id)");
            }
        }
        for (condition, id) in [
            ("broadcasts.list_id = {}", filter.list_id),
            ("broadcasts.topic_id = {}", filter.topic_id),
            ("broadcasts.template_id = {}", filter.template_id),
            (related::BROADCASTS_OF_CONTACT, filter.contact_id),
        ] {
            if let Some(id) = id {
                related::push(query, condition, id);
            }
        }
        if let Some(text) = filter.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
            let pattern = input::pattern(text);
            query
                .push(" and (broadcasts.name ilike ")
                .push_bind(pattern.clone())
                .push(" or v.subject ilike ")
                .push_bind(pattern)
                .push(")");
        }
        if let Some(at) = filter.created_after {
            query.push(" and broadcasts.created_at >= ").push_bind(at);
        }
        if let Some(at) = filter.created_before {
            query.push(" and broadcasts.created_at < ").push_bind(at);
        }
        if let Some(author) = filter.created_by {
            query
                .push(" and broadcasts.created_by = ")
                .push_bind(author);
        }
    }

    fn push_counted(&self, query: &mut QueryBuilder<Postgres>, value: &str, cursor: Cursor) {
        query.push(format!(
            "with counted as (select r.broadcast_id as id, {value} as value from broadcast_recipients r"
        ));
        if self.sort != Sort::Recipients {
            query.push(MESSAGES);
        }
        query.push(format!(
            " where r.broadcast_id in (select broadcasts.id{BROADCASTS} where {}",
            self.status()
        ));
        self.push_filter(query);
        if let Cursor::After(id) | Cursor::Before(id) = cursor {
            query.push(" or broadcasts.id = ").push_bind(id);
        }
        query.push(") group by r.broadcast_id) ");
    }

    pub async fn page<T>(
        &self,
        tx: &mut Tx,
        page: Page,
        columns: &str,
        joins: &str,
    ) -> Result<Vec<T>>
    where
        T: for<'r> FromRow<'r, PgRow> + Send + Unpin,
    {
        let mut query = QueryBuilder::new("");
        let counted = self.sort.counted();
        if let Some(value) = &counted {
            self.push_counted(&mut query, value, page.cursor);
        }
        let join = |table: &str| match counted {
            Some(_) => format!("{COUNTED}{table}.id"),
            None => String::new(),
        };
        query.push(format!(
            "select {columns}{BROADCASTS} {joins}{} where {}",
            join("broadcasts"),
            self.status()
        ));
        self.push_filter(&mut query);
        let key = self.sort.key("broadcasts", self.descending);
        let (comparison, direction) =
            match self.descending != matches!(page.cursor, Cursor::Before(_)) {
                true => ("<", "desc"),
                false => (">", "asc"),
            };
        if let Cursor::After(id) | Cursor::Before(id) = page.cursor {
            query
                .push(format!(
                    " and ({key}, broadcasts.id) {comparison} (select {}, c.id from broadcasts c{} where c.id = ",
                    self.sort.key("c", self.descending),
                    join("c")
                ))
                .push_bind(id)
                .push(")");
        }
        query
            .push(format!(
                " order by {key} {direction}, broadcasts.id {direction} limit "
            ))
            .push_bind(page.limit + 1);
        if counted.is_some() {
            return in_time(tx, &mut query).await?.ok_or_else(too_slow);
        }
        Ok(query.build_query_as().fetch_all(&mut **tx).await?)
    }

    pub async fn numbers(&self, tx: &mut Tx) -> Result<Map<String, Value>> {
        let mut numbers = Map::new();
        if !self.with_total && !self.with_statuses {
            return Ok(numbers);
        }
        let tabs = if self.with_statuses { STATUSES } else { &[] };
        let columns: Vec<String> = tabs
            .iter()
            .map(|(_, sql)| format!("count(*) filter (where {sql})"))
            .collect();
        let mut query = QueryBuilder::new(format!(
            "select count(*) filter (where {}), array[{}]::bigint[]{BROADCASTS} where true",
            self.status(),
            columns.join(", ")
        ));
        self.push_filter(&mut query);
        let counted: Option<Vec<(i64, Vec<i64>)>> = in_time(tx, &mut query).await?;
        let counted = counted.and_then(|mut rows| rows.pop());
        if self.with_total {
            numbers.insert(
                "total".into(),
                json!(counted.as_ref().map(|(total, _)| total)),
            );
        }
        if self.with_statuses {
            let statuses = counted.map(|(_, counts)| {
                let names = STATUSES.iter().map(|(name, _)| (*name).to_owned());
                names
                    .zip(counts.into_iter().map(Value::from))
                    .collect::<Map<_, _>>()
            });
            numbers.insert("statuses".into(), json!(statuses));
        }
        Ok(numbers)
    }
}

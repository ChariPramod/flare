use super::{audience::SUPPRESSED, list::in_time, model::Broadcast};
use crate::input;
use axum::{
    Json,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{
    ApiError, App, Id, Listing, Params, Principal, Result,
    crypto::sha256_hex,
    db::Tx,
    page::{Cursor, PageQuery},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use std::collections::HashMap;
use uuid::Uuid;

const MAX_LINKS: i64 = 1000;
const MAX_EXPORT: usize = 50_000;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Type {
    Sent,
    Delivered,
    Opened,
    #[serde(rename = "not_opened")]
    NotOpened,
    Clicked,
    #[serde(rename = "not_clicked")]
    NotClicked,
    Bounced,
    Complained,
    Unsubscribed,
    Suppressed,
    Unsent,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Format {
    Json,
    Csv,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum BounceType {
    Permanent,
    Transient,
    Undetermined,
}

impl BounceType {
    fn read(classification: Option<&str>) -> &'static str {
        match classification {
            Some("hard_bounce") => "permanent",
            Some("soft_bounce" | "blocked") => "transient",
            _ => "undetermined",
        }
    }
}

#[derive(Deserialize)]
pub struct Filter {
    r#type: Option<Type>,
    email: Option<String>,
    bounce_type: Option<BounceType>,
    link: Option<String>,
    reason: Option<String>,
    format: Option<Format>,
}

#[derive(sqlx::FromRow)]
struct Recipient {
    contact_id: Uuid,
    message_id: Option<Uuid>,
    email: String,
    first_name: Option<String>,
    last_name: Option<String>,
    last_event: Option<String>,
    last_event_at: Option<DateTime<Utc>>,
    open_count: i32,
    click_count: i32,
    bounce: Option<String>,
    outcome: String,
    reason: Option<String>,
    variant: Option<i16>,
    sent_at: Option<DateTime<Utc>>,
    delivered_at: Option<DateTime<Utc>>,
    opened_at: Option<DateTime<Utc>>,
    clicked_at: Option<DateTime<Utc>>,
    unsubscribed_at: Option<DateTime<Utc>>,
}

fn cell(value: &str) -> String {
    let guard = if value.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        "'"
    } else {
        ""
    };
    format!("\"{guard}{}\"", value.replace('"', "\"\""))
}

fn csv(broadcast: &Broadcast, rows: &[Recipient]) -> Response {
    let time = |at: Option<DateTime<Utc>>| {
        at.map(|at| at.to_rfc3339_opts(SecondsFormat::Secs, true))
            .unwrap_or_default()
    };
    let mut text = String::from(
        "email,outcome,reason,version,sent_at,delivered_at,opened_at,clicked_at,unsubscribed_at,opens,clicks,first_name,last_name,last_event,last_event_at\r\n",
    );
    for row in rows {
        let line = [
            cell(&row.email),
            row.outcome.clone(),
            cell(row.reason.as_deref().unwrap_or_default()),
            cell(broadcast.variant_name(row.variant).unwrap_or_default()),
            time(row.sent_at),
            time(row.delivered_at),
            time(row.opened_at),
            time(row.clicked_at),
            time(row.unsubscribed_at),
            row.open_count.to_string(),
            row.click_count.to_string(),
            cell(row.first_name.as_deref().unwrap_or_default()),
            cell(row.last_name.as_deref().unwrap_or_default()),
            row.last_event.clone().unwrap_or_default(),
            time(row.last_event_at),
        ];
        text.push_str(&line.join(","));
        text.push_str("\r\n");
    }
    let headers = [
        (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"recipients.csv\"",
        ),
    ];
    (headers, text).into_response()
}

pub async fn recipients(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(page): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Response> {
    let page = input::page(page, 20)?;
    if filter.bounce_type.is_some() && !matches!(filter.r#type, Some(Type::Bounced)) {
        return Err(ApiError::validation(
            "The `bounce_type` filter needs `type=bounced`.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let mut query = QueryBuilder::new(
        "select recipients.*, coalesce(error, failure) as reason,
            case when unsubscribed_at >= coalesce(last.at, '-infinity') then 'unsubscribed' else last.type end as last_event,
            greatest(unsubscribed_at, last.at) as last_event_at, case
            when complained_at is not null then 'complained'
            when bounced_at is not null then 'bounced'
            when unsubscribed_at is not null then 'unsubscribed'
            when clicked_at is not null then 'clicked'
            when opened_at is not null then 'opened'
            when mail_delivered(sent_at, delivered_at, bounced_at) then 'delivered'
            when status <> 'queued' then status
            when delivery in ('suppressed', 'failed', 'canceled') then delivery
            else 'pending' end as outcome
         from (select r.contact_id, r.message_id, r.status, r.error, r.unsubscribed_at,
            coalesce(r.variant, b.winner) as variant, m.error as failure,
            coalesce(m.address, c.email) as email, c.first_name, c.last_name, m.status as delivery, m.sent_at, m.delivered_at, m.opened_at,
            m.clicked_at, m.bounced_at, m.complained_at, coalesce(m.open_count, 0) as open_count,
            coalesce(m.click_count, 0) as click_count,
            (select e.data ->> 'classification' from delivery_events e
                where m.bounced_at is not null and e.message_id = r.message_id and e.type = 'bounced' limit 1) as bounce
         from broadcast_recipients r join broadcasts b on b.id = r.broadcast_id
         cross join lateral (select email, first_name, last_name from contacts where id = r.contact_id offset 0) c
         left join lateral (select * from message_recipients where message_id = r.message_id offset 0) m on true
         where r.broadcast_id = ",
    );
    query.push_bind(id);
    query.push(
        ") recipients left join lateral (select e.type, e.created_at as at from delivery_events e
            where e.message_id = recipients.message_id and e.data ->> 'automated' is distinct from 'true'
            order by e.created_at desc, e.id desc limit 1) last on true where ",
    );
    match filter.r#type {
        Some(Type::Sent) => query.push("sent_at is not null"),
        Some(Type::Delivered) => query.push("mail_delivered(sent_at, delivered_at, bounced_at)"),
        Some(Type::Opened) => query.push("opened_at is not null"),
        Some(Type::NotOpened) => query.push(
            "mail_delivered(sent_at, delivered_at, bounced_at) and opened_at is null and clicked_at is null",
        ),
        Some(Type::Clicked) => query.push("clicked_at is not null"),
        Some(Type::NotClicked) => {
            query.push("mail_delivered(sent_at, delivered_at, bounced_at) and clicked_at is null")
        }
        Some(Type::Bounced) => query.push("bounced_at is not null"),
        Some(Type::Complained) => query.push("complained_at is not null"),
        Some(Type::Unsubscribed) => query.push("unsubscribed_at is not null"),
        Some(Type::Suppressed) => query
            .push("(delivery = 'suppressed' or status = 'skipped' and error = ")
            .push_bind(SUPPRESSED)
            .push(")"),
        Some(Type::Unsent) => query.push(
            "(status in ('skipped', 'failed', 'canceled') or delivery in ('suppressed', 'failed', 'canceled'))",
        ),
        None => query.push("true"),
    };
    if let Some(email) = &filter.email {
        query.push(" and email ilike ");
        query.push_bind(input::pattern(email.trim()));
    }
    if let Some(link) = &filter.link {
        query
            .push(
                " and exists (select 1 from delivery_events e where e.message_id = recipients.message_id
                    and e.type = 'clicked' and e.data ->> 'automated' is distinct from 'true'
                    and e.data -> 'click' ->> 'link' = ",
            )
            .push_bind(link)
            .push(")");
    }
    if let Some(reason) = &filter.reason {
        query
            .push(" and status in ('skipped', 'failed') and error = ")
            .push_bind(reason);
    }
    match filter.bounce_type {
        Some(BounceType::Permanent) => {
            query.push(" and bounce = 'hard_bounce'");
        }
        Some(BounceType::Transient) => {
            query.push(" and bounce in ('soft_bounce', 'blocked')");
        }
        Some(BounceType::Undetermined) => {
            query
                .push(" and coalesce(bounce, '') not in ('hard_bounce', 'soft_bounce', 'blocked')");
        }
        None => {}
    }
    if matches!(filter.format, Some(Format::Csv)) {
        query.push(" order by email, contact_id limit ");
        query.push_bind(MAX_EXPORT as i64 + 1);
        let rows: Vec<Recipient> = query.build_query_as().fetch_all(&mut *tx).await?;
        if rows.len() > MAX_EXPORT {
            return Err(ApiError::validation(
                "An export holds up to 50,000 recipients. Filter by result or email address first to export fewer.",
            ));
        }
        return Ok(csv(&broadcast, &rows));
    }
    match page.cursor {
        Cursor::Start => {}
        Cursor::After(contact) => {
            query.push(" and contact_id > ").push_bind(contact);
        }
        Cursor::Before(contact) => {
            query.push(" and contact_id < ").push_bind(contact);
        }
    }
    query.push(if matches!(page.cursor, Cursor::Before(_)) {
        " order by contact_id desc limit "
    } else {
        " order by contact_id limit "
    });
    query.push_bind(page.limit + 1);
    let rows: Vec<Recipient> = query.build_query_as().fetch_all(&mut *tx).await?;
    let rows = page.finish(rows);
    let links = match filter.r#type {
        Some(Type::Clicked) => links_by_message(&mut tx, &rows.data).await?,
        _ => Vec::new(),
    };
    Ok(Json(rows.map(|row| {
        let mut value = json!({
            "id": row.contact_id,
            "contact_id": row.contact_id,
            "email": row.email,
            "first_name": row.first_name,
            "last_name": row.last_name,
            "opens": row.open_count,
            "clicks": row.click_count,
            "last_event": row.last_event,
            "last_event_at": row.last_event_at,
            "outcome": row.outcome,
            "reason": row.reason,
            "variant": broadcast.variant_name(row.variant),
        });
        match filter.r#type {
            Some(Type::Opened) => value["count"] = row.open_count.into(),
            Some(Type::Clicked) => {
                value["count"] = row.click_count.into();
                value["clicked_links"] = links
                    .iter()
                    .filter(|(message, _, _)| Some(*message) == row.message_id)
                    .map(|(_, url, clicks)| json!({"url": url, "clicks": clicks}))
                    .collect();
            }
            Some(Type::Bounced) => {
                value["bounce_type"] = BounceType::read(row.bounce.as_deref()).into();
            }
            _ => {}
        }
        value
    }))
    .into_response())
}

async fn links_by_message(tx: &mut Tx, rows: &[Recipient]) -> Result<Vec<(Uuid, String, i64)>> {
    let messages: Vec<Uuid> = rows.iter().filter_map(|row| row.message_id).collect();
    Ok(sqlx::query_as(
        "select message_id, data -> 'click' ->> 'link' as url, count(*) from delivery_events
         where message_id = any($1) and type = 'clicked' and data -> 'click' ->> 'link' is not null
            and data ->> 'automated' is distinct from 'true'
         group by 1, 2 order by 3 desc, 2",
    )
    .bind(&messages)
    .fetch_all(&mut **tx)
    .await?)
}

#[derive(Deserialize)]
pub struct LinkPage {
    limit: Option<usize>,
    after: Option<String>,
    before: Option<String>,
}

pub async fn clicked_links(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(page): Params<LinkPage>,
) -> Result<Json<Listing<Value>>> {
    let limit = page.limit.unwrap_or(20);
    if !(1..=100).contains(&limit) {
        return Err(ApiError::validation(
            "The `limit` must be between 1 and 100.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    Broadcast::find(&mut tx, id).await?;
    let links: Vec<(String, i64, i64)> = sqlx::query_as(
        "select e.data -> 'click' ->> 'link' as url, count(*), count(distinct e.message_id)
         from delivery_events e join messages m on m.id = e.message_id
         where m.broadcast_id = $1 and e.type = 'clicked' and e.data -> 'click' ->> 'link' is not null
            and e.data ->> 'automated' is distinct from 'true'
         group by 1 order by 2 desc, 1 limit $2",
    )
    .bind(id)
    .bind(MAX_LINKS)
    .fetch_all(&mut *tx)
    .await?;
    let links: Vec<(String, (String, i64, i64))> = links
        .into_iter()
        .map(|link| (sha256_hex(&link.0)[..32].to_owned(), link))
        .collect();
    let position = |cursor: &str| {
        links
            .iter()
            .position(|(id, _)| id == cursor)
            .ok_or_else(|| ApiError::validation("The pagination cursor does not exist."))
    };
    let (start, end) = match (&page.after, &page.before) {
        (Some(_), Some(_)) => {
            return Err(ApiError::validation(
                "Use either `after` or `before`, not both.",
            ));
        }
        (Some(after), None) => (position(after)? + 1, links.len()),
        (None, Some(before)) => (0, position(before)?),
        (None, None) => (0, links.len()),
    };
    let has_more = end - start > limit;
    let window = if page.before.is_some() {
        end.saturating_sub(limit).max(start)..end
    } else {
        start..end.min(start + limit)
    };
    Ok(Json(Listing {
        object: "list",
        has_more,
        data: links[window]
            .iter()
            .map(|(id, (url, clicks, unique))| {
                json!({"id": id, "url": url, "clicks": clicks, "unique_clicks": unique})
            })
            .collect(),
    }))
}

macro_rules! tallies {
    () => {
        "count(*) as recipients,
            count(*) filter (where r.status = 'pending') as pending,
            count(*) filter (where r.status = 'queued') as queued,
            count(*) filter (where r.status = 'skipped') as skipped,
            count(*) filter (where r.status = 'failed') as failed,
            count(*) filter (where r.status = 'canceled') as canceled,
            count(m.sent_at) as sent,
            count(*) filter (where mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)) as delivered,
            count(m.opened_at) as opened,
            count(m.clicked_at) as clicked, count(m.bounced_at) as bounced, count(m.complained_at) as complained,
            count(r.unsubscribed_at) as unsubscribed"
    };
}

#[derive(Default, sqlx::FromRow)]
struct Counts {
    total: bool,
    tested: Option<bool>,
    variant: Option<i16>,
    recipients: i64,
    pending: i64,
    queued: i64,
    skipped: i64,
    failed: i64,
    canceled: i64,
    sent: i64,
    delivered: i64,
    opened: i64,
    clicked: i64,
    bounced: i64,
    complained: i64,
    unsubscribed: i64,
}

pub fn rounded(share: f64) -> f64 {
    (share * 10_000.0).round() / 10_000.0
}

impl Counts {
    fn json(&self) -> Map<String, Value> {
        let rate = |part: i64, whole: i64| {
            if whole == 0 {
                Value::Null
            } else {
                rounded(part as f64 / whole as f64).into()
            }
        };
        let mut value = Map::new();
        for (name, count) in [
            ("recipients", self.recipients),
            ("pending", self.pending),
            ("queued", self.queued),
            ("skipped", self.skipped),
            ("failed", self.failed),
            ("canceled", self.canceled),
            ("sent", self.sent),
            ("delivered", self.delivered),
            ("opened", self.opened),
            ("clicked", self.clicked),
            ("bounced", self.bounced),
            ("complained", self.complained),
            ("unsubscribed", self.unsubscribed),
        ] {
            value.insert(name.into(), count.into());
        }
        for (name, part, whole) in [
            ("delivery_rate", self.delivered, self.sent),
            ("open_rate", self.opened, self.delivered),
            ("click_rate", self.clicked, self.delivered),
            ("bounce_rate", self.bounced, self.sent),
            ("unsubscribe_rate", self.unsubscribed, self.delivered),
        ] {
            value.insert(name.into(), rate(part, whole));
        }
        value
    }
}

#[derive(sqlx::FromRow)]
struct Moment {
    unit: String,
    at: DateTime<Utc>,
    delivered: i64,
    opened: i64,
    clicked: i64,
    unsubscribed: i64,
}

async fn activity(tx: &mut Tx, id: Uuid) -> Result<Value> {
    let moments: Vec<Moment> = sqlx::query_as(
        "with happened as materialized (
            select moment.kind, moment.at from broadcast_recipients r
            left join message_recipients m on m.message_id = r.message_id
            cross join lateral (values
                ('delivered', case when mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)
                    then coalesce(m.delivered_at, m.sent_at) end), ('opened', m.opened_at),
                ('clicked', m.clicked_at), ('unsubscribed', r.unsubscribed_at)) as moment(kind, at)
            where r.broadcast_id = $1 and moment.at is not null),
         span as (select case when max(at) - min(at) <= interval '2 hours' then 'minute'
            when max(at) - min(at) <= interval '4 days' then 'hour' else 'day' end as unit from happened)
         select unit, date_trunc(unit, at, 'UTC') as at,
            count(*) filter (where kind = 'delivered') as delivered,
            count(*) filter (where kind = 'opened') as opened,
            count(*) filter (where kind = 'clicked') as clicked,
            count(*) filter (where kind = 'unsubscribed') as unsubscribed
         from happened cross join span group by 1, 2 order by 2",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    Ok(json!({
        "unit": moments.first().map(|moment| &moment.unit),
        "data": moments.iter().map(|moment| json!({
            "at": moment.at,
            "delivered": moment.delivered,
            "opened": moment.opened,
            "clicked": moment.clicked,
            "unsubscribed": moment.unsubscribed,
        })).collect::<Vec<_>>(),
    }))
}

async fn counts(tx: &mut Tx, id: Uuid, decide_at: Option<DateTime<Utc>>) -> Result<Vec<Counts>> {
    Ok(sqlx::query_as(concat!(
        "select grouping(g.tested) = 1 as total, g.tested, g.variant, ",
        tallies!(),
        " from broadcast_recipients r left join message_recipients m on m.message_id = r.message_id
         left join (select id, created_at from messages where broadcast_id = $1 and $2::timestamptz is not null) s
            on s.id = r.message_id
         cross join lateral (select r.variant is not null
            and ($2 is null or coalesce(s.created_at < $2, false)) as tested) t
         cross join lateral (select t.tested, case when t.tested then r.variant end as variant) g
         where r.broadcast_id = $1 group by grouping sets ((), (g.tested, g.variant))
         order by total desc, g.variant"
    ))
    .bind(id)
    .bind(decide_at)
    .fetch_all(&mut **tx)
    .await?)
}

#[derive(sqlx::FromRow)]
struct Counted {
    broadcast_id: Uuid,
    #[sqlx(flatten)]
    counts: Counts,
}

pub async fn results(tx: &mut Tx, ids: &[Uuid]) -> Result<HashMap<Uuid, Value>> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let mut query = QueryBuilder::new(concat!(
        "select r.broadcast_id, true as total, null::boolean as tested, null::smallint as variant, ",
        tallies!(),
        " from broadcast_recipients r left join message_recipients m on m.org_id = r.org_id
            and m.environment_id = r.environment_id and m.message_id = r.message_id
         where r.broadcast_id = any("
    ));
    query.push_bind(ids).push(") group by r.broadcast_id");
    let Some(counted) = in_time::<Counted>(tx, &mut query).await? else {
        return Ok(HashMap::new());
    };
    let mut counted: HashMap<Uuid, Counts> = counted
        .into_iter()
        .map(|row| (row.broadcast_id, row.counts))
        .collect();
    Ok(ids
        .iter()
        .map(|id| (*id, counted.remove(id).unwrap_or_default().json().into()))
        .collect())
}

pub async fn total(tx: &mut Tx, id: Uuid) -> Result<Map<String, Value>> {
    let counts = counts(tx, id, None).await?;
    Ok(counts
        .iter()
        .find(|counts| counts.total)
        .map(Counts::json)
        .unwrap_or_default())
}

pub async fn statistics(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let counts = counts(&mut tx, id, broadcast.decide_at).await?;
    let reasons: Vec<(String, i64)> = sqlx::query_as(
        "select error, count(*) from broadcast_recipients
         where broadcast_id = $1 and status in ('skipped', 'failed') and error is not null
         group by error order by count(*) desc, error limit 20",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut value = counts
        .iter()
        .find(|counts| counts.total)
        .map(Counts::json)
        .unwrap_or_default();
    value.insert("object".into(), "broadcast_statistics".into());
    value.insert("broadcast_id".into(), json!(id));
    let (first, last): (Option<DateTime<Utc>>, Option<DateTime<Utc>>) = sqlx::query_as(
        "select min(coalesce(m.delivered_at, m.sent_at)), max(coalesce(m.delivered_at, m.sent_at))
         from broadcast_recipients r join message_recipients m on m.message_id = r.message_id
         where r.broadcast_id = $1 and mail_delivered(m.sent_at, m.delivered_at, m.bounced_at)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    value.insert("first_delivered_at".into(), json!(first));
    value.insert("last_delivered_at".into(), json!(last));
    value.insert("activity".into(), activity(&mut tx, id).await?);
    value.insert(
        "reasons".into(),
        reasons
            .iter()
            .map(|(reason, count)| json!({"reason": reason, "count": count}))
            .collect(),
    );
    value.insert(
        "variants".into(),
        counts
            .iter()
            .filter_map(|counts| {
                let index = counts.variant?;
                let mut value = counts.json();
                let variant = broadcast.variants.get(index as usize)?;
                value.insert("name".into(), json!(variant.name));
                value.insert("winner".into(), json!(broadcast.winner == Some(index)));
                Some(Value::Object(value))
            })
            .collect(),
    );
    let rest = counts
        .iter()
        .find(|counts| broadcast.test_percent.is_some() && counts.tested == Some(false));
    value.insert("rest".into(), json!(rest.map(Counts::json)));
    Ok(Json(Value::Object(value)))
}

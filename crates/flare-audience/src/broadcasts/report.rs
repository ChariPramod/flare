use super::{audience::SUPPRESSED, model::Broadcast};
use crate::input;
use axum::{Json, extract::State};
use flare_core::{
    ApiError, App, Id, Listing, Params, Principal, Result,
    crypto::sha256_hex,
    db::Tx,
    page::{Cursor, PageQuery},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::QueryBuilder;
use uuid::Uuid;

const MAX_LINKS: i64 = 1000;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Type {
    Sent,
    Delivered,
    Opened,
    Clicked,
    Bounced,
    Complained,
    Unsubscribed,
    Suppressed,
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
    r#type: Type,
    email: Option<String>,
    bounce_type: Option<BounceType>,
}

#[derive(sqlx::FromRow)]
struct Recipient {
    contact_id: Uuid,
    message_id: Option<Uuid>,
    email: String,
    open_count: i32,
    click_count: i32,
    bounce: Option<String>,
}

pub async fn recipients(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
    Params(page): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(page, 20)?;
    if filter.bounce_type.is_some() && !matches!(filter.r#type, Type::Bounced) {
        return Err(ApiError::validation(
            "The `bounce_type` filter needs `type=bounced`.",
        ));
    }
    let mut tx = app.tenant(principal.tenant).await?;
    Broadcast::find(&mut tx, id).await?;
    let mut query = QueryBuilder::new(
        "select * from (select r.contact_id, r.message_id, r.status, r.error, r.unsubscribed_at,
            coalesce(m.address, c.email) as email, m.status as delivery, m.sent_at, m.delivered_at, m.opened_at,
            m.clicked_at, m.bounced_at, m.complained_at, coalesce(m.open_count, 0) as open_count,
            coalesce(m.click_count, 0) as click_count,
            (select e.data ->> 'classification' from delivery_events e
                where m.bounced_at is not null and e.message_id = r.message_id and e.type = 'bounced' limit 1) as bounce
         from broadcast_recipients r join contacts c on c.id = r.contact_id
         left join message_recipients m on m.message_id = r.message_id
         where r.broadcast_id = ",
    );
    query.push_bind(id);
    query.push(") recipients where ");
    match filter.r#type {
        Type::Sent => query.push("sent_at is not null"),
        Type::Delivered => query.push("delivered_at is not null"),
        Type::Opened => query.push("opened_at is not null"),
        Type::Clicked => query.push("clicked_at is not null"),
        Type::Bounced => query.push("bounced_at is not null"),
        Type::Complained => query.push("complained_at is not null"),
        Type::Unsubscribed => query.push("unsubscribed_at is not null"),
        Type::Suppressed => query
            .push("(delivery = 'suppressed' or status = 'skipped' and error = ")
            .push_bind(SUPPRESSED)
            .push(")"),
    };
    if let Some(email) = &filter.email {
        query.push(" and email ilike ");
        query.push_bind(input::pattern(email.trim()));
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
        Type::Clicked => links_by_message(&mut tx, &rows.data).await?,
        _ => Vec::new(),
    };
    Ok(Json(rows.map(|row| {
        let mut value = json!({
            "id": row.contact_id,
            "contact_id": row.contact_id,
            "email": row.email,
        });
        match filter.r#type {
            Type::Opened => value["count"] = row.open_count.into(),
            Type::Clicked => {
                value["count"] = row.click_count.into();
                value["clicked_links"] = links
                    .iter()
                    .filter(|(message, _, _)| Some(*message) == row.message_id)
                    .map(|(_, url, clicks)| json!({"url": url, "clicks": clicks}))
                    .collect();
            }
            Type::Bounced => {
                value["bounce_type"] = BounceType::read(row.bounce.as_deref()).into();
            }
            _ => {}
        }
        value
    })))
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

#[derive(sqlx::FromRow)]
struct Counts {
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

impl Counts {
    fn json(&self) -> Map<String, Value> {
        let rate = |part: i64, whole: i64| {
            if whole == 0 {
                Value::Null
            } else {
                ((part as f64 / whole as f64 * 10_000.0).round() / 10_000.0).into()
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

pub async fn statistics(
    State(app): State<App>,
    principal: Principal,
    Id(id): Id,
) -> Result<Json<Value>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let broadcast = Broadcast::find(&mut tx, id).await?;
    let counts: Vec<Counts> = sqlx::query_as(
        "select r.variant, count(*) as recipients,
            count(*) filter (where r.status = 'pending') as pending,
            count(*) filter (where r.status = 'queued') as queued,
            count(*) filter (where r.status = 'skipped') as skipped,
            count(*) filter (where r.status = 'failed') as failed,
            count(*) filter (where r.status = 'canceled') as canceled,
            count(m.sent_at) as sent, count(m.delivered_at) as delivered, count(m.opened_at) as opened,
            count(m.clicked_at) as clicked, count(m.bounced_at) as bounced, count(m.complained_at) as complained,
            count(r.unsubscribed_at) as unsubscribed
         from broadcast_recipients r left join message_recipients m on m.message_id = r.message_id
         where r.broadcast_id = $1 group by grouping sets ((), (r.variant))
         order by grouping(r.variant) desc, r.variant",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let reasons: Vec<(String, i64)> = sqlx::query_as(
        "select error, count(*) from broadcast_recipients
         where broadcast_id = $1 and status in ('skipped', 'failed') and error is not null
         group by error order by count(*) desc, error limit 20",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let mut value = counts.first().map(Counts::json).unwrap_or_default();
    value.insert("object".into(), "broadcast_statistics".into());
    value.insert("broadcast_id".into(), json!(id));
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
            .skip(1)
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
    Ok(Json(Value::Object(value)))
}

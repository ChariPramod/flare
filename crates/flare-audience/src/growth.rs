use axum::{Json, Router, extract::State, routing::get};
use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};
use flare_core::{ApiError, App, Params, Principal, Result, range::window};
use serde::Deserialize;
use serde_json::{Value, json};

const DEFAULT_DAYS: i64 = 30;
const MAX_DAYS: i64 = 366;

pub fn router() -> Router<App> {
    Router::new().route("/contacts/growth", get(growth))
}

#[derive(Deserialize)]
struct Period {
    from: Option<String>,
    to: Option<String>,
}

fn midnight(day: NaiveDate) -> DateTime<Utc> {
    day.and_time(NaiveTime::MIN).and_utc()
}

impl Period {
    fn days(&self, now: DateTime<Utc>) -> Result<(NaiveDate, i64)> {
        let (from, to) = window(self.from.as_deref(), self.to.as_deref())?;
        let last = to
            .map_or(now, |to| to - Duration::microseconds(1))
            .date_naive();
        let first = from.map_or(last - Duration::days(DEFAULT_DAYS - 1), |from| {
            from.date_naive()
        });
        let days = (last - first).num_days() + 1;
        if days < 1 {
            return Err(ApiError::validation("The `from` must be before `to`."));
        }
        if days > MAX_DAYS {
            return Err(ApiError::validation(format!(
                "The period can have at most {MAX_DAYS} days."
            )));
        }
        Ok((first, days))
    }
}

#[derive(sqlx::FromRow)]
struct Day {
    date: NaiveDate,
    subscribed: i64,
    unsubscribed: i64,
}

fn totals(days: &[Day]) -> Value {
    let subscribed: i64 = days.iter().map(|day| day.subscribed).sum();
    let unsubscribed: i64 = days.iter().map(|day| day.unsubscribed).sum();
    json!({"subscribed": subscribed, "unsubscribed": unsubscribed, "net": subscribed - unsubscribed})
}

async fn growth(
    State(app): State<App>,
    principal: Principal,
    Params(period): Params<Period>,
) -> Result<Json<Value>> {
    let (first, length) = period.days(Utc::now())?;
    let start = first - Duration::days(length);
    let end = first + Duration::days(length);
    let mut tx = app.tenant(principal.tenant).await?;
    let days: Vec<Day> = sqlx::query_as(
        "with happened as (
            select c.created_at as at, 'subscribed' as type from contacts c
            where c.created_at >= $1 and c.created_at < $2 and not exists (
                select 1 from contact_events e
                where e.org_id = c.org_id and e.environment_id = c.environment_id and e.contact_id = c.id
                    and e.type = 'unsubscribed' and e.created_at = c.created_at)
            union all
            select e.created_at, e.type from contact_events e
            join contacts c on c.org_id = e.org_id and c.environment_id = e.environment_id and c.id = e.contact_id
            where e.type in ('subscribed', 'unsubscribed') and e.created_at >= $1 and e.created_at < $2
                and e.created_at <> c.created_at and e.created_at is distinct from c.deleted_at),
         counted as (
            select (at at time zone 'UTC')::date as date, count(*) filter (where type = 'subscribed') as subscribed,
                count(*) filter (where type = 'unsubscribed') as unsubscribed
            from happened group by 1)
         select day::date as date, coalesce(c.subscribed, 0) as subscribed, coalesce(c.unsubscribed, 0) as unsubscribed
         from generate_series($3::date, $4::date - 1, interval '1 day') as day
         left join counted c on c.date = day::date order by 1",
    )
    .bind(midnight(start))
    .bind(midnight(end))
    .bind(start)
    .bind(end)
    .fetch_all(&mut *tx)
    .await?;
    let (previous, current) = days.split_at(days.len() / 2);
    let mut before = totals(previous);
    before["from"] = json!(start);
    before["to"] = json!(first - Duration::days(1));
    Ok(Json(json!({
        "object": "contact_growth",
        "from": first,
        "to": end - Duration::days(1),
        "totals": totals(current),
        "previous": before,
        "data": current
            .iter()
            .map(|day| json!({"date": day.date, "subscribed": day.subscribed, "unsubscribed": day.unsubscribed}))
            .collect::<Vec<_>>(),
    })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn days(from: Option<&str>, to: Option<&str>) -> Result<(String, i64)> {
        let now = "2026-12-22T15:00:00Z".parse().unwrap();
        let period = Period {
            from: from.map(Into::into),
            to: to.map(Into::into),
        };
        period
            .days(now)
            .map(|(first, days)| (first.to_string(), days))
    }

    #[test]
    fn periods_are_whole_days() {
        assert_eq!(days(None, None).unwrap(), ("2026-11-23".into(), 30));
        let week = days(Some("2026-12-01"), Some("2026-12-07")).unwrap();
        assert_eq!(week, ("2026-12-01".into(), 7));
        let day = days(Some("2026-12-01T10:00:00Z"), Some("2026-12-01T18:00:00Z"));
        assert_eq!(day.unwrap(), ("2026-12-01".into(), 1));
        assert!(days(Some("2026-12-23"), None).is_err());
        assert!(days(Some("2020-01-01"), None).is_err());
        assert!(days(Some("soon"), None).is_err());
    }
}

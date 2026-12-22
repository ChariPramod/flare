use crate::{
    fields::Fields,
    scope::{SENT_TO, Scope},
};
use axum::{Json, Router, extract::State, routing::get};
use flare_core::{ApiError, App, Params, Principal, Result};
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use std::collections::HashMap;

const COLUMNS: &[(&str, &str)] = &[
    ("sent", "r.sent_at"),
    ("delivered", "r.delivered_at"),
    ("opened", "r.opened_at"),
    ("clicked", "r.clicked_at"),
    ("bounced", "r.bounced_at"),
    ("complained", "r.complained_at"),
];

pub fn router() -> Router<App> {
    Router::new().route("/metrics/heatmap", get(heatmap))
}

async fn heatmap(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<Vec<(String, String)>>,
) -> Result<Json<Value>> {
    let fields = Fields(query);
    let scope = Scope::parse(&fields)?;
    let wanted = fields.one("metric").unwrap_or("opened");
    let (metric, column) = COLUMNS
        .iter()
        .find(|(name, _)| *name == wanted)
        .ok_or_else(|| {
            let names: Vec<&str> = COLUMNS.iter().map(|(name, _)| *name).collect();
            ApiError::validation(format!("`{wanted}` is not a valid value for `metric`."))
                .hint(format!("Use one of: {}.", names.join(", ")))
        })?;
    let mut query = QueryBuilder::<Postgres>::new(
        "select extract(isodow from at)::int as weekday, extract(hour from at)::int as hour,
            count(*) as count from (select ",
    );
    query
        .push(column)
        .push(" at time zone ")
        .push_bind(scope.timezone.name())
        .push(" as at")
        .push(SENT_TO)
        .push(" where ")
        .push(column)
        .push(" is not null");
    scope.push(&mut query);
    query.push(") s group by 1, 2");
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<(i32, i32, i64)> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    let busiest = rows.iter().max_by_key(|(_, _, count)| *count).copied();
    let total: i64 = rows.iter().map(|(_, _, count)| count).sum();
    let known: HashMap<(i32, i32), i64> = rows
        .into_iter()
        .map(|(weekday, hour, count)| ((weekday, hour), count))
        .collect();
    let cell = |weekday: i32, hour: i32, count: i64| json!({"weekday": weekday, "hour": hour, "count": count});
    let mut body = scope.describe("metrics_heatmap");
    body["metric"] = (*metric).into();
    body["total"] = total.into();
    body["busiest"] = json!(busiest.map(|(weekday, hour, count)| cell(weekday, hour, count)));
    body["data"] = (1..=7)
        .flat_map(|weekday| (0..24).map(move |hour| (weekday, hour)))
        .map(|(weekday, hour)| {
            let count = known.get(&(weekday, hour)).copied().unwrap_or(0);
            cell(weekday, hour, count)
        })
        .collect();
    Ok(Json(body))
}

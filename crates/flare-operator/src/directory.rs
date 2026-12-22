use crate::{
    organizations::{Counts, Summary, Usage, read_only, search_pattern, summaries},
    paging::{Counted, window},
};
use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use chrono::{DateTime, Utc};
use flare_core::{
    ApiError, App, Result,
    extract::Params,
    page::{Page, PageQuery},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn router() -> Router<App> {
    Router::new().route("/operator/organizations", get(list))
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Sort {
    #[default]
    Name,
    CreatedAt,
    #[serde(rename = "recipients_30d")]
    Recipients,
    BounceRate,
    ComplaintRate,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Order {
    Asc,
    Desc,
}

#[derive(Deserialize)]
struct Search {
    #[serde(default)]
    search: String,
    #[serde(default)]
    sort: Sort,
    order: Option<Order>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

#[derive(Serialize)]
struct Item {
    object: &'static str,
    #[serde(flatten)]
    summary: Summary,
}

impl Sort {
    fn usage(self, usage: &Usage) -> Option<f64> {
        match self {
            Self::Name | Self::CreatedAt => None,
            Self::Recipients => usage.recipients_30d.map(|count| count as f64),
            Self::BounceRate => usage.bounce_rate,
            Self::ComplaintRate => usage.complaint_rate,
        }
    }

    fn default_order(self) -> Order {
        match self {
            Self::Name => Order::Asc,
            _ => Order::Desc,
        }
    }
}

fn too_slow() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "sort_unavailable",
        "Counting the emails of every organization takes too long right now.",
    )
    .hint("Sort by `name` or `created_at`, or narrow the list with `search`.")
}

fn arrange<K>(
    mut rows: Vec<(Uuid, K)>,
    order: Order,
    compare: fn(&K, &K) -> std::cmp::Ordering,
) -> Vec<Uuid> {
    rows.sort_by(|(_, first), (_, second)| match order {
        Order::Asc => compare(first, second),
        Order::Desc => compare(second, first),
    });
    rows.into_iter().map(|(id, _)| id).collect()
}

async fn list(
    State(app): State<App>,
    Params(query): Params<Search>,
) -> Result<Json<Counted<Item>>> {
    let page = Page::try_from(PageQuery {
        limit: query.limit,
        after: query.after,
        before: query.before,
    })?;
    let pattern = search_pattern(&query.search)?;
    let order = query.order.unwrap_or(query.sort.default_order());
    let mut tx = read_only(&app).await?;
    let found: Vec<(Uuid, DateTime<Utc>)> = sqlx::query_as(
        "select id, created_at from organizations where name ilike $1 or slug ilike $1
         order by lower(name), id",
    )
    .bind(&pattern)
    .fetch_all(&mut *tx)
    .await?;
    let mut counts = None;
    let ids = match query.sort {
        Sort::Name => {
            let ids = found.into_iter().map(|(id, _)| id);
            match order {
                Order::Asc => ids.collect(),
                Order::Desc => ids.rev().collect(),
            }
        }
        Sort::CreatedAt => arrange(found, order, DateTime::cmp),
        sort => {
            let ids: Vec<Uuid> = found.into_iter().map(|(id, _)| id).collect();
            let all = Counts::load(&mut tx, &app, &ids).await?;
            let rows = ids
                .into_iter()
                .map(|id| Some((id, sort.usage(&all.of(id))?)))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(too_slow)?;
            counts = Some(all);
            arrange(rows, order, f64::total_cmp)
        }
    };
    let Counted { listing, total } = window(page, ids, |id| *id)?;
    let counts = match counts {
        Some(counts) => counts,
        None => Counts::load(&mut tx, &app, &listing.data).await?,
    };
    let data = summaries(&mut tx, &listing.data, &counts).await?;
    let data = data.into_iter().map(|summary| Item {
        object: "organization",
        summary,
    });
    Ok(Json(Counted {
        listing: flare_core::page::Listing {
            object: listing.object,
            has_more: listing.has_more,
            data: data.collect(),
        },
        total,
    }))
}

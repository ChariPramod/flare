use super::refused;
use crate::privacy;
use axum::{
    Json, Router,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    routing::get,
};
use chrono::{DateTime, SecondsFormat, Utc};
use flare_core::{
    ApiError, App, Principal, Result,
    v1::{Id, Numbered, NumberedQuery, Params, Rows},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const MAX_EXPORT: i64 = 10_000;
const MAX_SEARCH: usize = 200;
const METHODS: [&str; 7] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

pub fn router() -> Router<App> {
    Router::new()
        .route("/v1/logs", get(list))
        .route("/v1/logs/summary", get(summary))
        .route("/v1/logs/export", get(export))
        .route("/v1/logs/{id}", get(retrieve))
}

#[derive(Serialize, sqlx::FromRow)]
struct Log {
    id: Uuid,
    org_id: Option<Uuid>,
    environment_id: Option<Uuid>,
    key_id: Option<Uuid>,
    actor_id: Option<String>,
    method: String,
    path: String,
    status: i32,
    latency_ms: i32,
    request_body: Option<Value>,
    response_body: Option<Value>,
    created_at: DateTime<Utc>,
    trace_id: Option<String>,
    user_agent: Option<String>,
    key_name: Option<String>,
}

impl Log {
    fn redacted(mut self) -> Self {
        let request = self.request_body.take().unwrap_or_default();
        let response = self.response_body.take().unwrap_or_default();
        let status = u16::try_from(self.status).unwrap_or_default();
        let (request, response) = privacy::bodies(&self.path, status, &request, &response);
        self.request_body = Some(request);
        self.response_body = Some(response);
        self
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Key,
    Dashboard,
}

#[derive(Default, Deserialize)]
pub struct Origin {
    pub api_key_id: Option<Uuid>,
    pub path: Option<String>,
    pub source: Option<Source>,
}

impl Origin {
    pub fn push(&self, query: &mut QueryBuilder<Postgres>) {
        if let Some(id) = self.api_key_id {
            query.push(" and request_logs.key_id = ").push_bind(id);
        }
        match self.source {
            Some(Source::Key) => query.push(" and request_logs.key_id is not null"),
            Some(Source::Dashboard) => query.push(" and request_logs.key_id is null"),
            None => query,
        };
        let Some(path) = &self.path else { return };
        let path = path.clone();
        match path.strip_suffix('*') {
            Some(prefix) => query
                .push(" and starts_with(request_logs.path, ")
                .push_bind(prefix.to_owned())
                .push(")"),
            None => query
                .push(" and ")
                .push_bind(path)
                .push(" in (request_logs.path, request_logs.route)"),
        };
    }
}

#[derive(Deserialize)]
struct Filter {
    #[serde(default)]
    q: String,
    status: Option<i32>,
    status_class: Option<i32>,
    method: Option<String>,
    from: Option<String>,
    to: Option<String>,
}

pub fn instant(field: &str, value: Option<&str>) -> Result<Option<DateTime<Utc>>> {
    let Some(value) = value else {
        return Ok(None);
    };
    DateTime::parse_from_rfc3339(&value.replace(' ', "+"))
        .map(|at| Some(at.to_utc()))
        .map_err(|_| {
            refused(format!(
                "The `{field}` must be a date and time such as `2026-07-01T09:30:00Z`."
            ))
        })
}

impl Filter {
    fn push(&self, query: &mut QueryBuilder<Postgres>) -> Result<()> {
        if self.q.chars().count() > MAX_SEARCH {
            return Err(refused(format!(
                "The `q` can have at most {MAX_SEARCH} characters."
            )));
        }
        if self
            .status
            .is_some_and(|status| !(100..=599).contains(&status))
        {
            return Err(refused("The `status` must be between 100 and 599."));
        }
        if self
            .status_class
            .is_some_and(|class| !(1..=5).contains(&class))
        {
            return Err(refused("The `status_class` must be between 1 and 5."));
        }
        if let Some(method) = &self.method
            && !METHODS.contains(&method.as_str())
        {
            return Err(refused(format!(
                "The `method` must be one of {}.",
                METHODS.join(", ")
            )));
        }
        let text = format!("%{}%", self.q);
        query
            .push(" and (id::text ilike ")
            .push_bind(text.clone())
            .push(" or path ilike ")
            .push_bind(text)
            .push(")");
        if let Some(status) = self.status {
            query.push(" and status = ").push_bind(status);
        }
        if let Some(class) = self.status_class {
            query.push(" and status / 100 = ").push_bind(class);
        }
        if let Some(method) = &self.method {
            query.push(" and method = ").push_bind(method.clone());
        }
        if let Some(from) = instant("from", self.from.as_deref())? {
            query.push(" and created_at >= ").push_bind(from);
        }
        if let Some(to) = instant("to", self.to.as_deref())? {
            query.push(" and created_at <= ").push_bind(to);
        }
        Ok(())
    }
}

async fn find(
    app: &App,
    principal: &Principal,
    filter: &Filter,
    origin: &Origin,
    page: Numbered,
) -> Result<Vec<Log>> {
    let mut query = QueryBuilder::new("select request_logs.*, (select k.name from api_keys k where k.id = request_logs.key_id) as key_name
         from request_logs where true",
    );
    filter.push(&mut query)?;
    origin.push(&mut query);
    query
        .push(" order by created_at desc, id desc limit ")
        .push_bind(page.limit)
        .push(" offset ")
        .push_bind(page.offset());
    let mut tx = app.tenant(principal.tenant).await?;
    let logs: Vec<Log> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(logs)
}

async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
    Params(filter): Params<Filter>,
    Params(origin): Params<Origin>,
) -> Result<Json<Rows<Log>>> {
    let page = Numbered::try_from(page)?;
    let logs = find(&app, &principal, &filter, &origin, page).await?;
    let logs = logs.into_iter().map(Log::redacted).collect();
    Ok(Json(page.rows(logs)))
}

#[derive(Serialize, sqlx::FromRow)]
struct Class {
    status_class: i32,
    count: i64,
}

#[derive(Serialize)]
struct Summary {
    window_hours: u32,
    total: i64,
    classes: Vec<Class>,
}

async fn summary(
    State(app): State<App>,
    principal: Principal,
    Params(origin): Params<Origin>,
) -> Result<Json<Summary>> {
    let mut query = QueryBuilder::new(
        "select status / 100 as status_class, count(*) as count from request_logs
         where created_at > now() - interval '24 hours'",
    );
    origin.push(&mut query);
    query.push(" group by 1 order by 1");
    let mut tx = app.tenant(principal.tenant).await?;
    let classes: Vec<Class> = query.build_query_as().fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(Json(Summary {
        window_hours: 24,
        total: classes.iter().map(|class| class.count).sum(),
        classes,
    }))
}

fn cell(text: &str) -> String {
    let risky = text.trim_start().starts_with(['=', '+', '@', '-']);
    let guard = if risky { "'" } else { "" };
    format!("\"{guard}{}\"", text.replace('"', "\"\""))
}

fn line(log: &Log) -> String {
    let key = log
        .key_id
        .map_or_else(|| "null".into(), |id| id.to_string());
    let created_at = log.created_at.to_rfc3339_opts(SecondsFormat::Millis, true);
    [
        log.id.to_string(),
        log.method.clone(),
        log.path.clone(),
        log.status.to_string(),
        key,
        log.latency_ms.to_string(),
        format!("\"{created_at}\""),
    ]
    .iter()
    .map(|text| cell(text))
    .collect::<Vec<_>>()
    .join(",")
}

async fn export(
    State(app): State<App>,
    principal: Principal,
    Params(page): Params<NumberedQuery>,
    Params(filter): Params<Filter>,
    Params(origin): Params<Origin>,
) -> Result<Response> {
    Numbered::try_from(page)?;
    let page = Numbered {
        page: 1,
        limit: MAX_EXPORT,
    };
    let logs = find(&app, &principal, &filter, &origin, page).await?;
    let lines: Vec<String> =
        std::iter::once("id,method,path,status,key_id,latency_ms,created_at".to_owned())
            .chain(logs.iter().map(line))
            .collect();
    let headers = [
        (header::CONTENT_TYPE, "text/csv; charset=utf-8"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename=\"flare-requests.csv\"",
        ),
    ];
    Ok((headers, lines.join("\r\n")).into_response())
}

async fn retrieve(State(app): State<App>, principal: Principal, Id(id): Id) -> Result<Json<Log>> {
    let mut tx = app.tenant(principal.tenant).await?;
    let log: Log = sqlx::query_as("select request_logs.*, (select k.name from api_keys k where k.id = request_logs.key_id) as key_name
         from request_logs where id = $1",
    )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| ApiError::not_found("Log"))?;
    tx.commit().await?;
    Ok(Json(log.redacted()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_cannot_start_a_formula() {
        assert_eq!(cell("/v1/logs"), "\"/v1/logs\"");
        assert_eq!(cell("=1+1"), "\"'=1+1\"");
        assert_eq!(cell("  @x"), "\"'  @x\"");
        assert_eq!(cell("a \"b\""), "\"a \"\"b\"\"\"");
    }
}

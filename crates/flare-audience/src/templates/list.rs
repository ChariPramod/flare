use super::{Template, hidden};
use crate::{authors::Authors, input};
use axum::{Json, extract::State};
use flare_core::{
    ApiError, App, Listing, Page, Params, Principal, Result,
    page::{Cursor, PageQuery},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const MAX_WITH_HTML: i64 = 20;

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Draft,
    Published,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Sort {
    Name,
    #[default]
    CreatedAt,
    UpdatedAt,
}

impl Sort {
    fn key(self, table: &str) -> String {
        match self {
            Self::Name => format!("lower({table}.name)"),
            Self::CreatedAt => format!("{table}.created_at"),
            Self::UpdatedAt => format!("{table}.updated_at"),
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Order {
    Asc,
    Desc,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Include {
    Html,
}

#[derive(Deserialize)]
pub struct Filter {
    search: Option<String>,
    status: Option<Status>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    sort: Sort,
    order: Option<Order>,
    include: Option<Include>,
    image_id: Option<Uuid>,
}

impl Filter {
    fn push(&self, query: &mut QueryBuilder<Postgres>) -> Result<()> {
        query
            .push(" and email_templates.archived = ")
            .push_bind(self.archived);
        match self.status {
            Some(Status::Draft) => query.push(" and current_version = 0"),
            Some(Status::Published) => query.push(" and current_version > 0"),
            None => query,
        };
        if let Some(image) = self.image_id {
            query
                .push(" and strpos(concat(v.html, draft::text), '/i/' || (select i.token from images i where i.id = ")
                .push_bind(image)
                .push(")) > 0");
        }
        let text = input::text("search", self.search.as_deref().unwrap_or_default(), 200)?;
        if !text.is_empty() {
            let pattern = input::pattern(&text);
            query
                .push(" and (email_templates.name ilike ")
                .push_bind(pattern.clone())
                .push(" or coalesce(v.subject, draft ->> 'subject') ilike ")
                .push_bind(pattern.clone())
                .push(" or case when archived then former_identifier else nullif(identifier, 'tpl-' || email_templates.id) end ilike ")
                .push_bind(pattern)
                .push(")");
        }
        Ok(())
    }

    fn push_page(&self, query: &mut QueryBuilder<Postgres>, page: Page) {
        let order = self.order.unwrap_or(match self.sort {
            Sort::Name => Order::Asc,
            Sort::CreatedAt | Sort::UpdatedAt => Order::Desc,
        });
        let descending = (order == Order::Desc) != matches!(page.cursor, Cursor::Before(_));
        let (comparison, direction) = if descending {
            ("<", "desc")
        } else {
            (">", "asc")
        };
        let key = self.sort.key("email_templates");
        if let Cursor::After(id) | Cursor::Before(id) = page.cursor {
            let other = self.sort.key("c");
            query
                .push(format!(" and ({key}, email_templates.id) {comparison} (select {other}, c.id from email_templates c where c.id = "))
                .push_bind(id)
                .push(")");
        }
        query
            .push(format!(
                " order by {key} {direction}, email_templates.id {direction} limit "
            ))
            .push_bind(page.limit + 1);
    }
}

#[derive(sqlx::FromRow)]
struct Row {
    #[sqlx(flatten)]
    template: Template,
    subject: Option<String>,
    html: Option<String>,
    versions: i64,
    saved_by: Option<Uuid>,
}

impl Row {
    fn json(self, authors: &Authors, with_html: bool) -> Value {
        let mut value = self.template.summary();
        value["archived"] = self.template.archived.into();
        value["subject"] = json!(self.subject);
        value["versions"] = self.versions.into();
        value["saved_by"] = authors.json(self.saved_by);
        if with_html {
            value["html"] = json!(self.html);
        }
        value
    }
}

pub async fn list(
    State(app): State<App>,
    principal: Principal,
    Params(query): Params<PageQuery>,
    Params(filter): Params<Filter>,
) -> Result<Json<Listing<Value>>> {
    let page = input::page(query, 20)?;
    let with_html = filter.include.is_some();
    if with_html && page.limit > MAX_WITH_HTML {
        return Err(ApiError::validation(format!(
            "With `include=html`, the `limit` can be at most {MAX_WITH_HTML}."
        )));
    }
    let mut query = QueryBuilder::new(
        "select email_templates.id, name, identifier, former_identifier, archived, current_version, null::jsonb as draft,
            email_templates.created_at, updated_at, v.created_at as published_at, v.created_by as saved_by,
            nullif(coalesce(v.subject, draft ->> 'subject'), '') as subject,
            (select count(*) from template_versions where template_id = email_templates.id) as versions,
            case when ",
    );
    query.push_bind(with_html).push(concat!(
        " then coalesce(v.html, draft ->> 'html') end as html
         from email_templates left join template_versions v
            on v.template_id = email_templates.id and v.version = email_templates.current_version
         where identifier !~ ",
        hidden!()
    ));
    filter.push(&mut query)?;
    filter.push_page(&mut query, page);
    let mut tx = app.tenant(principal.tenant).await?;
    let rows: Vec<Row> = query.build_query_as().fetch_all(&mut *tx).await?;
    let ids = rows.iter().filter_map(|row| row.saved_by).collect();
    let authors = Authors::load(&app, tx, ids).await?;
    Ok(Json(
        page.finish(rows).map(|row| row.json(&authors, with_html)),
    ))
}

use crate::{audience::Subscriber, model::Channel};
use flare_core::{ApiError, Listing, Page, Result, db::Tx, page::PageQuery};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const LONGEST_SEARCH: usize = 100;

#[derive(Deserialize)]
pub struct Filter {
    search: Option<String>,
    pub topic: Option<String>,
    workflow: Option<String>,
    turned_off: Option<Channel>,
    limit: Option<i64>,
    after: Option<Uuid>,
    before: Option<Uuid>,
}

#[derive(Serialize)]
pub struct Found {
    #[serde(flatten)]
    pub listing: Listing<Value>,
    pub total: i64,
}

impl Filter {
    pub fn members(
        search: Option<String>,
        limit: Option<i64>,
        after: Option<Uuid>,
        before: Option<Uuid>,
    ) -> Self {
        Self {
            search,
            topic: None,
            workflow: None,
            turned_off: None,
            limit,
            after,
            before,
        }
    }

    pub fn page(&self) -> Result<Page> {
        check_search(self.search.as_deref())?;
        Page::try_from(PageQuery {
            limit: self.limit,
            after: self.after,
            before: self.before,
        })
    }

    fn query(&self, columns: &str, topic: Option<Uuid>) -> QueryBuilder<Postgres> {
        let mut query = QueryBuilder::new("select ");
        query.push(columns).push(" from subscribers where true");
        let search = self.search.as_deref().map(str::trim).unwrap_or_default();
        if !search.is_empty() {
            query.push(" and concat_ws(E'\\n', subscribers.subscriber_id, subscribers.profile->>'email', subscribers.profile->>'phone', concat_ws(' ', subscribers.profile->>'firstName', subscribers.profile->>'lastName')) ilike ");
            query.push_bind(pattern(search));
        }
        if let Some(topic) = topic {
            query.push(" and exists (select 1 from topic_subscriptions m where m.org_id = subscribers.org_id and m.environment_id = subscribers.environment_id and m.subscriber_id = subscribers.subscriber_id and m.topic_id = ");
            query.push_bind(topic).push(")");
        }
        if let Some(workflow) = &self.workflow {
            query.push(" and exists (select 1 from workflow_executions e where e.org_id = subscribers.org_id and e.environment_id = subscribers.environment_id and e.subscriber_id = subscribers.subscriber_id and e.workflow_id = ");
            query.push_bind(workflow.clone()).push(")");
        }
        if let Some(channel) = self.turned_off {
            query.push(" and subscribers.preferences->'global' @> ");
            query.push_bind(serde_json::json!({channel.as_str(): false}));
        }
        query
    }
}

pub fn check_search(search: Option<&str>) -> Result<()> {
    match search {
        Some(search) if search.chars().count() > LONGEST_SEARCH || search.contains('\0') => {
            Err(ApiError::validation(format!(
                "The `search` can have at most {LONGEST_SEARCH} characters."
            )))
        }
        _ => Ok(()),
    }
}

pub fn pattern(search: &str) -> String {
    let escaped = search
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{escaped}%")
}

pub async fn matching(
    tx: &mut Tx,
    filter: &Filter,
    topic: Option<Uuid>,
    page: Page,
) -> Result<(Listing<Subscriber>, i64)> {
    let total = filter
        .query("count(*)", topic)
        .build_query_scalar()
        .fetch_one(&mut **tx)
        .await?;
    let mut query = filter.query("subscribers.*", topic);
    page.push(&mut query, "subscribers");
    let people = query.build_query_as().fetch_all(&mut **tx).await?;
    Ok((page.finish(people), total))
}

use crate::error::{ApiError, Result};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

const DEFAULT_LIMIT: i64 = 20;
const MAX_LIMIT: i64 = 100;

#[derive(Clone, Debug, Default, Deserialize)]
pub struct PageQuery {
    pub limit: Option<i64>,
    pub after: Option<Uuid>,
    pub before: Option<Uuid>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cursor {
    Start,
    After(Uuid),
    Before(Uuid),
}

#[derive(Clone, Copy, Debug)]
pub struct Page {
    pub limit: i64,
    pub cursor: Cursor,
}

#[derive(Debug, Serialize)]
pub struct Listing<T> {
    pub object: &'static str,
    pub has_more: bool,
    pub data: Vec<T>,
}

impl TryFrom<PageQuery> for Page {
    type Error = ApiError;

    fn try_from(query: PageQuery) -> Result<Self> {
        let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
        if !(1..=MAX_LIMIT).contains(&limit) {
            return Err(ApiError::validation(
                "The `limit` must be between 1 and 100.",
            ));
        }
        let cursor = match (query.after, query.before) {
            (Some(_), Some(_)) => {
                return Err(ApiError::validation(
                    "Use either `after` or `before`, not both.",
                ));
            }
            (Some(id), None) => Cursor::After(id),
            (None, Some(id)) => Cursor::Before(id),
            (None, None) => Cursor::Start,
        };
        Ok(Self { limit, cursor })
    }
}

impl Page {
    pub fn push(&self, query: &mut QueryBuilder<Postgres>, table: &'static str) {
        let (comparison, id) = match self.cursor {
            Cursor::Start => (None, None),
            Cursor::After(id) => (Some("<"), Some(id)),
            Cursor::Before(id) => (Some(">"), Some(id)),
        };
        if let (Some(comparison), Some(id)) = (comparison, id) {
            query.push(" and (");
            query.push(table);
            query.push(".created_at, ");
            query.push(table);
            query.push(".id) ");
            query.push(comparison);
            query.push(" (select c.created_at, c.id from ");
            query.push(table);
            query.push(" c where c.id = ");
            query.push_bind(id);
            query.push(")");
        }
        let direction = match self.cursor {
            Cursor::Before(_) => "asc",
            _ => "desc",
        };
        query.push(" order by ");
        query.push(table);
        query.push(".created_at ");
        query.push(direction);
        query.push(", ");
        query.push(table);
        query.push(".id ");
        query.push(direction);
        query.push(" limit ");
        query.push_bind(self.limit + 1);
    }

    pub fn finish<T>(&self, mut rows: Vec<T>) -> Listing<T> {
        let has_more = rows.len() as i64 > self.limit;
        rows.truncate(self.limit as usize);
        if matches!(self.cursor, Cursor::Before(_)) {
            rows.reverse();
        }
        Listing {
            object: "list",
            has_more,
            data: rows,
        }
    }
}

impl<T> Listing<T> {
    pub fn map<U>(self, convert: impl FnMut(T) -> U) -> Listing<U> {
        Listing {
            object: self.object,
            has_more: self.has_more,
            data: self.data.into_iter().map(convert).collect(),
        }
    }

    pub fn all(data: Vec<T>) -> Self {
        Self {
            object: "list",
            has_more: false,
            data,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_and_cursors_are_checked() {
        let query = |limit, after, before| PageQuery {
            limit,
            after,
            before,
        };
        assert_eq!(Page::try_from(query(None, None, None)).unwrap().limit, 20);
        assert!(Page::try_from(query(Some(0), None, None)).is_err());
        assert!(Page::try_from(query(Some(101), None, None)).is_err());
        let id = Some(Uuid::new_v4());
        assert!(Page::try_from(query(None, id, id)).is_err());
    }

    #[test]
    fn before_pages_come_back_newest_first() {
        let page = Page {
            limit: 2,
            cursor: Cursor::Before(Uuid::nil()),
        };
        let listing = page.finish(vec![1, 2, 3]);
        assert!(listing.has_more);
        assert_eq!(listing.data, vec![2, 1]);
    }
}

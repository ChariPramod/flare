use flare_core::{ApiError, Page, Result, page::PageQuery};
use std::str::FromStr;
use uuid::Uuid;

const MAX_IDS: usize = 100;

pub struct Fields(pub Vec<(String, String)>);

impl Fields {
    pub fn one(&self, name: &str) -> Option<&str> {
        self.0
            .iter()
            .find(|(field, value)| field == name && !value.is_empty())
            .map(|(_, value)| value.as_str())
    }

    pub fn list(&self, name: &str) -> Vec<String> {
        let array = format!("{name}[]");
        let mut values: Vec<String> = Vec::new();
        for (_, value) in self
            .0
            .iter()
            .filter(|(field, _)| field == name || *field == array)
        {
            for item in value.split(',').map(str::trim) {
                if !item.is_empty() && !values.iter().any(|known| known == item) {
                    values.push(item.to_owned());
                }
            }
        }
        values
    }

    pub fn parsed<T: FromStr>(&self, name: &str, expected: &str) -> Result<Option<T>> {
        self.one(name)
            .map(|value| {
                value
                    .parse()
                    .map_err(|_| ApiError::validation(format!("The `{name}` must be {expected}.")))
            })
            .transpose()
    }

    pub fn flag(&self, name: &str) -> Result<bool> {
        Ok(self.parsed(name, "`true` or `false`")?.unwrap_or(false))
    }

    pub fn ids(&self, name: &str) -> Result<Vec<Uuid>> {
        let values = self.list(name);
        if values.len() > MAX_IDS {
            return Err(ApiError::validation(format!(
                "The `{name}` accepts up to {MAX_IDS} ids."
            )));
        }
        values
            .iter()
            .map(|value| {
                value.parse().map_err(|_| {
                    ApiError::validation(format!("The `{name}` must contain valid UUIDs."))
                })
            })
            .collect()
    }

    pub fn page(&self) -> Result<Page> {
        Page::try_from(PageQuery {
            limit: self.parsed("limit", "a number between 1 and 100")?,
            after: self.parsed("after", "a valid UUID")?,
            before: self.parsed("before", "a valid UUID")?,
        })
    }
}

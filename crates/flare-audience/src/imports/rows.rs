use super::{Plan, Target};
use crate::{
    input,
    properties::{Kind, read_bool},
};
use regex::Regex;
use serde_json::{Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet, btree_map::Entry},
    sync::LazyLock,
};

const MAX_NAME: usize = 200;
const MAX_EXACT_NAME: usize = 120;

pub struct Failure {
    pub line: i64,
    pub email: String,
    pub message: String,
}

#[derive(Default)]
pub struct Row {
    pub first_name: Option<String>,
    pub last_name: Option<String>,
    pub unsubscribed: bool,
    pub properties: Map<String, Value>,
}

impl Row {
    fn absorb(&mut self, later: Self) {
        self.first_name = later.first_name.or(self.first_name.take());
        self.last_name = later.last_name.or(self.last_name.take());
        self.unsubscribed |= later.unsubscribed;
        self.properties.extend(later.properties);
    }

    fn replace(&mut self, later: Self) {
        let unsubscribed = self.unsubscribed || later.unsubscribed;
        *self = later;
        self.unsubscribed = unsubscribed;
    }
}

pub struct Rows<'a> {
    plan: &'a Plan,
    contacts: BTreeMap<String, Row>,
    opt_outs: BTreeSet<String>,
    pub valid: usize,
    pub duplicates: usize,
    pub failures: Vec<Failure>,
}

impl<'a> Rows<'a> {
    pub fn new(plan: &'a Plan) -> Self {
        Self {
            plan,
            contacts: BTreeMap::new(),
            opt_outs: BTreeSet::new(),
            valid: 0,
            duplicates: 0,
            failures: Vec::new(),
        }
    }

    pub fn emails(&self) -> Vec<&str> {
        self.contacts.keys().map(String::as_str).collect()
    }

    pub fn opt_outs(&self) -> usize {
        self.opt_outs.len()
    }

    pub fn add(&mut self, line: i64, cells: &[&str]) {
        match self.plan.parse(cells) {
            Ok((email, row)) => {
                self.valid += 1;
                match self.contacts.entry(email) {
                    Entry::Vacant(entry) => {
                        entry.insert(row);
                    }
                    Entry::Occupied(mut entry) => {
                        self.duplicates += 1;
                        if self.plan.exact {
                            entry.get_mut().replace(row);
                        } else if !self.plan.skip_existing {
                            entry.get_mut().absorb(row);
                        }
                    }
                }
            }
            Err((email, message)) => {
                self.opt_outs.extend(self.plan.opt_out(cells));
                self.fail(line, email, message);
            }
        }
    }

    pub fn fail(&mut self, line: i64, email: String, message: String) {
        self.failures.push(Failure {
            line,
            email,
            message,
        });
    }

    pub fn finish(mut self) -> (Vec<(String, Row)>, Vec<String>) {
        for (email, row) in &mut self.contacts {
            row.unsubscribed |= self.opt_outs.remove(email);
        }
        (
            self.contacts.into_iter().collect(),
            self.opt_outs.into_iter().collect(),
        )
    }
}

fn says_no(text: &str) -> bool {
    text.is_empty() || read_bool(text) == Some(false)
}

fn says_opted_out(text: &str) -> bool {
    static WORDS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)unsubscri|opt(?:ed)?[ -]?out").expect("the pattern is valid")
    });
    read_bool(text) == Some(true) || WORDS.is_match(text)
}

impl Plan {
    fn index(&self, target: &Target) -> Option<usize> {
        self.columns
            .iter()
            .find(|column| column.target == *target)
            .map(|column| column.index)
    }

    fn email(&self, text: &str) -> Option<String> {
        if self.exact {
            input::strict_email(text).ok()
        } else {
            input::email(text).ok()
        }
    }

    fn opt_out(&self, cells: &[&str]) -> Option<String> {
        let answer = cells
            .get(self.index(&Target::Unsubscribed)?)
            .map_or("", |text| text.trim());
        let aligned = self.width.is_none_or(|width| width == cells.len());
        if says_no(answer) && (aligned || !cells.iter().any(|text| says_opted_out(text.trim()))) {
            return None;
        }
        let mapped = self
            .index(&Target::Email)
            .and_then(|index| cells.get(index));
        let others = if aligned { &[][..] } else { cells };
        mapped
            .into_iter()
            .chain(others)
            .find_map(|text| self.email(text.trim()))
    }

    fn parse(&self, cells: &[&str]) -> Result<(String, Row), (String, String)> {
        let at = |index: usize| cells.get(index).map_or("", |text| text.trim());
        let address = self.index(&Target::Email).map_or("", at);
        let refused = |message: String| {
            let shown = address.chars().filter(|c| *c != '\0').take(320).collect();
            (shown, message)
        };
        if let Some(width) = self.width
            && width != cells.len()
        {
            return Err(refused(format!(
                "This row has {} columns, but the header has {width}",
                cells.len()
            )));
        }
        if address.is_empty() {
            return Err(refused("The email address is missing".into()));
        }
        let email = self
            .email(address)
            .ok_or_else(|| refused(format!("“{address:.80}” is not a valid email address")))?;
        let mut row = Row::default();
        for column in &self.columns {
            self.fill(&mut row, &column.target, at(column.index))
                .map_err(refused)?;
        }
        Ok((email, row))
    }

    fn name(&self, field: &str, text: &str) -> Result<Option<String>, String> {
        let most = if self.exact { MAX_EXACT_NAME } else { MAX_NAME };
        input::text(field, text, most)
            .map(|text| Some(text).filter(|text| self.exact || !text.is_empty()))
            .map_err(|error| error.message)
    }

    fn fill(&self, row: &mut Row, target: &Target, text: &str) -> Result<(), String> {
        match target {
            Target::Email => {}
            Target::FirstName => row.first_name = self.name("first_name", text)?,
            Target::LastName => row.last_name = self.name("last_name", text)?,
            Target::Unsubscribed if text.is_empty() => {}
            Target::Unsubscribed => {
                row.unsubscribed = read_bool(text)
                    .filter(|_| {
                        !self.exact
                            || !text.eq_ignore_ascii_case("t") && !text.eq_ignore_ascii_case("f")
                    })
                    .ok_or("Unsubscribed must be yes or no")?;
            }
            Target::Property { key, .. } if text.is_empty() => {
                if self.exact {
                    row.properties.insert(key.clone(), Value::Null);
                }
            }
            Target::Property {
                key,
                kind: Kind::Boolean,
            } if self.exact => {
                let value: bool = text
                    .to_ascii_lowercase()
                    .parse()
                    .map_err(|_| format!("{key} must be true or false"))?;
                row.properties.insert(key.clone(), value.into());
            }
            Target::Property { key, kind } => {
                let value = kind
                    .read(text)
                    .map_err(|message| format!("Invalid `{key}`: {message}"))?;
                row.properties.insert(key.clone(), value);
            }
        }
        Ok(())
    }
}

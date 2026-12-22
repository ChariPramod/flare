use dashmap::DashMap;
use std::sync::LazyLock;

type Labels = (String, String);

pub struct Counter(LazyLock<DashMap<Labels, u64>>);

pub static JOB_RUNS: Counter = Counter::new();
pub static PROVIDER_ATTEMPTS: Counter = Counter::new();

impl Counter {
    const fn new() -> Self {
        Self(LazyLock::new(DashMap::new))
    }

    pub fn add(&self, name: &str, outcome: &str) {
        *self
            .0
            .entry((name.to_owned(), outcome.to_owned()))
            .or_default() += 1;
    }

    pub fn rows(&self) -> Vec<(Labels, u64)> {
        let mut rows: Vec<_> = self
            .0
            .iter()
            .map(|row| (row.key().clone(), *row.value()))
            .collect();
        rows.sort();
        rows
    }
}

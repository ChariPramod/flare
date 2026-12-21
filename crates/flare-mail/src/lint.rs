mod authentication;
mod content;
mod html;
mod spf;

pub use authentication::{authentication, authentication_via};
pub use content::{Input, check};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Severity {
    High,
    Medium,
    Low,
}

impl Severity {
    fn cost(self) -> u8 {
        match self {
            Self::High => 25,
            Self::Medium => 10,
            Self::Low => 4,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Finding {
    pub id: &'static str,
    pub severity: Severity,
    pub title: &'static str,
    pub detail: String,
    pub fix: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Report {
    pub score: u8,
    pub findings: Vec<Finding>,
}

#[derive(Default)]
struct Findings(Vec<Finding>);

impl Findings {
    fn add(
        &mut self,
        id: &'static str,
        severity: Severity,
        title: &'static str,
        detail: impl Into<String>,
        fix: impl Into<String>,
    ) {
        self.0.push(Finding {
            id,
            severity,
            title,
            detail: detail.into(),
            fix: fix.into(),
        });
    }

    fn report(mut self) -> Report {
        self.0.sort_by_key(|finding| finding.severity);
        let score = self.0.iter().fold(100_u8, |score, finding| {
            score.saturating_sub(finding.severity.cost())
        });
        Report {
            score,
            findings: self.0,
        }
    }
}

fn site(host: &str) -> String {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    psl::domain_str(&host).unwrap_or(&host).to_owned()
}

fn same_site(left: &str, right: &str) -> bool {
    site(left) == site(right)
}

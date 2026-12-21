use crate::output::{Output, fields, rows, table, text};
use anyhow::Result;
use clap::{Args, ValueEnum};
use flare_sdk::{Flare, Method};
use serde_json::{Map, Value, json};

const COUNTS: [&str; 9] = [
    "sent",
    "delivered",
    "delivery_delayed",
    "bounced",
    "complained",
    "suppressed",
    "failed",
    "unique_opened",
    "unique_clicked",
];
const RATES: [&str; 5] = [
    "delivery_rate",
    "bounce_rate",
    "complaint_rate",
    "open_rate",
    "click_rate",
];
const COLUMNS: [&str; 6] = [
    "sent",
    "delivered",
    "bounced",
    "complained",
    "delivery_rate",
    "open_rate",
];

#[derive(Clone, Copy, ValueEnum)]
enum Group {
    Day,
    Domain,
    Provider,
    Tag,
    Template,
    Broadcast,
}

impl Group {
    fn dimension(self) -> &'static str {
        match self {
            Self::Day => "period",
            Self::Domain => "domain",
            Self::Provider => "provider",
            Self::Tag => "tag",
            Self::Template => "template",
            Self::Broadcast => "broadcast",
        }
    }

    fn label(self, row: &Value) -> String {
        match self {
            Self::Day => text(&row["period"]).chars().take(10).collect(),
            Self::Domain => text(&row["domain_name"]),
            Self::Provider => text(&row["provider"]),
            Self::Tag => format!("{}={}", text(&row["tag_name"]), text(&row["tag_value"])),
            Self::Template => text(&row["template_name"]),
            Self::Broadcast => text(&row["broadcast_name"]),
        }
    }
}

#[derive(Args)]
pub struct Metrics {
    #[arg(long, value_name = "DATE", help = "First day, such as 2026-12-01")]
    from: Option<String>,
    #[arg(long, value_name = "DATE", help = "Last day")]
    to: Option<String>,
    #[arg(long, value_enum, help = "Split the numbers")]
    by: Option<Group>,
    #[arg(long, help = "Count captured test emails too")]
    include_test: bool,
}

fn number(name: &str, value: &Value) -> String {
    let shown = text(value);
    if name.ends_with("_rate") && !shown.is_empty() {
        format!("{shown}%")
    } else {
        shown
    }
}

pub async fn run(flare: &Flare, output: Output, arguments: Metrics) -> Result<()> {
    let mut query: Map<String, Value> = [
        ("start_date", arguments.from),
        ("end_date", arguments.to),
        (
            "dimensions",
            arguments.by.map(|group| group.dimension().to_owned()),
        ),
    ]
    .into_iter()
    .filter_map(|(name, value)| Some((name.to_owned(), value?.into())))
    .collect();
    if arguments.include_test {
        query.insert("include_sandbox".into(), json!(true));
    }
    let request = flare.request(Method::GET, "/emails/metrics");
    let metrics: Value = request.query(&query)?.send().await?;
    output.show(&metrics, |metrics| {
        let totals = &metrics["totals"];
        let summary: Vec<(String, String)> = COUNTS
            .iter()
            .chain(&RATES)
            .map(|name| (name.replace('_', " "), number(name, &totals[name])))
            .collect();
        let summary: Vec<(&str, String)> = summary
            .iter()
            .map(|(name, value)| (name.as_str(), value.clone()))
            .collect();
        let summary = format!(
            "{} to {}\n\n{}",
            text(&metrics["start_date"]).get(..10).unwrap_or_default(),
            text(&metrics["end_date"]).get(..10).unwrap_or_default(),
            fields(&summary)
        );
        let Some(group) = arguments.by else {
            return summary;
        };
        let lines = rows(metrics)
            .iter()
            .map(|row| {
                let mut line = vec![group.label(row)];
                line.extend(COLUMNS.iter().map(|name| number(name, &row[name])));
                line
            })
            .collect();
        let headers = COLUMNS.map(|name| name.to_uppercase().replace('_', " "));
        let headers: Vec<&str> = std::iter::once("GROUP")
            .chain(headers.iter().map(String::as_str))
            .collect();
        format!("{summary}\n\n{}", table(&headers, lines))
    });
    Ok(())
}

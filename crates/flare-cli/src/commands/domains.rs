use super::{Paging, get, list, post};
use crate::output::{Output, listing, table, text, time};
use anyhow::{Context, Result};
use clap::Subcommand;
use flare_sdk::{Flare, List, NewDomain};
use serde_json::{Value, json};

#[derive(Subcommand)]
pub enum Domains {
    #[command(about = "Add a domain and show the DNS records it needs")]
    Add { name: String },
    #[command(about = "List domains")]
    List(Paging),
    #[command(about = "Check the DNS records of a domain")]
    Verify { domain: String },
    #[command(about = "Show what a domain needs in DNS and what is there now")]
    Dns { domain: String },
}

async fn find(flare: &Flare, domain: String) -> Result<String> {
    if !domain.contains('.') {
        return Ok(domain);
    }
    let mut page = List::new().limit(100);
    loop {
        let domains = flare.domains().list(page).await?;
        if let Some(found) = domains.data.iter().find(|known| known.name == domain) {
            return Ok(found.id.clone());
        }
        let last = domains.data.last().filter(|_| domains.has_more);
        let last =
            last.with_context(|| format!("{domain} is not one of your domains; add it first"))?;
        page = List::new().limit(100).after(&last.id);
    }
}

fn record(record: &Value, needed: &str) -> Vec<String> {
    vec![
        text(&record["record"]),
        text(&record["type"]),
        text(&record["host"]),
        text(&record["priority"]),
        needed.to_owned(),
        text(&record["status"]).replace('_', " "),
        text(&record["value"]),
    ]
}

fn records(domain: &Value) -> String {
    let listed = domain["records"].as_array().into_iter().flatten();
    let recommended = Some(&domain["dmarc"]).filter(|dmarc| dmarc.is_object());
    let shown: Vec<(&Value, &str)> = listed
        .map(|record| match record["record"].as_str() {
            Some("DMARC") => (record, "recommended"),
            _ => (record, "required"),
        })
        .chain(recommended.map(|dmarc| (dmarc, "recommended")))
        .collect();
    let lines = shown
        .iter()
        .map(|(shown, needed)| record(shown, needed))
        .collect();
    let problems: Vec<String> = shown
        .iter()
        .filter(|(record, _)| record["problem"].is_string())
        .map(|(record, _)| format!("{}: {}", text(&record["host"]), text(&record["problem"])))
        .collect();
    let headers = [
        "RECORD", "TYPE", "HOST", "PRIORITY", "NEEDED", "STATUS", "VALUE",
    ];
    let table = table(&headers, lines);
    if problems.is_empty() {
        return table;
    }
    format!("{table}\n\n{}", problems.join("\n"))
}

pub async fn run(flare: &Flare, output: Output, command: Domains) -> Result<()> {
    match command {
        Domains::Add { name } => {
            let domain = flare.domains().create(NewDomain::new(name)).await?;
            output.show(&json!(domain), |domain| {
                format!(
                    "Added {}. Publish these records, then run `flare domains verify {}`.\n\n{}",
                    text(&domain["name"]),
                    text(&domain["name"]),
                    records(domain)
                )
            });
        }
        Domains::List(paging) => {
            let domains = list(flare, "/domains", paging).await?;
            output.show(&domains, |domains| {
                listing(
                    domains,
                    "No domains yet. Add one with `flare domains add example.com`.",
                    &["ID", "NAME", "STATUS", "CREATED"],
                    |domain| {
                        vec![
                            text(&domain["id"]),
                            text(&domain["name"]),
                            text(&domain["status"]),
                            time(&domain["created_at"]),
                        ]
                    },
                )
            });
        }
        Domains::Verify { domain } => {
            let id = find(flare, domain).await?;
            let domain = post(flare, format!("/domains/{id}/verify"), &json!({})).await?;
            output.show(&domain, |domain| {
                format!(
                    "{} is {}\n\n{}",
                    text(&domain["name"]),
                    text(&domain["status"]).replace('_', " "),
                    records(domain)
                )
            });
        }
        Domains::Dns { domain } => {
            let id = find(flare, domain).await?;
            let dns = get(flare, format!("/domains/{id}/dns")).await?;
            output.show(&dns, |dns| {
                let provider = &dns["provider"];
                match (provider["name"].as_str(), provider["url"].as_str()) {
                    (Some(_), Some(_)) => format!(
                        "{}\n\nEdit them at {}: {}",
                        records(dns),
                        text(&provider["name"]),
                        text(&provider["url"])
                    ),
                    _ => records(dns),
                }
            });
        }
    }
    Ok(())
}

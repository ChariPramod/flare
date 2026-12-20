use super::{Paging, get, list, post};
use crate::output::{Output, listing, rows, table, text, time};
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

fn records(records: &Value) -> String {
    let lines = records
        .as_array()
        .into_iter()
        .flatten()
        .map(|record| {
            vec![
                text(&record["type"]),
                text(&record["name"]),
                text(&record["value"]),
                text(&record["priority"]),
                text(&record["status"]),
            ]
        })
        .collect();
    table(&["TYPE", "NAME", "VALUE", "PRIORITY", "STATUS"], lines)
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
                    records(&domain["records"])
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
            post(flare, format!("/domains/{id}/verify"), &json!({})).await?;
            let domain = get(flare, format!("/domains/{id}")).await?;
            output.show(&domain, |domain| {
                format!(
                    "{} is {}\n\n{}",
                    text(&domain["name"]),
                    text(&domain["status"]).replace('_', " "),
                    records(&domain["records"])
                )
            });
        }
        Domains::Dns { domain } => {
            let id = find(flare, domain).await?;
            let dns = get(flare, format!("/domains/{id}/dns")).await?;
            output.show(&dns, |dns| {
                records(if rows(dns).is_empty() {
                    &dns["records"]
                } else {
                    &dns["data"]
                })
            });
        }
    }
    Ok(())
}

use super::{Paging, get, list, post};
use crate::output::{Output, listing, table, text, time};
use anyhow::{Context, Result};
use clap::Subcommand;
use flare_sdk::{Flare, List, Method, NewDomain, segment};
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
    #[command(about = "Print the DNS records as a zone file you can import")]
    Zone { domain: String },
    #[command(about = "Show who sends mail in the name of a domain, from DMARC reports")]
    Dmarc {
        domain: String,
        #[arg(long, default_value_t = 7, value_parser = clap::value_parser!(u32).range(1..=90))]
        days: u32,
    },
}

pub async fn find(flare: &Flare, domain: String) -> Result<String> {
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

fn changes(dns: &Value) -> Vec<String> {
    let records = dns["records"].as_array().into_iter().flatten();
    records
        .filter_map(|record| {
            let place = format!(
                "{} record at {}",
                text(&record["type"]),
                text(&record["host"])
            );
            let mut value = match record["expected"].as_str() {
                Some(_) => text(&record["expected"]),
                None => text(&record["value"]),
            };
            if record["priority"].is_number() {
                value.push_str(&format!(" with priority {}", text(&record["priority"])));
            }
            match record["change"].as_str()? {
                "add" => Some(format!("Add this {place}: {value}")),
                "replace" => Some(format!(
                    "Replace the {place}: {} becomes {value}",
                    text(&record["found"])
                )),
                "remove_others" => Some(format!("Keep one {place} and remove the others: {value}")),
                _ => None,
            }
        })
        .collect()
}

fn dmarc(report: &Value) -> String {
    let summary = &report["summary"];
    let mut lines = vec![format!(
        "{} messages in {} reports: {} passed, {} failed",
        text(&summary["messages"]),
        text(&summary["reports"]),
        text(&summary["pass"]),
        text(&summary["fail"])
    )];
    if report["intake"]["active"] != true {
        lines.push(format!(
            "Flare receives no reports for this domain yet. Add this to its DMARC record: rua=mailto:{}",
            text(&report["intake"]["address"])
        ));
    }
    let sources: Vec<Vec<String>> = report["sources"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|source| {
            [
                "ip",
                "messages",
                "pass",
                "fail",
                "dkim_domains",
                "spf_domains",
            ]
            .map(|name| text(&source[name]))
            .to_vec()
        })
        .collect();
    if !sources.is_empty() {
        let headers = ["SOURCE", "MESSAGES", "PASS", "FAIL", "DKIM", "SPF"];
        lines.push(format!("\n{}", table(&headers, sources)));
    }
    lines.join("\n")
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
            let domain = post(
                flare,
                format!("/domains/{}/verify", segment(&id)?),
                &json!({}),
            )
            .await?;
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
            let dns = get(flare, format!("/domains/{}/dns", segment(&id)?)).await?;
            output.show(&dns, |dns| {
                let provider = &dns["provider"];
                let mut parts = vec![records(dns)];
                let changes = changes(dns);
                if !changes.is_empty() {
                    parts.push(format!("What to change:\n{}", changes.join("\n")));
                }
                if provider["name"].is_string() && provider["url"].is_string() {
                    parts.push(format!(
                        "Edit them at {}: {}",
                        text(&provider["name"]),
                        text(&provider["url"])
                    ));
                }
                parts.join("\n\n")
            });
        }
        Domains::Zone { domain } => {
            let id = find(flare, domain).await?;
            let zone = flare.domains().zone_file(&id).await?;
            output.show(&json!({"zone_file": zone}), |_| zone.trim_end().to_owned());
        }
        Domains::Dmarc { domain, days } => {
            let id = find(flare, domain).await?;
            let request = flare.request(Method::GET, format!("/domains/{}/dmarc", segment(&id)?));
            let report: Value = request.query(&json!({"days": days}))?.send().await?;
            output.show(&report, dmarc);
        }
    }
    Ok(())
}

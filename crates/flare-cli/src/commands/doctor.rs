use super::get;
use crate::{
    config::{self, Saved},
    output::{Output, count, text, time},
};
use anyhow::{Result, ensure};
use flare_sdk::{Error, Flare, List, segment};
use serde_json::{Value, json};
use std::time::Duration;

const PATIENCE: Duration = Duration::from_secs(10);

#[derive(Default)]
struct Report {
    checks: Vec<Value>,
    problems: usize,
}

impl Report {
    fn add(&mut self, name: &str, state: &str, detail: impl Into<String>, fix: &str) {
        let mut check = json!({"name": name, "state": state, "detail": detail.into()});
        if !fix.is_empty() {
            check["fix"] = json!(fix);
        }
        self.checks.push(check);
    }

    fn good(&mut self, name: &str, detail: impl Into<String>) {
        self.add(name, "ok", detail, "");
    }

    fn note(&mut self, name: &str, detail: impl Into<String>, fix: &str) {
        self.add(name, "note", detail, fix);
    }

    fn problem(&mut self, name: &str, detail: impl Into<String>, fix: &str) {
        self.problems += 1;
        self.add(name, "problem", detail, fix);
    }
}

pub async fn run(url: Option<String>, output: Output) -> Result<()> {
    let mut report = Report::default();
    examine(url, &mut report).await;
    let result = json!({"ok": report.problems == 0, "checks": report.checks});
    output.show(&result, |result| {
        let checks = result["checks"].as_array().into_iter().flatten();
        let lines: Vec<String> = checks
            .map(|check| {
                let line = format!(
                    "{:8} {:12} {}",
                    text(&check["state"]),
                    text(&check["name"]),
                    text(&check["detail"])
                );
                match check["fix"].as_str() {
                    Some(_) => format!("{line}\n{:22}Do this: {}", "", text(&check["fix"])),
                    None => line,
                }
            })
            .collect();
        lines.join("\n")
    });
    ensure!(
        report.problems == 0,
        "{} found",
        count(report.problems as u64, "problem")
    );
    Ok(())
}

async fn examine(url: Option<String>, report: &mut Report) {
    let saved = match config::path().and_then(|path| Saved::load(&path)) {
        Ok(saved) => saved,
        Err(error) => {
            report.problem(
                "settings",
                format!("{error:#}"),
                "Fix or delete the settings file, then run `flare login`.",
            );
            return;
        }
    };
    let address = match config::api_url(url, &saved) {
        Ok(address) => address,
        Err(error) => {
            report.problem(
                "address",
                format!("{error:#}"),
                "Pass the address with --api-url, such as https://api.example.com.",
            );
            return;
        }
    };
    let key = config::api_key(&saved);
    let client = Flare::builder(key.as_deref().unwrap_or("none"))
        .base_url(&address)
        .timeout(PATIENCE)
        .retries(1)
        .build();
    let flare = match client {
        Ok(flare) => flare,
        Err(error) => {
            report.problem("address", error.to_string(), "Check the address.");
            return;
        }
    };
    match get(&flare, "/health").await {
        Ok(health) if health["status"] == "ok" => {
            report.good("address", format!("{address} answers"));
        }
        Ok(_) => {
            report.problem(
                "address",
                format!("{address} answers, but it is not a Flare API"),
                "Pass the address of the API with --api-url.",
            );
            return;
        }
        Err(error) => {
            report.problem(
                "address",
                format!("{address}: {error:#}"),
                "Start the server, or pass its address with --api-url.",
            );
            return;
        }
    }
    if key.is_none() {
        report.problem(
            "key",
            "no API key is saved",
            "Run `flare login`, or set FLARE_API_KEY.",
        );
        return;
    }
    let me = match get(&flare, "/me").await {
        Ok(me) => me,
        Err(error) => {
            refused(report, &error);
            return;
        }
    };
    if !identity(report, &me) {
        return;
    }
    domains(report, &flare).await;
    mode(report, &flare).await;
    webhooks(report, &flare).await;
}

fn refused(report: &mut Report, error: &anyhow::Error) {
    let status = error
        .downcast_ref::<Error>()
        .and_then(Error::response)
        .map(|response| response.status);
    let fix = match status {
        Some(401) => {
            "Create a new key on the API keys page of the dashboard, then run `flare login`."
        }
        Some(403) => "Use this key from one of its allowed addresses, or create another key.",
        _ => "Try again in a moment.",
    };
    report.problem("key", format!("{error:#}"), fix);
}

fn identity(report: &mut Report, me: &Value) -> bool {
    let key = &me["api_key"];
    let place = format!(
        "`{}` works in the {} environment of {}",
        text(&key["name"]),
        text(&me["environment"]["name"]),
        text(&me["organization"]["name"])
    );
    let expires = match key["expires_at"].as_str() {
        Some(_) => format!(" until {}", time(&key["expires_at"])),
        None => String::new(),
    };
    report.good("key", format!("{place}{expires}"));
    let complete = match me["permission"].as_str() {
        Some("sending_access") => {
            report.note(
                "permission",
                "this key can only send, so domains and webhooks were not checked",
                "Use a key with full access to check everything.",
            );
            false
        }
        Some("read_only") => {
            report.note(
                "permission",
                "this key can read but not send or change anything",
                "Use a key with full or sending access to send.",
            );
            true
        }
        other => {
            let shown = other.unwrap_or("unknown").replace('_', " ");
            report.good("permission", shown);
            true
        }
    };
    let limits = &me["limits"]["emails"];
    match limits["state"].as_str() {
        Some("suspended") => report.problem(
            "sending",
            "sending is suspended for your organization",
            "Run `flare sending-policy` to see why, then ask your operator to lift it.",
        ),
        Some("approved") if limits["remaining"] == 0 => report.problem(
            "sending",
            format!(
                "the daily limit of {} is used up",
                text(&limits["daily_limit"])
            ),
            "Wait until older emails leave the 24 hour window, or ask your operator for more.",
        ),
        Some("approved") => report.good(
            "sending",
            format!(
                "{} of {} emails left today",
                text(&limits["remaining"]),
                text(&limits["daily_limit"])
            ),
        ),
        _ => report.note(
            "sending",
            "your organization is not approved to send real mail yet",
            "Test mode works now. Ask your operator to approve the organization.",
        ),
    }
    complete
}

async fn domains(report: &mut Report, flare: &Flare) {
    let domains = match flare.domains().list(List::new().limit(100)).await {
        Ok(page) => page.data,
        Err(error) => {
            report.problem("domain", error.to_string(), "Try again in a moment.");
            return;
        }
    };
    let verified: Vec<&str> = domains
        .iter()
        .filter(|domain| domain.status == "verified")
        .map(|domain| domain.name.as_str())
        .collect();
    let Some(first) = domains.first() else {
        report.problem(
            "domain",
            "you have no sending domain",
            "Add one with `flare domains add example.com`.",
        );
        return;
    };
    if verified.is_empty() {
        report.problem(
            "domain",
            format!("{} is not verified", first.name),
            &format!(
                "Run `flare domains dns {}` to see what to change in DNS.",
                first.name
            ),
        );
        return;
    }
    report.good("domain", format!("{} verified", verified.join(", ")));
    for domain in domains.iter().filter(|domain| domain.status != "verified") {
        report.note(
            "domain",
            format!("{} is {}", domain.name, domain.status.replace('_', " ")),
            &format!("Run `flare domains dns {}`.", domain.name),
        );
    }
}

async fn mode(report: &mut Report, flare: &Flare) {
    match get(flare, "/settings").await {
        Ok(settings) => match settings["delivery_mode"].as_str() {
            Some("live") => report.good("mode", "live: emails go to their recipients"),
            Some("redirect") => report.note(
                "mode",
                format!(
                    "test: every email goes to {} instead",
                    text(&settings["redirect_to"])
                ),
                "Choose live delivery in the settings of the environment to send real mail.",
            ),
            _ => report.note(
                "mode",
                "test: emails are kept in the test inbox and not delivered",
                "Choose live delivery in the settings of the environment to send real mail.",
            ),
        },
        Err(error) => report.problem("mode", format!("{error:#}"), "Try again in a moment."),
    }
}

async fn webhook(flare: &Flare, id: &str) -> Result<Value> {
    get(flare, format!("/webhooks/{}/health", segment(id)?)).await
}

async fn webhooks(report: &mut Report, flare: &Flare) {
    let webhooks = match flare.webhooks().list(List::new().limit(100)).await {
        Ok(page) => page.data,
        Err(error) => {
            report.problem("webhooks", error.to_string(), "Try again in a moment.");
            return;
        }
    };
    let mut healthy = 0;
    for known in &webhooks {
        let name = known.endpoint.as_deref().unwrap_or(&known.id);
        let health = match webhook(flare, &known.id).await {
            Ok(health) => health,
            Err(error) => {
                report.problem(
                    "webhook",
                    format!("{name}: {error:#}"),
                    "Try again in a moment.",
                );
                continue;
            }
        };
        let error = &health["last_error"];
        let reason = match error["http_status_code"].as_u64() {
            Some(status) => format!("it answered {status}"),
            None => text(&error["error"]),
        };
        match health["status"].as_str() {
            Some("disabled") if health["disabled_reason"].is_string() => report.problem(
                "webhook",
                format!("{name} was paused: {}", text(&health["disabled_reason"])),
                "Fix the address, then turn the webhook on again in the dashboard.",
            ),
            Some("disabled") => report.note(
                "webhook",
                format!("{name} is turned off"),
                "Turn it on in the dashboard to receive events.",
            ),
            Some("failing" | "degraded") => report.problem(
                "webhook",
                format!(
                    "{name} accepted {}% of events in 24 hours; last time {reason}",
                    text(&health["success_rate"])
                ),
                &format!(
                    "Fix the address, test it with `flare webhooks trigger {}`, then replay what failed.",
                    known.id
                ),
            ),
            _ => healthy += 1,
        }
    }
    if webhooks.is_empty() {
        report.good("webhooks", "you have none");
    } else if healthy > 0 {
        report.good("webhooks", format!("{} working", count(healthy, "webhook")));
    }
}

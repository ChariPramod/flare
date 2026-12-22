pub mod contacts;
pub mod dead_letters;
pub mod doctor;
pub mod domains;
pub mod emails;
pub mod inbox;
pub mod listen;
pub mod login;
pub mod logs;
pub mod metrics;
pub mod operations;
pub mod policy;
pub mod publication;
pub mod request;
pub mod suppressions;
pub mod templates;
pub mod webhooks;
pub mod workflows;

use crate::{
    files,
    output::{Output, count},
};
use anyhow::{Context, Result};
use clap::{Args, ValueEnum};
use flare_sdk::{ExportFormat, Flare, List, Method, Response};
use serde_json::{Value, json};
use std::path::PathBuf;

#[derive(Args)]
pub struct Paging {
    #[arg(long, default_value_t = 20, value_parser = clap::value_parser!(u32).range(1..=100))]
    limit: u32,
    #[arg(long, value_name = "ID", help = "Show what comes after this id")]
    after: Option<String>,
}

impl From<Paging> for List {
    fn from(paging: Paging) -> Self {
        let list = Self::new().limit(paging.limit);
        match paging.after {
            Some(id) => list.after(id),
            None => list,
        }
    }
}

pub fn pair(value: &str) -> Result<(String, String)> {
    let (name, value) = value.split_once('=').context("use NAME=VALUE")?;
    Ok((name.to_owned(), value.to_owned()))
}

pub async fn get(flare: &Flare, path: impl Into<String>) -> Result<Value> {
    Ok(flare.request(Method::GET, path).send().await?)
}

pub async fn list(flare: &Flare, path: &str, paging: Paging) -> Result<Value> {
    let request = flare.request(Method::GET, path);
    Ok(request.query(&List::from(paging))?.send().await?)
}

pub async fn post(flare: &Flare, path: impl Into<String>, body: &Value) -> Result<Value> {
    let request = flare.request(Method::POST, path).retries(0);
    Ok(request.json(body)?.send().await?)
}

#[derive(Clone, Copy, ValueEnum)]
enum Format {
    Csv,
    Jsonl,
}

#[derive(Args)]
#[group(skip)]
pub struct Export {
    #[arg(long, value_enum, default_value = "csv")]
    format: Format,
    #[arg(
        long,
        short,
        value_name = "FILE",
        help = "Write to this file instead of the terminal"
    )]
    output: Option<PathBuf>,
}

impl Export {
    pub fn format(&self) -> ExportFormat {
        match self.format {
            Format::Csv => ExportFormat::Csv,
            Format::Jsonl => ExportFormat::Jsonl,
        }
    }
}

pub async fn save(output: Output, response: Response, export: Export) -> Result<()> {
    let size = files::download(response, export.output.as_deref()).await?;
    if let Some(path) = export.output {
        let name = path.display().to_string();
        output.show(&json!({"file": name, "bytes": size}), |_| {
            format!("Saved {} to {name}", count(size, "byte"))
        });
    }
    Ok(())
}

pub mod domains;
pub mod emails;
pub mod inbox;
pub mod listen;
pub mod login;
pub mod logs;
pub mod metrics;
pub mod webhooks;

use anyhow::Result;
use clap::Args;
use flare_sdk::{Flare, List, Method};
use serde_json::Value;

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

pub async fn get(flare: &Flare, path: impl Into<String>) -> Result<Value> {
    Ok(flare.request(Method::GET, path).send().await?)
}

pub async fn list(flare: &Flare, path: &str, paging: Paging) -> Result<Value> {
    let request = flare.request(Method::GET, path);
    Ok(request.query(&List::from(paging))?.send().await?)
}

pub async fn post(flare: &Flare, path: impl Into<String>, body: &Value) -> Result<Value> {
    let request = flare.request(Method::POST, path);
    Ok(request.json(body)?.send().await?)
}

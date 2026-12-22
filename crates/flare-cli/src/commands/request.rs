use super::pair;
use crate::{
    files,
    output::{Output, line},
};
use anyhow::{Result, ensure};
use clap::Args;
use flare_sdk::{
    Flare, Method,
    header::{CONTENT_LENGTH, CONTENT_TYPE},
};
use serde_json::{Map, Value};
use std::path::PathBuf;

#[derive(Args)]
pub struct Request {
    #[arg(value_parser = method, help = "GET, POST, PUT, PATCH or DELETE")]
    method: Method,
    #[arg(help = "Path of the API, such as `/emails`")]
    path: String,
    #[arg(long, short, value_name = "NAME=VALUE", value_parser = pair, help = "A query parameter; repeat it for more")]
    query: Vec<(String, String)>,
    #[arg(
        long,
        short,
        value_name = "FILE",
        help = "JSON body; `-` reads it from the input"
    )]
    file: Option<PathBuf>,
    #[arg(long, value_name = "KEY", value_parser = idempotency_key, help = "The same key never does it twice")]
    idempotency_key: Option<String>,
}

fn method(value: &str) -> Result<Method, String> {
    match value.to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PUT" => Ok(Method::PUT),
        "PATCH" => Ok(Method::PATCH),
        "DELETE" => Ok(Method::DELETE),
        _ => Err("use GET, POST, PUT, PATCH or DELETE".into()),
    }
}

pub fn idempotency_key(value: &str) -> Result<String, String> {
    if (1..=256).contains(&value.len()) && !value.chars().any(char::is_control) {
        return Ok(value.to_owned());
    }
    Err("use between 1 and 256 characters on one line".into())
}

pub async fn run(flare: &Flare, output: Output, arguments: Request) -> Result<()> {
    ensure!(
        arguments.path.starts_with('/') && !arguments.path.contains(['?', '#']),
        "the path must start with `/`; pass query values with `--query name=value`"
    );
    let query: Map<String, Value> = arguments
        .query
        .into_iter()
        .map(|(name, value)| (name, value.into()))
        .collect();
    let reads = arguments.method == Method::GET;
    let mut request = flare
        .request(arguments.method, arguments.path)
        .query(&query)?;
    if !reads {
        request = request.retries(0);
    }
    if let Some(path) = &arguments.file {
        request = request.json(&files::read_json(path)?)?;
    }
    if arguments.idempotency_key.is_some() {
        request = request.idempotency_key(arguments.idempotency_key);
    }
    let response = request.response().await?;
    let status = response.status();
    let header = |name| {
        response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
    };
    if status.as_u16() == 204 || header(CONTENT_LENGTH) == Some("0") {
        if !output.json {
            line(&format!("Done ({status})"));
        }
        return Ok(());
    }
    if !header(CONTENT_TYPE).is_some_and(|kind| kind.starts_with("application/json")) {
        files::download(response, None).await?;
        return Ok(());
    }
    let answer: Value = response.json().await?;
    output.show(&answer, |answer| format!("{answer:#}"));
    Ok(())
}

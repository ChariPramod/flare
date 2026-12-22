use crate::{
    config::{self, Saved},
    output::Output,
};
use anyhow::{Context, Result, ensure};
use flare_sdk::{Error, Flare, List};
use serde_json::json;
use std::io::{IsTerminal, stdin};

pub async fn run(url: Option<String>, output: Output) -> Result<()> {
    let path = config::path()?;
    let saved = Saved::load(&path)?;
    let base_url = config::api_url(url, &saved)?;
    let api_key = read_key()?;
    let flare = Flare::builder(&api_key).base_url(&base_url).build()?;
    match flare.domains().list(List::new().limit(1)).await {
        Ok(_) => {}
        Err(Error::Api(response)) if response.name == "restricted_api_key" => {}
        Err(error) => return Err(error.into()),
    }
    Saved {
        base_url: Some(base_url.clone()),
        api_key: Some(api_key),
        ..saved
    }
    .save(&path)?;
    let path = path.display().to_string();
    output.show(&json!({"api_url": base_url, "config": path}), |_| {
        format!("Signed in to {base_url}. The key is saved in {path}.")
    });
    Ok(())
}

fn read_key() -> Result<String> {
    let key = if stdin().is_terminal() {
        rpassword::prompt_password("API key: ").context("could not read the API key")?
    } else {
        let mut line = String::new();
        stdin().read_line(&mut line)?;
        line
    };
    let key = key.trim().to_owned();
    ensure!(
        key.starts_with("fl_"),
        "that is not a Flare API key; keys start with `fl_`"
    );
    Ok(key)
}

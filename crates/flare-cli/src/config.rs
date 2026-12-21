use anyhow::{Context, Result, ensure};
use flare_sdk::Flare;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, DirBuilder, OpenOptions},
    io::{ErrorKind, Write},
    os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};

const LOCAL_API: &str = "http://localhost:4000";

#[derive(Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Saved {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub webhook_secret: Option<String>,
}

pub fn path() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("FLARE_CONFIG") {
        return Ok(path.into());
    }
    let home = std::env::home_dir().context("could not find your home directory")?;
    Ok(home.join(".config/flare/config.json"))
}

impl Saved {
    pub fn load(path: &Path) -> Result<Self> {
        let metadata = match fs::metadata(path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(error) => {
                return Err(error).with_context(|| format!("could not read {}", path.display()));
            }
        };
        ensure!(
            metadata.permissions().mode() & 0o077 == 0,
            "{path} can be read by other users; run `chmod 600 {path}`",
            path = path.display()
        );
        let content = fs::read(path)?;
        serde_json::from_slice(&content)
            .with_context(|| format!("{} is not valid JSON", path.display()))
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        if let Some(directory) = path.parent() {
            DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(directory)
                .with_context(|| format!("could not create {}", directory.display()))?;
        }
        let staging = path.with_extension(format!("{}.tmp", std::process::id()));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staging)
            .with_context(|| format!("could not write {}", staging.display()))?;
        writeln!(file, "{}", serde_json::to_string_pretty(self)?)?;
        fs::rename(&staging, path)?;
        Ok(())
    }
}

pub fn api_url(flag: Option<String>, saved: &Saved) -> String {
    flag.or_else(|| saved.base_url.clone())
        .unwrap_or_else(|| LOCAL_API.into())
}

pub fn connect(url: Option<String>) -> Result<Flare> {
    let saved = Saved::load(&path()?)?;
    let api_key = std::env::var("FLARE_API_KEY")
        .ok()
        .filter(|key| !key.is_empty())
        .or_else(|| saved.api_key.clone())
        .context("sign in with `flare login` or set FLARE_API_KEY")?;
    Ok(Flare::builder(api_key)
        .base_url(api_url(url, &saved))
        .build()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_file_is_private_and_a_loose_one_is_refused() {
        let directory =
            std::env::temp_dir().join(format!("flare-cli-config-{}", std::process::id()));
        let path = directory.join("nested/config.json");
        assert_eq!(Saved::load(&path).unwrap(), Saved::default());
        let saved = Saved {
            base_url: Some("https://api.example.com".into()),
            api_key: Some("fl_test".into()),
            webhook_secret: None,
        };
        saved.save(&path).unwrap();
        saved.save(&path).unwrap();
        let mode = fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
        assert_eq!(Saved::load(&path).unwrap(), saved);
        assert!(fs::read_to_string(&path).unwrap().contains("\"baseUrl\""));
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(Saved::load(&path).is_err());
        fs::remove_dir_all(directory).unwrap();
    }
}

use crate::files;
use anyhow::{Context, Result, ensure};
use flare_sdk::Flare;
use reqwest::Url;
use serde::{Deserialize, Serialize};
use std::{
    fs::DirBuilder,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};

const LOCAL_API: &str = "http://localhost:4000";
const LARGEST_FILE: u64 = 64 * 1024;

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
        let Some(content) = files::read_private(path, LARGEST_FILE)? else {
            return Ok(Self::default());
        };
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
        let content = format!("{}\n", serde_json::to_string_pretty(self)?);
        files::replace(path, content.as_bytes(), 0o600)
    }
}

pub fn api_url(flag: Option<String>, saved: &Saved) -> Result<String> {
    let address = flag
        .or_else(|| saved.base_url.clone())
        .unwrap_or_else(|| LOCAL_API.into());
    let url = Url::parse(&address).with_context(|| format!("{address} is not an address"))?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && local),
        "the API address must start with https://, unless it is this computer"
    );
    ensure!(
        url.username().is_empty() && url.password().is_none(),
        "the API address cannot contain a user name or password"
    );
    ensure!(
        url.path() == "/" && url.query().is_none() && url.fragment().is_none(),
        "the API address cannot contain a path"
    );
    Ok(url.origin().ascii_serialization())
}

pub fn api_key(saved: &Saved) -> Option<String> {
    std::env::var("FLARE_API_KEY")
        .ok()
        .filter(|key| !key.is_empty())
        .or_else(|| saved.api_key.clone())
}

pub fn connect(url: Option<String>) -> Result<Flare> {
    let saved = Saved::load(&path()?)?;
    let api_key = api_key(&saved).context("sign in with `flare login` or set FLARE_API_KEY")?;
    Ok(Flare::builder(api_key)
        .base_url(api_url(url, &saved)?)
        .build()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};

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
        saved.save(&path).unwrap();
        let link = directory.join("link.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        let problem = Saved::load(&link).unwrap_err().to_string();
        assert!(problem.contains("is a link"), "{problem}");
        assert!(Saved::load(&directory).is_err());
        files::replace(&path, &vec![b' '; 70_000], 0o600).unwrap();
        let problem = Saved::load(&path).unwrap_err().to_string();
        assert!(problem.contains("larger than"), "{problem}");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_key_only_travels_over_a_safe_address() {
        let check = |address: &str| api_url(Some(address.into()), &Saved::default());
        assert_eq!(
            check("https://api.example.com/").unwrap(),
            "https://api.example.com"
        );
        assert_eq!(
            check("http://127.0.0.1:4000").unwrap(),
            "http://127.0.0.1:4000"
        );
        assert!(check("http://api.example.com").is_err());
        assert!(check("https://user:pass@api.example.com").is_err());
        assert!(check("https://api.example.com/v1").is_err());
        assert!(check("ftp://localhost").is_err());
    }
}

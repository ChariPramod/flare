use super::{get, post};
use crate::{
    files,
    output::{Output, clean, table, text},
};
use anyhow::{Context, Result, bail, ensure};
use clap::{Args, Subcommand};
use flare_sdk::{Error, Flare, List, Method, segment};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use similar::TextDiff;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::{Path, PathBuf},
};

const SEEN: &str = ".flare-templates.json";
const DETAILS: &str = "template.json";
const HTML: &str = "index.html";
const PLAIN: &str = "index.txt";

#[derive(Subcommand)]
pub enum Templates {
    #[command(about = "Save every template as files, one folder each")]
    Pull(Pull),
    #[command(about = "Send the templates that changed back to Flare")]
    Push(Push),
}

#[derive(Args)]
pub struct Pull {
    #[arg(default_value = "templates")]
    dir: PathBuf,
    #[arg(long, help = "Overwrite files you changed since the last pull")]
    force: bool,
}

#[derive(Args)]
pub struct Push {
    #[arg(default_value = "templates")]
    dir: PathBuf,
    #[arg(long, help = "Show what would change, line by line, and stop")]
    dry_run: bool,
    #[arg(
        long,
        help = "Overwrite templates that changed in Flare since the last pull"
    )]
    force: bool,
    #[arg(long, help = "Also publish, so that new emails use the new version")]
    publish: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Variable {
    key: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    fallback_value: Value,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Details {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    reply_to: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    variables: Vec<Variable>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
struct Template {
    details: Details,
    html: String,
    text: Option<String>,
}

struct Remote {
    id: String,
    template: Template,
    unpublished: bool,
}

impl Template {
    fn key(&self) -> Result<&str> {
        let details = &self.details;
        let key = details.alias.as_deref().or(details.id.as_deref());
        key.with_context(|| {
            format!(
                "`{}` has no alias; add one to its {DETAILS}",
                clean(&details.name)
            )
        })
    }

    fn fingerprint(&self) -> Result<String> {
        let digest = Sha256::digest(serde_json::to_vec(self)?);
        Ok(digest.iter().map(|byte| format!("{byte:02x}")).collect())
    }

    fn details_text(&self) -> Result<String> {
        Ok(format!(
            "{}\n",
            serde_json::to_string_pretty(&self.details)?
        ))
    }

    fn body(&self) -> Value {
        let details = &self.details;
        json!({
            "name": details.name,
            "alias": details.alias,
            "from": details.from,
            "subject": details.subject,
            "reply_to": Some(&details.reply_to).filter(|list| !list.is_empty()),
            "variables": details.variables,
            "html": self.html,
            "text": self.text,
        })
    }

    fn load(folder: &Path) -> Result<Option<Self>> {
        let read = |name: &str| match fs::symlink_metadata(folder.join(name)) {
            Ok(_) => files::read_text(&folder.join(name)).map(Some),
            Err(_) => Ok(None),
        };
        let Some(details) = read(DETAILS)? else {
            return Ok(None);
        };
        let name = folder.join(DETAILS).display().to_string();
        let details = serde_json::from_str(&details)
            .with_context(|| format!("{name} is not a template description"))?;
        let html =
            read(HTML)?.with_context(|| format!("{} is missing", folder.join(HTML).display()))?;
        Ok(Some(Self {
            details,
            html,
            text: read(PLAIN)?,
        }))
    }

    fn save(&self, folder: &Path) -> Result<()> {
        fs::create_dir_all(folder)
            .with_context(|| format!("could not create {}", folder.display()))?;
        files::replace(&folder.join(HTML), self.html.as_bytes(), 0o644)?;
        let plain = folder.join(PLAIN);
        match &self.text {
            Some(text) => files::replace(&plain, text.as_bytes(), 0o644)?,
            None if plain.exists() => fs::remove_file(&plain)
                .with_context(|| format!("could not remove {}", plain.display()))?,
            None => {}
        }
        files::replace(
            &folder.join(DETAILS),
            self.details_text()?.as_bytes(),
            0o644,
        )
    }

    fn difference(&self, old: Option<&Self>, key: &str) -> Result<String> {
        let before = match old {
            Some(old) => old.details_text()?,
            None => String::new(),
        };
        let plain = |template: &Self| template.text.clone().unwrap_or_default();
        let parts = [
            (DETAILS, before, self.details_text()?),
            (
                HTML,
                old.map(|old| old.html.clone()).unwrap_or_default(),
                self.html.clone(),
            ),
            (PLAIN, old.map(plain).unwrap_or_default(), plain(self)),
        ];
        let mut shown = String::new();
        for (file, old, new) in parts {
            if old != new {
                let name = format!("{key}/{file}");
                let difference = TextDiff::from_lines(&old, &new);
                let unified = difference.unified_diff().header(&name, &name).to_string();
                shown.push_str(&unified);
            }
        }
        Ok(shown)
    }
}

fn is_name(key: &str) -> bool {
    (1..=100).contains(&key.len())
        && key.starts_with(|first: char| first.is_ascii_alphanumeric())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn typed(kind: &str, fallback: &Value) -> Value {
    match fallback.as_str() {
        Some(text) if kind != "string" => {
            serde_json::from_str(text).unwrap_or_else(|_| fallback.clone())
        }
        _ => fallback.clone(),
    }
}

fn remote(template: &Value) -> Result<Remote> {
    let field = |name: &str| template[name].as_str().map(str::to_owned);
    let id = field("id").context("a template has no id")?;
    let alias = field("alias");
    let variables = template["variables"].as_array().into_iter().flatten();
    let reply_to = template["reply_to"].as_array().into_iter().flatten();
    let details = Details {
        id: alias.is_none().then(|| id.clone()),
        name: field("name").unwrap_or_default(),
        alias,
        from: field("from"),
        subject: field("subject"),
        reply_to: reply_to
            .filter_map(|address| address.as_str().map(str::to_owned))
            .collect(),
        variables: variables
            .map(|variable| {
                let kind = variable["type"].as_str().unwrap_or("string").to_owned();
                Variable {
                    key: variable["key"].as_str().unwrap_or_default().to_owned(),
                    fallback_value: typed(&kind, &variable["fallback_value"]),
                    kind,
                }
            })
            .collect(),
    };
    Ok(Remote {
        id,
        template: Template {
            details,
            html: field("html").unwrap_or_default(),
            text: field("text"),
        },
        unpublished: template["has_unpublished_versions"] == true || template["status"] == "draft",
    })
}

async fn fetch(flare: &Flare, key: &str) -> Result<Option<Remote>> {
    let path = format!("/templates/{}", segment(key)?);
    match flare.request(Method::GET, path).send::<Value>().await {
        Ok(template) => remote(&template).map(Some),
        Err(Error::Api(response)) if response.status == 404 => Ok(None),
        Err(error) => Err(error.into()),
    }
}

struct Seen {
    path: PathBuf,
    environment: String,
    all: BTreeMap<String, BTreeMap<String, String>>,
}

impl Seen {
    async fn open(flare: &Flare, dir: &Path) -> Result<Self> {
        let me = get(flare, "/me").await?;
        let environment = me["environment"]["id"].as_str();
        let path = dir.join(SEEN);
        let all = if path.exists() {
            serde_json::from_value(files::read_json(&path)?)
                .with_context(|| format!("{} was changed by hand", path.display()))?
        } else {
            BTreeMap::new()
        };
        Ok(Self {
            path,
            environment: environment
                .context("the API did not name your environment")?
                .to_owned(),
            all,
        })
    }

    fn knows(&self, key: &str, template: &Template) -> Result<bool> {
        let known = self.all.get(&self.environment);
        let known = known.and_then(|templates| templates.get(key));
        Ok(known == Some(&template.fingerprint()?))
    }

    fn remember(&mut self, key: &str, template: &Template) -> Result<()> {
        let templates = self.all.entry(self.environment.clone()).or_default();
        templates.insert(key.to_owned(), template.fingerprint()?);
        Ok(())
    }

    fn save(&self) -> Result<()> {
        let content = format!("{}\n", serde_json::to_string_pretty(&self.all)?);
        files::replace(&self.path, content.as_bytes(), 0o644)
    }
}

async fn pull(flare: &Flare, output: Output, arguments: Pull) -> Result<()> {
    let mut found = Vec::new();
    let mut names = HashSet::new();
    let mut page = List::new().limit(100);
    loop {
        let templates = flare.templates().list(page).await?;
        for listed in &templates.data {
            let Some(remote) = fetch(flare, &listed.id).await? else {
                continue;
            };
            let key = remote.template.key()?.to_owned();
            ensure!(
                is_name(&key),
                "`{}` cannot be the name of a folder",
                clean(&key)
            );
            ensure!(
                names.insert(key.to_lowercase()),
                "two templates would share the folder `{key}`; change one alias"
            );
            found.push((key, remote.template));
        }
        match templates.data.last().filter(|_| templates.has_more) {
            Some(last) => page = List::new().limit(100).after(&last.id),
            None => break,
        }
    }
    fs::create_dir_all(&arguments.dir)
        .with_context(|| format!("could not create {}", arguments.dir.display()))?;
    let mut seen = Seen::open(flare, &arguments.dir).await?;
    let mut shown = Vec::new();
    let mut edited = Vec::new();
    for (key, template) in &found {
        let folder = arguments.dir.join(key);
        let state = match Template::load(&folder) {
            Ok(None) => "new",
            Ok(Some(local)) if local == *template => "same",
            Ok(Some(local)) if seen.knows(key, &local)? => "updated",
            _ => {
                edited.push(key.as_str());
                "overwritten"
            }
        };
        shown.push(json!({"template": key, "result": state}));
    }
    ensure!(
        edited.is_empty() || arguments.force,
        "you changed {} since the last pull; push it, or pass --force to lose those changes",
        edited.join(", ")
    );
    for (key, template) in &found {
        template.save(&arguments.dir.join(key))?;
        seen.remember(key, template)?;
    }
    seen.save()?;
    output.show(&json!({"data": shown}), |pulled| {
        listed(pulled, "No templates yet.", "result")
    });
    Ok(())
}

fn listed(value: &Value, empty: &str, state: &str) -> String {
    let lines: Vec<Vec<String>> = crate::output::rows(value)
        .iter()
        .map(|row| vec![text(&row["template"]), text(&row[state])])
        .collect();
    if lines.is_empty() {
        return empty.to_owned();
    }
    table(&["TEMPLATE", "RESULT"], lines)
}

struct Change {
    key: String,
    local: Template,
    remote: Option<Remote>,
    conflict: bool,
}

impl Change {
    fn state(&self) -> &'static str {
        match &self.remote {
            None => "new",
            Some(remote) if remote.template == self.local => "same",
            Some(_) => "changed",
        }
    }
}

async fn compare(flare: &Flare, dir: &Path, seen: &Seen) -> Result<Vec<Change>> {
    let mut folders: Vec<PathBuf> = fs::read_dir(dir)
        .with_context(|| format!("could not read {}", dir.display()))?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<_, _>>()?;
    folders.sort();
    let mut keys = HashSet::new();
    let mut changes = Vec::new();
    for folder in folders.iter().filter(|folder| folder.is_dir()) {
        let Some(local) = Template::load(folder)? else {
            continue;
        };
        let key = local.key()?.to_owned();
        ensure!(is_name(&key), "`{}` is not an alias", clean(&key));
        ensure!(
            keys.insert(key.clone()),
            "two folders describe the template `{key}`"
        );
        let remote = fetch(flare, &key).await?;
        if remote.is_none() && local.details.alias.is_none() {
            bail!("the template `{key}` does not exist; replace its `id` with an `alias`");
        }
        let conflict = match &remote {
            Some(remote) => remote.template != local && !seen.knows(&key, &remote.template)?,
            None => false,
        };
        changes.push(Change {
            key,
            local,
            remote,
            conflict,
        });
    }
    Ok(changes)
}

async fn push(flare: &Flare, output: Output, arguments: Push) -> Result<()> {
    ensure!(
        arguments.dir.is_dir(),
        "{} does not exist; run `flare templates pull` first",
        arguments.dir.display()
    );
    let mut seen = Seen::open(flare, &arguments.dir).await?;
    let changes = compare(flare, &arguments.dir, &seen).await?;
    if arguments.dry_run {
        return preview(output, &changes);
    }
    let conflicts: Vec<&str> = changes
        .iter()
        .filter(|change| change.conflict)
        .map(|change| change.key.as_str())
        .collect();
    ensure!(
        conflicts.is_empty() || arguments.force,
        "{} changed in Flare since your last pull. See the difference with `--dry-run`, then pull, or pass --force to replace it. Nothing was pushed",
        conflicts.join(", ")
    );
    let mut results = Vec::new();
    for change in changes {
        let state = change.state();
        let (id, mut unpublished) = match &change.remote {
            Some(remote) => (remote.id.clone(), remote.unpublished),
            None => (String::new(), true),
        };
        let id = match state {
            "new" => {
                let created = post(flare, "/templates", &change.local.body()).await?;
                text(&created["id"])
            }
            "changed" => {
                let path = format!("/templates/{}", segment(&id)?);
                let request = flare.request(Method::PATCH, path).retries(0);
                request.json(&change.local.body())?.send::<Value>().await?;
                unpublished = true;
                id
            }
            _ => id,
        };
        let stored = fetch(flare, &id).await?;
        let stored = stored.context("the template disappeared while it was pushed")?;
        seen.remember(&change.key, &stored.template)?;
        seen.save()?;
        let publish = arguments.publish && unpublished;
        if publish {
            let path = format!("/templates/{}/publish", segment(&id)?);
            post(flare, path, &json!({})).await?;
        }
        let result = match (state, publish) {
            ("same", true) => "published".to_owned(),
            (state, true) => format!("{state}, published"),
            ("same", false) => "same".to_owned(),
            (state, false) => format!("{state}, not published"),
        };
        results.push(json!({"template": change.key, "result": result, "change": state, "published": publish}));
    }
    output.show(&json!({"data": results}), |pushed| {
        listed(pushed, "No templates in this folder.", "result")
    });
    Ok(())
}

fn preview(output: Output, changes: &[Change]) -> Result<()> {
    let mut shown = Vec::new();
    for change in changes {
        let old = change.remote.as_ref().map(|remote| &remote.template);
        shown.push(json!({
            "template": change.key,
            "change": change.state(),
            "changed_in_flare": change.conflict,
            "diff": change.local.difference(old, &change.key)?,
        }));
    }
    output.show(&json!({"dry_run": true, "data": shown}), |preview| {
        let mut parts = vec![listed(preview, "No templates in this folder.", "change")];
        for change in crate::output::rows(preview) {
            if change["changed_in_flare"] == true {
                parts.push(format!(
                    "{} changed in Flare since your last pull. A push needs --force.",
                    text(&change["template"])
                ));
            }
            let difference = change["diff"].as_str().unwrap_or_default();
            if !difference.is_empty() {
                let lines: Vec<String> = difference.lines().map(clean).collect();
                parts.push(lines.join("\n"));
            }
        }
        parts.push("Nothing was changed.".into());
        parts.join("\n\n")
    });
    Ok(())
}

pub async fn run(flare: &Flare, output: Output, command: Templates) -> Result<()> {
    match command {
        Templates::Pull(arguments) => pull(flare, output, arguments).await,
        Templates::Push(arguments) => push(flare, output, arguments).await,
    }
}

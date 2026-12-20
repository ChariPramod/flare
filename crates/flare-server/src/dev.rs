use crate::{
    server::{Options, Server},
    startup,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use flare_core::{
    App,
    config::Config,
    crypto::{new_api_key, random_bytes, sha256_hex},
    db,
};
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

const DIRECTORY: &str = ".data";
const DATABASE: &str = "postgres://flare:flare_dev@127.0.0.1:55440/flare";
const ORGANIZATION: &str = "local-development";
const PORTS: [(&str, u16); 3] = [
    ("PORT", 4000),
    ("SUBMISSION_SMTP_PORT", 2587),
    ("INBOUND_SMTP_PORT", 2525),
];
const PORTS_TRIED: u16 = 100;
const PROBE_TIMEOUT: Duration = Duration::from_millis(200);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Secrets {
    path: PathBuf,
    pub jwt_secret: String,
    pub encryption_key: String,
    pub api_key: String,
}

pub async fn run() -> Result<()> {
    let mut env: HashMap<String, String> = std::env::vars()
        .filter(|(_, value)| !value.is_empty())
        .collect();
    ensure!(
        env.get("NODE_ENV").map(String::as_str) != Some("production"),
        "`flare-server dev` refuses to run with NODE_ENV=production; use `flare-server serve`"
    );
    startup::init_logs(false);
    let moved = choose_ports(&mut env)?;
    let directory = std::env::current_dir()?.join(DIRECTORY);
    let mut secrets = Secrets::load(&directory)?;
    let config = Config::from_map(environment(env, &directory, &secrets))?;
    let stop = startup::stop_on_signals()?;
    let app = App::connect(config)
        .await
        .context("start PostgreSQL with scripts/rust-db.sh or set DATABASE_URL")?;
    for name in db::migrate(&app.db).await? {
        println!("Applied {name}");
    }
    let created = seed(&app, &mut secrets).await?;
    let options = Options {
        host: Ipv4Addr::LOCALHOST,
        api: true,
        worker: true,
    };
    let server = Server::bind(app, options).await?;
    println!("{}", welcome(&server, &secrets, created));
    for notice in moved {
        println!("{notice}");
    }
    server.run(stop).await
}

fn in_use(port: u16) -> bool {
    let answers = |host: IpAddr| {
        TcpStream::connect_timeout(&SocketAddr::new(host, port), PROBE_TIMEOUT).is_ok()
    };
    answers(Ipv4Addr::LOCALHOST.into())
        || answers(Ipv6Addr::LOCALHOST.into())
        || TcpListener::bind((Ipv4Addr::LOCALHOST, port)).is_err()
}

pub fn choose_ports(env: &mut HashMap<String, String>) -> Result<Vec<String>> {
    let mut moved = Vec::new();
    for (name, usual) in PORTS {
        if let Some(chosen) = env.get(name) {
            let port = chosen
                .parse()
                .with_context(|| format!("{name} is invalid"))?;
            ensure!(
                !in_use(port),
                "port {port} is already in use; set {name} to another port"
            );
            continue;
        }
        let port = (usual..usual + PORTS_TRIED)
            .find(|port| !in_use(*port))
            .with_context(|| format!("no free port from {usual} on; set {name} to a free one"))?;
        if port != usual {
            moved.push(format!(
                "Port {usual} is in use, so this run uses {port}. Set {name} to choose another."
            ));
        }
        env.insert(name.into(), port.to_string());
    }
    Ok(moved)
}

pub fn environment(
    mut env: HashMap<String, String>,
    directory: &Path,
    secrets: &Secrets,
) -> HashMap<String, String> {
    let port = env.get("PORT").map_or("4000", String::as_str).to_owned();
    for (name, value) in [
        ("DATABASE_URL", DATABASE.to_owned()),
        ("JWT_SECRET", secrets.jwt_secret.clone()),
        ("FLARE_ENCRYPTION_KEY", secrets.encryption_key.clone()),
        (
            "FLARE_STORAGE_DIR",
            directory.join("files").display().to_string(),
        ),
        ("PUBLIC_API_URL", format!("http://localhost:{port}")),
    ] {
        env.entry(name.to_owned()).or_insert(value);
    }
    env.insert("NODE_ENV".into(), "development".into());
    env.insert("MAIL_DEFAULT_DELIVERY_MODE".into(), "capture".into());
    env
}

impl Secrets {
    pub fn load(directory: &Path) -> Result<Self> {
        fs::create_dir_all(directory)
            .with_context(|| format!("could not create {}", directory.display()))?;
        fs::write(directory.join(".gitignore"), "*\n")?;
        let path = directory.join("dev.env");
        let saved = match fs::read_to_string(&path) {
            Ok(saved) => saved,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => {
                return Err(error).with_context(|| format!("could not read {}", path.display()));
            }
        };
        let value = |name: &str| {
            saved
                .lines()
                .filter_map(|line| line.split_once('='))
                .find(|(key, value)| *key == name && !value.is_empty())
                .map(|(_, value)| value.to_owned())
        };
        let random = || STANDARD.encode(random_bytes::<32>());
        let secrets = Self {
            path,
            jwt_secret: value("JWT_SECRET").unwrap_or_else(random),
            encryption_key: value("FLARE_ENCRYPTION_KEY").unwrap_or_else(random),
            api_key: value("FLARE_API_KEY").unwrap_or_else(|| new_api_key().token),
        };
        secrets.save()?;
        Ok(secrets)
    }

    fn save(&self) -> Result<()> {
        let staging = self.path.with_extension("new");
        let _ = fs::remove_file(&staging);
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&staging)
            .with_context(|| format!("could not write {}", staging.display()))?;
        write!(
            file,
            "JWT_SECRET={}\nFLARE_ENCRYPTION_KEY={}\nFLARE_API_KEY={}\n",
            self.jwt_secret, self.encryption_key, self.api_key
        )?;
        fs::rename(&staging, &self.path)?;
        Ok(())
    }
}

pub async fn seed(app: &App, secrets: &mut Secrets) -> Result<bool> {
    let mut tx = app.db.begin().await?;
    db::advisory_lock(&mut tx, ORGANIZATION).await?;
    let org_id: Uuid = sqlx::query_scalar(
        "insert into organizations(name, slug) values ('Local development', $1)
         on conflict (slug) do update set name = excluded.name returning id",
    )
    .bind(ORGANIZATION)
    .fetch_one(&mut *tx)
    .await?;
    sqlx::query(
        "insert into environments(org_id, name) values ($1, 'Development'), ($1, 'Production')
         on conflict (org_id, name) do nothing",
    )
    .bind(org_id)
    .execute(&mut *tx)
    .await?;
    let active: Option<bool> =
        sqlx::query_scalar("select revoked_at is null from api_keys where token_hash = $1")
            .bind(sha256_hex(&secrets.api_key))
            .fetch_optional(&mut *tx)
            .await?;
    if active == Some(true) {
        tx.commit().await?;
        return Ok(false);
    }
    if active == Some(false) {
        secrets.api_key = new_api_key().token;
        secrets.save()?;
    }
    sqlx::query(
        "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, can_manage_keys)
         select $1, id, 'Local development', $2, $3, 'full_access', true
         from environments where org_id = $1 and name = 'Development'",
    )
    .bind(org_id)
    .bind(sha256_hex(&secrets.api_key))
    .bind(&secrets.api_key[..11])
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(true)
}

fn welcome(server: &Server, secrets: &Secrets, created: bool) -> String {
    let port = |address: Option<SocketAddr>| {
        address.map_or_else(String::new, |address| address.port().to_string())
    };
    let api = format!("http://localhost:{}", port(server.http_address()));
    let path = secrets.path.display();
    let key = if created {
        format!("{} (shown once, kept in {path})", secrets.api_key)
    } else {
        format!("kept in {path}")
    };
    format!(
        "
Flare is running. Mail is captured, so nothing leaves this machine.

  API       {api}
  Reference {api}/reference
  SMTP      localhost:{} (user `resend`, password is the API key)
  Inbound   localhost:{} (SMTP for received mail)
  API key   {key}

Send an email:

  curl {api}/emails \\
    -H \"Authorization: Bearer $(sed -n 's/^FLARE_API_KEY=//p' '{path}')\" \\
    -H 'Content-Type: application/json' \\
    -d '{{\"from\":\"Acme <hello@example.com>\",\"to\":\"you@example.com\",\"subject\":\"Hello\",\"html\":\"<p>It works</p>\"}}'
",
        port(server.submission_address()),
        port(server.inbound_address()),
    )
}

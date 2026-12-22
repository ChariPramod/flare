use flare_core::{crypto::new_api_key, testing::TestApp};
use flare_server::{Options, Server, startup};
use serde_json::Value;
use std::{net::Ipv4Addr, path::PathBuf, process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};
use tokio_util::sync::CancellationToken;

pub const PATIENCE: Duration = Duration::from_secs(20);

pub struct Terminal {
    pub test: TestApp,
    pub url: String,
    pub config: PathBuf,
}

impl Terminal {
    pub async fn start() -> Self {
        let terminal = Self::signed_out().await;
        terminal.login().await;
        terminal
    }

    pub async fn signed_out() -> Self {
        startup::install_crypto();
        let test = TestApp::with_env(&[("PORT", "0")]).await;
        let options = Options {
            host: Ipv4Addr::LOCALHOST,
            api: true,
            worker: true,
        };
        let server = Server::bind(test.app.clone(), options).await.unwrap();
        let url = format!("http://{}", server.http_address().unwrap());
        tokio::spawn(server.run(CancellationToken::new()));
        let name = format!("flare-cli-{}.json", test.org_id);
        Self {
            test,
            url,
            config: std::env::temp_dir().join(name),
        }
    }

    pub fn command(&self, arguments: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_flare"));
        command
            .args(arguments)
            .env_clear()
            .env("FLARE_CONFIG", &self.config)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command
    }

    pub async fn run(&self, arguments: &[&str], input: &str) -> (bool, String, String) {
        let mut child = self.command(arguments).spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        stdin.write_all(input.as_bytes()).await.unwrap();
        drop(stdin);
        let output = timeout(PATIENCE, child.wait_with_output())
            .await
            .unwrap()
            .unwrap();
        (
            output.status.success(),
            String::from_utf8(output.stdout).unwrap(),
            String::from_utf8(output.stderr).unwrap(),
        )
    }

    pub async fn json(&self, arguments: &[&str]) -> Value {
        self.json_from(arguments, "").await
    }

    pub async fn json_from(&self, arguments: &[&str], input: &str) -> Value {
        let arguments = [arguments, &["--json"]].concat();
        let (success, output, problem) = self.run(&arguments, input).await;
        assert!(success, "{arguments:?}: {problem}");
        serde_json::from_str(&output).unwrap()
    }

    pub async fn wait_for(&self, arguments: &[&str], done: impl Fn(&Value) -> bool) -> Value {
        for _ in 0..100 {
            let answer = self.json(arguments).await;
            if done(&answer) {
                return answer;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("{arguments:?} never finished");
    }

    pub async fn shown(&self, arguments: &[&str]) -> String {
        let (success, output, problem) = self.run(arguments, "").await;
        assert!(success, "{arguments:?}: {problem}");
        output
    }

    pub async fn refused(&self, arguments: &[&str]) -> String {
        let (success, output, problem) = self.run(arguments, "").await;
        assert!(!success, "{arguments:?} worked: {output}");
        problem
    }

    pub async fn send(&self, to: &str, subject: &str, more: &[&str]) -> String {
        let email = ["send", "--from", "team@example.com", "--text", "Hello"];
        let about = ["--to", to, "--subject", subject];
        let sent = self.json(&[&email[..], &about, more].concat()).await;
        sent["id"].as_str().unwrap().to_owned()
    }

    pub async fn database(&self, statement: &'static str) {
        sqlx::raw_sql(statement)
            .execute(&self.test.app.db)
            .await
            .unwrap();
    }

    pub async fn sign_in_as_publisher(&mut self) {
        let key = new_api_key();
        let tenant = self.test.tenant();
        sqlx::query(
            "insert into api_keys(org_id, environment_id, name, token_hash, prefix, permission, allow_publish)
             values ($1, $2, 'release', $3, $4, 'full_access', true)",
        )
        .bind(tenant.org_id)
        .bind(tenant.environment_id)
        .bind(&key.hash)
        .bind(&key.prefix)
        .execute(&self.test.app.db)
        .await
        .unwrap();
        self.test.key = key.token;
        self.login().await;
    }

    pub async fn login(&self) {
        let (success, output, problem) = self
            .run(
                &["login", "--api-url", &self.url],
                &format!("{}\n", self.test.key),
            )
            .await;
        assert!(success, "{problem}");
        assert!(!output.contains(&self.test.key));
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.config);
    }
}

use axum::{Router, body::Bytes, extract::State, http::HeaderMap, routing::post};
use flare_core::testing::TestApp;
use flare_sdk::Verifier;
use flare_server::{Options, Server, startup};
use serde_json::{Value, json};
use std::{net::Ipv4Addr, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    process::Command,
    sync::mpsc::{UnboundedSender, unbounded_channel},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

const SECRET: &str = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const PATIENCE: Duration = Duration::from_secs(20);

struct Terminal {
    test: TestApp,
    url: String,
    config: PathBuf,
}

impl Terminal {
    async fn start() -> Self {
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

    fn command(&self, arguments: &[&str]) -> Command {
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

    async fn run(&self, arguments: &[&str], input: &str) -> (bool, String, String) {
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

    async fn json(&self, arguments: &[&str]) -> Value {
        let arguments = [arguments, &["--json"]].concat();
        let (success, output, problem) = self.run(&arguments, "").await;
        assert!(success, "{problem}");
        serde_json::from_str(&output).unwrap()
    }

    async fn login(&self) {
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

#[tokio::test]
async fn signing_in_sending_and_reading_back() {
    let terminal = Terminal::start().await;
    let (success, _, problem) = terminal.run(&["emails", "list"], "").await;
    assert!(!success);
    assert!(problem.contains("flare login"), "{problem}");
    let wrong = ["login", "--api-url", &terminal.url];
    let (success, _, _) = terminal.run(&wrong, "fl_wrong\n").await;
    assert!(!success);
    assert!(!terminal.config.exists());
    terminal.login().await;

    let sent = terminal
        .json(&[
            "send",
            "--from",
            "Acme <team@example.com>",
            "--to",
            "ann@example.org",
            "--subject",
            "Hello",
            "--text",
            "Your code is 493021",
        ])
        .await;
    let id = sent["id"].as_str().unwrap();
    let captured = terminal
        .json(&["test-inbox", "wait", "--to", "ann@example.org"])
        .await;
    assert_eq!(captured["id"], id);
    assert_eq!(captured["codes"][0], "493021");
    let listed = terminal.json(&["emails", "list"]).await;
    assert_eq!(listed["data"][0]["id"], id);
    let (_, table, _) = terminal.run(&["emails", "list"], "").await;
    assert!(table.starts_with("ID "), "{table}");
    assert!(table.contains("ann@example.org"));
    let (_, timeline, _) = terminal.run(&["emails", "timeline", id], "").await;
    assert!(timeline.contains("email.queued"), "{timeline}");
    let (success, _, problem) = terminal.run(&["emails", "get", "nope"], "").await;
    assert!(!success);
    assert!(problem.starts_with("error: "), "{problem}");
}

#[tokio::test]
async fn domains_checks_and_metrics_are_readable() {
    let terminal = Terminal::start().await;
    terminal.login().await;
    let (_, dns, _) = terminal.run(&["domains", "dns", "example.com"], "").await;
    let needed = |record: &str| {
        let line = dns.lines().find(|line| line.starts_with(record));
        line.unwrap_or_else(|| panic!("no {record} in {dns}"))
            .contains("recommended")
    };
    assert!(needed("DMARC"));
    assert!(!needed("DKIM"));

    let page = terminal.config.with_extension("html");
    std::fs::write(&page, "<img src=\"http://example.net/a.png\">").unwrap();
    let file = page.to_str().unwrap();
    let (_, report, problem) = terminal.run(&["check", file], "").await;
    std::fs::remove_file(&page).unwrap();
    assert!(report.starts_with("Score "), "{report}{problem}");
    assert!(report.contains("Fix: "), "{report}");
    assert_eq!(terminal.json(&["emails", "list"]).await["data"], json!([]));

    let send = [
        "send",
        "--from",
        "team@example.com",
        "--to",
        "ann@example.org",
    ];
    terminal
        .json(&[&send[..], &["--subject", "Hi", "--text", "Hi"]].concat())
        .await;
    terminal.json(&["test-inbox", "wait"]).await;
    let shown = ["metrics", "--include-test", "--by", "domain"];
    let (_, metrics, _) = terminal.run(&shown, "").await;
    assert!(metrics.contains("delivery rate"), "{metrics}");
    let row = metrics.lines().last().unwrap();
    assert!(row.starts_with("example.com  1 "), "{metrics}");
}

async fn keep(
    State(hooks): State<UnboundedSender<(HeaderMap, Bytes)>>,
    headers: HeaderMap,
    body: Bytes,
) {
    hooks.send((headers, body)).unwrap();
}

#[tokio::test]
async fn listening_forwards_signed_events() {
    let terminal = Terminal::start().await;
    terminal.login().await;
    let (sender, mut hooks) = unbounded_channel();
    let router = Router::new().route("/hook", post(keep)).with_state(sender);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let target = format!("http://{}/hook", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, router).await });

    let arguments = [
        "listen",
        "--json",
        "--forward-to",
        &target,
        "--secret",
        SECRET,
    ];
    let mut child = terminal.command(&arguments).spawn().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    tokio::time::sleep(Duration::from_secs(1)).await;
    let sent = terminal
        .json(&[
            "send",
            "--from",
            "team@example.com",
            "--to",
            "ann@example.org",
            "--subject",
            "Hi",
            "--text",
            "Hi",
        ])
        .await;
    let (headers, body) = timeout(PATIENCE, hooks.recv()).await.unwrap().unwrap();
    let event = Verifier::new(SECRET)
        .unwrap()
        .verify(&headers, &body)
        .unwrap();
    assert_eq!(event.data["email_id"], sent["id"]);
    let line = timeout(PATIENCE, lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let line: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(line["status"], 200);
    assert_eq!(line["type"], event.kind);
    child.kill().await.unwrap();
}

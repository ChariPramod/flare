use crate::support::Terminal;
use serde_json::Value;

async fn examine(terminal: &Terminal, key: Option<&str>, url: &str) -> (bool, Value) {
    let mut command = terminal.command(&["doctor", "--json"]);
    command.env("FLARE_API_URL", url);
    if let Some(key) = key {
        command.env("FLARE_API_KEY", key);
    }
    let output = command.output().await.unwrap();
    let report = serde_json::from_slice(&output.stdout).unwrap();
    (output.status.success(), report)
}

fn state<'a>(report: &'a Value, name: &str) -> &'a Value {
    let checks = report["checks"].as_array().unwrap();
    let check = checks.iter().find(|check| check["name"] == name);
    &check.unwrap_or_else(|| panic!("no {name} in {report}"))["state"]
}

#[tokio::test]
async fn the_doctor_finds_what_is_wrong() {
    let terminal = Terminal::signed_out().await;
    let url = terminal.url.clone();
    let (healthy, report) = examine(&terminal, None, &url).await;
    assert!(!healthy);
    assert_eq!(state(&report, "address"), "ok");
    assert_eq!(state(&report, "key"), "problem");
    let (_, report) = examine(&terminal, None, "http://127.0.0.1:9").await;
    assert_eq!(state(&report, "address"), "problem");
    let (_, report) = examine(&terminal, None, "http://api.example.com").await;
    assert_eq!(state(&report, "address"), "problem");
    let (_, report) = examine(&terminal, Some("fl_wrong"), &url).await;
    assert_eq!(state(&report, "key"), "problem");
    let (_, sending) = terminal
        .test
        .create_key(terminal.test.tenant(), "sending_access", None)
        .await;
    let (healthy, report) = examine(&terminal, Some(&sending), &url).await;
    assert!(healthy, "{report}");
    assert_eq!(state(&report, "permission"), "note");

    terminal.login().await;
    let shown = terminal.shown(&["doctor"]).await;
    assert!(shown.contains("example.com verified"), "{shown}");
    assert!(shown.contains("test: emails are kept"), "{shown}");
    terminal
        .database("update domains set status = 'pending'")
        .await;
    let (success, shown, problem) = terminal.run(&["doctor"], "").await;
    assert!(!success);
    assert!(
        shown.contains("Do this: Run `flare domains dns example.com`"),
        "{shown}"
    );
    assert!(problem.contains("1 problem found"), "{problem}");
}

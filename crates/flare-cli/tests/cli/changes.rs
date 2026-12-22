use crate::support::Terminal;
use serde_json::json;

const ID: &str = "00000000-0000-4000-8000-000000000000";

#[tokio::test]
async fn many_emails_are_counted_before_they_are_canceled() {
    let terminal = Terminal::start().await;
    let later = ["--schedule", "in 1 day"];
    let first = terminal.send("ann@example.org", "Later", &later).await;
    terminal.send("bob@example.org", "Later", &later).await;
    let filter = ["emails", "cancel", "--status", "scheduled"];
    let shown = terminal
        .shown(&[&filter[..], &["--dry-run"]].concat())
        .await;
    assert_eq!(shown, "2 emails would be canceled. Nothing was changed.\n");
    let kept = terminal.json(&["emails", "get", &first]).await;
    assert_eq!(kept["status"], "scheduled");

    let shown = terminal.shown(&["emails", "cancel", &first]).await;
    assert_eq!(shown, "1 email canceled.\n");
    let problem = terminal.refused(&["emails", "cancel", &first]).await;
    assert!(problem.contains("could not be canceled"), "{problem}");
    let answer = terminal.json(&filter).await;
    assert_eq!(answer["data"].as_array().unwrap().len(), 1);
    terminal.refused(&["emails", "cancel"]).await;
    let both = ["emails", "cancel", &first, "--status", "scheduled"];
    assert!(terminal.refused(&both).await.contains("not both"));
}

#[tokio::test]
async fn emails_are_sent_again_and_exported() {
    let terminal = Terminal::start().await;
    let id = terminal.send("ann@example.org", "Hello", &[]).await;
    terminal.json(&["test-inbox", "wait"]).await;
    let shown = terminal
        .shown(&["emails", "resend", "--to", "ann@example.org", "--dry-run"])
        .await;
    assert_eq!(shown, "1 email would be sent again. Nothing was changed.\n");
    let answer = terminal.json(&["emails", "resend", &id]).await;
    assert!(answer["data"][0]["new_id"].is_string(), "{answer}");

    let csv = terminal.shown(&["emails", "export"]).await;
    assert_eq!(csv.lines().count(), 3, "{csv}");
    let file = terminal.config.with_extension("jsonl");
    let path = file.to_str().unwrap();
    let shown = terminal
        .shown(&[
            "emails",
            "export",
            "--format",
            "jsonl",
            "--subject",
            "Hello",
            "--output",
            path,
        ])
        .await;
    assert!(shown.starts_with("Saved "), "{shown}");
    let lines = std::fs::read_to_string(&file).unwrap();
    std::fs::remove_file(&file).unwrap();
    let row: serde_json::Value = serde_json::from_str(lines.lines().next().unwrap()).unwrap();
    assert_eq!(row["subject"], "Hello");
}

#[tokio::test]
async fn suppressed_addresses_are_imported_and_exported() {
    let terminal = Terminal::start().await;
    let import = ["suppressions", "import", "-"];
    let csv = "email\nann@example.org\nnot an address\nbob@example.org\n";
    let (success, shown, problem) = terminal.run(&import, csv).await;
    assert!(success, "{problem}");
    assert!(
        shown.starts_with("Added 2, already on the list 0, refused 1"),
        "{shown}"
    );
    assert!(shown.contains("line 3: "), "{shown}");
    let again = terminal.json_from(&import, csv).await;
    assert_eq!(again["already_suppressed"], 2);
    let listed = terminal
        .shown(&["suppressions", "list", "--origin", "manual"])
        .await;
    assert!(listed.contains("ann@example.org"), "{listed}");
    let exported = terminal.shown(&["suppressions", "export"]).await;
    assert_eq!(exported.lines().count(), 3, "{exported}");
}

#[tokio::test]
async fn a_domain_says_what_to_change_in_dns() {
    let terminal = Terminal::start().await;
    let added = terminal.json(&["domains", "add", "mail.example.net"]).await;
    assert!(added["records"].is_array());
    let dns = terminal
        .shown(&["domains", "dns", "mail.example.net"])
        .await;
    assert!(dns.contains("What to change:\nAdd this "), "{dns}");
    assert!(dns.contains(" with priority 10"), "{dns}");
    let zone = terminal
        .shown(&["domains", "zone", "mail.example.net"])
        .await;
    assert!(zone.contains("TXT") && zone.contains("v=DKIM1"), "{zone}");
    let report = terminal.shown(&["domains", "dmarc", "example.com"]).await;
    assert!(report.starts_with("0 messages in 0 reports"), "{report}");
    let report = terminal
        .json(&["domains", "dmarc", "example.com", "--days", "30"])
        .await;
    assert_eq!(report["sources"], json!([]));
    terminal
        .refused(&["domains", "dmarc", "example.com", "--days", "91"])
        .await;
    terminal
        .refused(&["domains", "zone", "missing.example"])
        .await;
}

#[tokio::test]
async fn contacts_show_their_activity_and_can_be_downloaded() {
    let terminal = Terminal::start().await;
    let contact = json!({"email": "ann@example.org", "first_name": "Ann"}).to_string();
    let create = ["request", "POST", "/contacts", "--file", "-"];
    terminal.json_from(&create, &contact).await;
    let empty = terminal
        .shown(&["contacts", "activity", "ann@example.org"])
        .await;
    assert!(!empty.is_empty());
    let csv = terminal
        .shown(&["contacts", "export", "--columns", "email,first_name"])
        .await;
    let rows: Vec<&str> = csv.lines().collect();
    assert_eq!(
        rows,
        ["\"email\",\"first_name\"", "\"ann@example.org\",\"Ann\""]
    );
    let nobody = ["contacts", "export", "--status", "unsubscribed"];
    assert_eq!(terminal.shown(&nobody).await.lines().count(), 1);
    terminal
        .refused(&["contacts", "activity", "bob@example.org"])
        .await;
}

#[tokio::test]
async fn any_path_can_be_called_and_secrets_stay_hidden() {
    let terminal = Terminal::start().await;
    terminal.send("ann@example.org", "One", &[]).await;
    terminal.send("ann@example.org", "Two", &[]).await;
    let list = ["request", "GET", "/emails", "--query", "limit=1"];
    let page = terminal.json(&list).await;
    assert_eq!(page["data"].as_array().unwrap().len(), 1);
    assert_eq!(page["has_more"], true);

    let email = json!({"from": "team@example.com", "to": "ann@example.org", "subject": "Once", "text": "Hi"});
    let send = [
        "request",
        "POST",
        "/emails",
        "--file",
        "-",
        "--idempotency-key",
        "once",
    ];
    let first = terminal.json_from(&send, &email.to_string()).await;
    let second = terminal.json_from(&send, &email.to_string()).await;
    assert_eq!(first["id"], second["id"]);

    let hook = json!({"endpoint": "https://hooks.example.com/a", "events": ["email.sent"]});
    let create = ["request", "POST", "/webhooks", "--file", "-"];
    let created = terminal.json_from(&create, &hook.to_string()).await;
    assert_eq!(created["signing_secret"], "[hidden]");

    let (_, _, problem) = terminal.run(&create, "not json").await;
    assert!(problem.contains("not valid JSON"), "{problem}");
    terminal.refused(&["request", "TRACE", "/emails"]).await;
    terminal.refused(&["request", "GET", "emails"]).await;
    let problem = terminal.refused(&["request", "GET", "/nowhere"]).await;
    assert!(problem.contains("does not exist"), "{problem}");

    let policy = terminal.shown(&["sending-policy"]).await;
    assert!(policy.starts_with("state             approved"), "{policy}");
    let found = terminal.shown(&["operations", "dead", "letters"]).await;
    assert!(found.contains("GET /v1/dead-letters"), "{found}");
    let script = terminal.shown(&["completions", "zsh"]).await;
    assert!(script.starts_with("#compdef flare"), "{script}");
}

#[tokio::test]
async fn a_wrong_key_is_refused_everywhere() {
    let terminal = Terminal::signed_out().await;
    let commands: [&[&str]; 24] = [
        &["contacts", "activity", "ann@example.org"],
        &["contacts", "export"],
        &["dead-letters", "list"],
        &["dead-letters", "redrive", "email", ID],
        &["domains", "dmarc", "example.com"],
        &["domains", "zone", "example.com"],
        &["emails", "cancel", ID],
        &["emails", "export"],
        &["emails", "resend", ID],
        &["publication", "diff"],
        &["publication", "publish", "--all"],
        &["publication", "retry", ID],
        &["publication", "status", ID],
        &["request", "GET", "/emails"],
        &["sending-policy"],
        &["suppressions", "export"],
        &["suppressions", "import", "-"],
        &["suppressions", "list"],
        &["workflows", "cancel", "hello", ID],
        &["workflows", "inspect", ID],
        &["workflows", "reconcile", "--before", "2026-12-22T00:00:00Z"],
        &["workflows", "retry", "hello", ID],
        &["workflows", "runs", "hello"],
        &["workflows", "trigger", "hello", "--to", "ann"],
    ];
    let wrong = "fl_wrong_0123456789abcdef0123456789abcdef";
    for arguments in commands {
        let mut command = terminal.command(arguments);
        command
            .env("FLARE_API_URL", &terminal.url)
            .env("FLARE_API_KEY", wrong)
            .stdin(std::process::Stdio::null());
        let output = command.output().await.unwrap();
        let problem = String::from_utf8(output.stderr).unwrap();
        assert!(!output.status.success(), "{arguments:?}");
        assert!(problem.starts_with("error: "), "{arguments:?}: {problem}");
        assert!(problem.contains("API key"), "{arguments:?}: {problem}");
        assert!(!problem.contains(wrong), "{problem}");
    }
}

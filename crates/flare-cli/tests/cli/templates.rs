use crate::support::Terminal;
use serde_json::{Value, json};
use std::{fs, path::PathBuf};

struct Folder(PathBuf);

impl Folder {
    fn new(terminal: &Terminal, name: &str) -> Self {
        let id = terminal.test.org_id;
        Self(std::env::temp_dir().join(format!("flare-templates-{id}-{name}")))
    }

    fn path(&self) -> &str {
        self.0.to_str().unwrap()
    }

    fn read(&self, file: &str) -> String {
        fs::read_to_string(self.0.join(file)).unwrap()
    }

    fn write(&self, file: &str, content: &str) {
        let path = self.0.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn change(terminal: &Terminal, method: &str, path: &str, body: Value) {
    let request = ["request", method, path, "--file", "-"];
    terminal.json_from(&request, &body.to_string()).await;
}

#[tokio::test]
async fn templates_travel_through_files() {
    let terminal = Terminal::start().await;
    let template = json!({
        "name": "Welcome", "alias": "welcome", "subject": "Hi {{{name}}}", "html": "<h1>Hi</h1>\n<p>One</p>\n",
        "variables": [
            {"key": "name", "type": "string", "fallback_value": "there"},
            {"key": "seats", "type": "number", "fallback_value": 3},
        ],
    });
    change(&terminal, "POST", "/templates", template).await;
    let folder = Folder::new(&terminal, "main");
    let pull = ["templates", "pull", folder.path()];
    let push = ["templates", "push", folder.path()];
    let shown = terminal.shown(&pull).await;
    assert!(shown.contains("welcome   new"), "{shown}");
    assert_eq!(
        folder.read("welcome/index.html"),
        "<h1>Hi</h1>\n<p>One</p>\n"
    );
    let details: Value = serde_json::from_str(&folder.read("welcome/template.json")).unwrap();
    assert_eq!(details["variables"][1]["fallback_value"], 3);
    let same = terminal.json(&push).await;
    assert_eq!(same["data"][0]["change"], "same", "{same}");

    folder.write("welcome/index.html", "<h1>Hi</h1>\n<p>Two</p>\n");
    folder.write("welcome/index.txt", "Two\n");
    let planned = terminal.shown(&[&push[..], &["--dry-run"]].concat()).await;
    assert!(planned.contains("-<p>One</p>\n+<p>Two</p>"), "{planned}");
    assert!(planned.contains("Nothing was changed."), "{planned}");
    let before = terminal
        .json(&["request", "GET", "/templates/welcome"])
        .await;
    assert_eq!(before["html"], "<h1>Hi</h1>\n<p>One</p>\n");
    let problem = terminal.refused(&pull).await;
    assert!(problem.contains("you changed welcome"), "{problem}");

    let pushed = terminal.shown(&[&push[..], &["--publish"]].concat()).await;
    assert!(pushed.contains("changed, published"), "{pushed}");
    let after = terminal
        .json(&["request", "GET", "/templates/welcome"])
        .await;
    assert_eq!(after["html"], "<h1>Hi</h1>\n<p>Two</p>\n");
    assert_eq!(after["text"], "Two\n");
    assert_eq!(after["status"], "published");
    assert_eq!(terminal.json(&push).await["data"][0]["change"], "same");
    let shown = terminal.shown(&pull).await;
    assert!(shown.contains("welcome   same"), "{shown}");
}

#[tokio::test]
async fn a_version_nobody_saw_is_not_overwritten() {
    let terminal = Terminal::start().await;
    let template =
        json!({"name": "News", "alias": "news", "subject": "News", "html": "<p>One</p>"});
    change(&terminal, "POST", "/templates", template).await;
    let folder = Folder::new(&terminal, "conflict");
    let push = ["templates", "push", folder.path()];
    terminal.shown(&["templates", "pull", folder.path()]).await;
    let details = json!({"name": "Extra", "alias": "extra", "subject": "Extra"}).to_string();
    folder.write("extra/template.json", &details);
    folder.write("extra/index.html", "<p>Extra</p>");
    folder.write("news/index.html", "<p>Mine</p>");
    let theirs = json!({"html": "<p>Theirs</p>"});
    change(&terminal, "PATCH", "/templates/news", theirs).await;

    let problem = terminal.refused(&push).await;
    assert!(problem.contains("news changed in Flare"), "{problem}");
    terminal
        .refused(&["request", "GET", "/templates/extra"])
        .await;
    let planned = terminal.shown(&[&push[..], &["--dry-run"]].concat()).await;
    assert!(planned.contains("A push needs --force"), "{planned}");
    let pushed = terminal.json(&[&push[..], &["--force"]].concat()).await;
    assert_eq!(pushed["data"][0]["result"], "new, not published");
    assert_eq!(pushed["data"][1]["result"], "changed, not published");
    let news = terminal.json(&["request", "GET", "/templates/news"]).await;
    assert_eq!(news["html"], "<p>Mine</p>");

    let mut command = terminal.command(&push);
    let output = command.env("FLARE_API_KEY", "fl_wrong").output().await;
    assert!(!output.unwrap().status.success());
}

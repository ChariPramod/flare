use super::{
    Tools,
    answer::{answer, fetch},
};
use crate::catalogue::{self, Operation};
use anyhow::{Context, Result, ensure};
use flare_sdk::{Method, segment};
use rmcp::{
    handler::server::wrapper::Parameters,
    model::CallToolResult,
    schemars::{self, JsonSchema},
    tool, tool_router,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::time::Duration;

const LONGEST_WAIT: u64 = 60;
const MOST_OPERATIONS: usize = 25;
const PRIVATE: [&str; 11] = [
    "api-key",
    "/team",
    "invitation",
    "invite",
    "session",
    "/auth",
    "/mfa",
    "transfer",
    "signing-secret",
    "inbox-token",
    "stream",
];

pub fn offered(operation: &Operation) -> bool {
    operation.reads
        && operation.takes_key
        && !PRIVATE.iter().any(|word| operation.path.contains(word))
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct Page {
    #[schemars(description = "Rows to return, from 1 to 100; 20 when left out")]
    limit: Option<u32>,
    #[schemars(description = "Id of the last row you have, to get the next ones")]
    after: Option<String>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct EmailQuery {
    #[schemars(description = "Such as `delivered`, `bounced`, `failed` or `scheduled`")]
    status: Option<String>,
    to: Option<String>,
    from: Option<String>,
    #[schemars(description = "Part of the subject")]
    subject: Option<String>,
    #[schemars(description = "`name:value`")]
    tag: Option<String>,
    #[schemars(description = "ISO 8601 time")]
    created_after: Option<String>,
    #[schemars(description = "ISO 8601 time")]
    created_before: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema)]
struct EmailId {
    #[schemars(description = "Id of the email")]
    id: String,
}

#[derive(Deserialize, JsonSchema)]
struct DomainName {
    #[schemars(description = "Name or id of the domain, such as `example.com`")]
    domain: String,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct Draft {
    #[schemars(description = "Sender on one of the domains")]
    from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(description = "Recipient; an example address when left out")]
    to: Option<String>,
    subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct Wanted {
    #[schemars(description = "Address of the recipient")]
    to: Option<String>,
    #[schemars(description = "Part of the subject")]
    subject: Option<String>,
    #[schemars(description = "Ignore emails older than this ISO 8601 time")]
    since: Option<String>,
    #[schemars(description = "Seconds to wait, up to 60; 30 when left out")]
    timeout: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct TemplateQuery {
    #[schemars(description = "Id or alias of the template")]
    template: String,
    #[schemars(description = "Values to fill in; when given, the finished email is returned too")]
    variables: Option<Map<String, Value>>,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct ContactQuery {
    #[schemars(description = "Part of a name or address")]
    search: Option<String>,
    #[schemars(description = "`subscribed`, `unsubscribed` or `blocked`")]
    status: Option<String>,
    segment_id: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema)]
struct ContactName {
    #[schemars(description = "Id or email address of the contact")]
    contact: String,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct CampaignQuery {
    #[schemars(description = "`draft`, `scheduled`, `queued`, `waiting`, `sent` or `canceled`")]
    status: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema)]
struct CampaignId {
    #[schemars(description = "Id of the campaign")]
    id: String,
}

#[derive(Deserialize, JsonSchema)]
struct WebhookEvents {
    webhook_id: String,
    #[schemars(description = "`failed` when left out; or `pending`, `attempting`, `success`")]
    status: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct LogQuery {
    #[serde(skip_serializing)]
    #[schemars(description = "Id of one request, to see its body and answer")]
    id: Option<String>,
    #[schemars(description = "Status code, such as `422`, or class, such as `4xx`")]
    status: Option<String>,
    #[schemars(description = "Such as `POST`")]
    method: Option<String>,
    #[schemars(description = "Such as `/emails`")]
    endpoint: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema, Serialize)]
struct MetricsQuery {
    #[schemars(description = "First day, such as `2026-12-01`")]
    start_date: Option<String>,
    #[schemars(description = "Last day")]
    end_date: Option<String>,
    #[schemars(description = "Split by `domain`, `tag`, `subject` or `broadcast`")]
    by: Option<String>,
    #[schemars(description = "Count emails sent in test mode too")]
    include_sandbox: Option<bool>,
}

#[derive(Deserialize, JsonSchema)]
struct RunQuery {
    #[schemars(description = "Id or identifier of the workflow, such as `welcome`")]
    workflow: String,
    #[schemars(description = "`running`, `completed`, `failed` or `cancelled`")]
    status: Option<String>,
    #[schemars(description = "Id of the transaction that started it")]
    transaction_id: Option<String>,
    #[serde(flatten)]
    page: Page,
}

#[derive(Deserialize, JsonSchema)]
struct RunId {
    #[schemars(description = "Id or identifier of the workflow")]
    workflow: String,
    #[schemars(description = "Id of the run")]
    run_id: String,
}

#[derive(Deserialize, JsonSchema)]
struct Words {
    #[schemars(description = "What you want to read, such as `suppressed addresses`")]
    query: String,
}

#[derive(Deserialize, JsonSchema)]
struct Call {
    #[schemars(description = "Id from `find_operations`, such as `GET /suppressions`")]
    operation: String,
    #[schemars(description = "Values for the names in braces in the path")]
    path: Option<Map<String, Value>>,
    query: Option<Map<String, Value>>,
    #[schemars(description = "JSON body, for the few reads that take one")]
    body: Option<Map<String, Value>>,
}

fn word(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn fill(operation: &Operation, values: &Map<String, Value>) -> Result<String> {
    let parts: Result<Vec<String>> = operation
        .path
        .split('/')
        .map(|part| {
            let name = part
                .strip_prefix('{')
                .and_then(|part| part.strip_suffix('}'));
            let Some(name) = name else {
                return Ok(part.to_owned());
            };
            let value = values
                .get(name)
                .with_context(|| format!("`path` needs a value for `{name}`"))?;
            Ok(segment(&word(value))?)
        })
        .collect();
    Ok(parts?.join("/"))
}

impl Tools {
    async fn call(&self, input: Call) -> Result<Value> {
        let operation = catalogue::find(&input.operation)
            .filter(|operation| offered(operation))
            .context("that is not a read this server offers; use `find_operations`")?;
        let path = fill(operation, &input.path.unwrap_or_default())?;
        let query = input.query.unwrap_or_default();
        let known: Vec<&str> = operation
            .parameters
            .iter()
            .filter(|parameter| parameter["in"] == "query")
            .filter_map(|parameter| parameter["name"].as_str())
            .collect();
        for name in query.keys() {
            ensure!(
                known.contains(&name.as_str()),
                "`{name}` is not a query value of this operation; it takes: {}",
                known.join(", ")
            );
        }
        let method = Method::from_bytes(operation.method.as_bytes())?;
        let mut request = self.flare.request(method, path).query(&query)?;
        if operation.method != "GET" {
            request = request.json(&input.body.unwrap_or_default())?;
        }
        fetch(request).await
    }
}

#[tool_router(router = reads, vis = "pub(super)")]
impl Tools {
    #[tool(
        description = "List sent emails, newest first, with filters",
        annotations(title = "List emails", read_only_hint = true, open_world_hint = false)
    )]
    async fn list_emails(&self, Parameters(query): Parameters<EmailQuery>) -> CallToolResult {
        answer(self.get("/emails".into(), json!(query)).await)
    }

    #[tool(
        description = "Show one email: content, recipients and everything that happened to it",
        annotations(
            title = "Read an email",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_email(&self, Parameters(input): Parameters<EmailId>) -> CallToolResult {
        let read = async {
            let path = format!("/emails/{}", segment(&input.id)?);
            let timeline = self.get(format!("{path}/timeline"), json!({})).await?;
            let mut email = self.get(path, json!({})).await?;
            email["timeline"] = timeline["data"].clone();
            Ok(email)
        };
        answer(read.await)
    }

    #[tool(
        description = "Say why an email was not delivered: test mode, holds, bounces, suppressed addresses and DNS problems",
        annotations(
            title = "Explain a delivery",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn explain_delivery(&self, Parameters(input): Parameters<EmailId>) -> CallToolResult {
        answer(self.explain(&input.id).await)
    }

    #[tool(
        description = "List sending domains and whether they are verified",
        annotations(title = "List domains", read_only_hint = true, open_world_hint = false)
    )]
    async fn list_domains(&self, Parameters(page): Parameters<Page>) -> CallToolResult {
        answer(self.get("/domains".into(), json!(page)).await)
    }

    #[tool(
        description = "Find the DNS problems of a domain: what is published now, what to change, and its health",
        annotations(
            title = "Check a domain",
            read_only_hint = true,
            open_world_hint = true
        )
    )]
    async fn check_domain(&self, Parameters(input): Parameters<DomainName>) -> CallToolResult {
        let check = async {
            let path = format!(
                "/domains/{}",
                segment(&self.domain_id(&input.domain).await?)?
            );
            let dns = self.get(format!("{path}/dns"), json!({})).await?;
            let health = self.get(format!("{path}/health"), json!({})).await?;
            Ok(json!({
                "domain": dns["domain"],
                "dns_provider": dns["provider"],
                "records": dns["records"],
                "score": health["score"],
                "findings": health["findings"],
                "reputation": health["reputation"],
            }))
        };
        answer(check.await)
    }

    #[tool(
        description = "Check an email before you send it: spam signs, links, images, size and sender. Sends nothing",
        annotations(
            title = "Check an email",
            read_only_hint = true,
            open_world_hint = true
        )
    )]
    async fn check_email(&self, Parameters(mut draft): Parameters<Draft>) -> CallToolResult {
        draft
            .to
            .get_or_insert_with(|| "someone@example.org".to_owned());
        let check = async {
            let request = self.flare.request(Method::POST, "/emails/check");
            fetch(request.json(&draft)?).await
        };
        answer(check.await)
    }

    #[tool(
        description = "List the emails kept in the test inbox",
        annotations(
            title = "List test emails",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_test_emails(&self, Parameters(page): Parameters<Page>) -> CallToolResult {
        answer(self.get("/test-inbox".into(), json!(page)).await)
    }

    #[tool(
        description = "Read one test email, with the links and codes found in it",
        annotations(
            title = "Read a test email",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn read_test_email(&self, Parameters(input): Parameters<EmailId>) -> CallToolResult {
        let read = async {
            let path = format!("/test-inbox/{}", segment(&input.id)?);
            self.get(path, json!({})).await
        };
        answer(read.await)
    }

    #[tool(
        description = "Wait until a matching email arrives in the test inbox, and return it with its links and codes",
        annotations(
            title = "Wait for a test email",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn wait_for_test_email(
        &self,
        Parameters(mut wanted): Parameters<Wanted>,
    ) -> CallToolResult {
        let seconds = wanted.timeout.unwrap_or(30).clamp(1, LONGEST_WAIT);
        wanted.timeout = Some(seconds);
        let wait = async {
            let request = self.flare.request(Method::GET, "/test-inbox/wait");
            let patience = Duration::from_secs(seconds + 15);
            fetch(request.query(&wanted)?.timeout(Some(patience))).await
        };
        answer(wait.await)
    }

    #[tool(
        description = "List email templates",
        annotations(
            title = "List templates",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_templates(&self, Parameters(page): Parameters<Page>) -> CallToolResult {
        answer(self.get("/templates".into(), json!(page)).await)
    }

    #[tool(
        description = "Read a template, and fill it in when you pass variables",
        annotations(
            title = "Read a template",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_template(&self, Parameters(input): Parameters<TemplateQuery>) -> CallToolResult {
        let read = async {
            let path = format!("/templates/{}", segment(&input.template)?);
            let mut template = self.get(path.clone(), json!({})).await?;
            if let Some(variables) = input.variables {
                let request = self.flare.request(Method::POST, format!("{path}/render"));
                let filled = request.json(&json!({"variables": variables}))?;
                template["rendered"] = fetch(filled).await?;
            }
            Ok(template)
        };
        answer(read.await)
    }

    #[tool(
        description = "Search the contacts",
        annotations(
            title = "Find contacts",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn find_contacts(&self, Parameters(query): Parameters<ContactQuery>) -> CallToolResult {
        answer(self.get("/contacts".into(), json!(query)).await)
    }

    #[tool(
        description = "Show one contact and what they received, opened and clicked",
        annotations(
            title = "Read a contact",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_contact(&self, Parameters(input): Parameters<ContactName>) -> CallToolResult {
        let read = async {
            let path = format!("/contacts/{}", segment(&input.contact)?);
            let activity = self.get(format!("{path}/activity"), json!({})).await?;
            let mut contact = self.get(path, json!({})).await?;
            contact["activity"] = activity["data"].clone();
            Ok(contact)
        };
        answer(read.await)
    }

    #[tool(
        description = "List campaigns (broadcasts), newest first",
        annotations(
            title = "List campaigns",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_campaigns(&self, Parameters(query): Parameters<CampaignQuery>) -> CallToolResult {
        answer(self.get("/broadcasts".into(), json!(query)).await)
    }

    #[tool(
        description = "Show one campaign with its report, or, before it is sent, with what to fix first",
        annotations(
            title = "Read a campaign",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_campaign(&self, Parameters(input): Parameters<CampaignId>) -> CallToolResult {
        let read = async {
            let path = format!("/broadcasts/{}", segment(&input.id)?);
            let mut campaign = self.get(path.clone(), json!({})).await?;
            let extra = match campaign["status"].as_str() {
                Some("draft" | "scheduled") => "preflight",
                _ => "statistics",
            };
            campaign[extra] = self.get(format!("{path}/{extra}"), json!({})).await?;
            Ok(campaign)
        };
        answer(read.await)
    }

    #[tool(
        description = "List webhooks with their health: success rate, last error and events that wait or failed",
        annotations(
            title = "List webhooks",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_webhooks(&self, Parameters(page): Parameters<Page>) -> CallToolResult {
        let read = async {
            let mut webhooks = self.get("/webhooks".into(), json!(page)).await?;
            for webhook in webhooks["data"].as_array_mut().into_iter().flatten() {
                let id = segment(webhook["id"].as_str().unwrap_or_default())?;
                webhook["health"] = self
                    .get(format!("/webhooks/{id}/health"), json!({}))
                    .await?;
            }
            Ok(webhooks)
        };
        answer(read.await)
    }

    #[tool(
        description = "List the events of a webhook; those that failed, unless you ask for another status",
        annotations(
            title = "List webhook events",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_webhook_events(
        &self,
        Parameters(input): Parameters<WebhookEvents>,
    ) -> CallToolResult {
        let read = async {
            let path = format!("/webhooks/{}/events", segment(&input.webhook_id)?);
            let mut query = json!(input.page);
            query["status"] = json!(input.status.as_deref().unwrap_or("failed"));
            self.get(path, query).await
        };
        answer(read.await)
    }

    #[tool(
        description = "List the requests your apps made to the API, or show one of them with its body and answer",
        annotations(
            title = "Read request logs",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn request_logs(&self, Parameters(query): Parameters<LogQuery>) -> CallToolResult {
        let read = async {
            match &query.id {
                Some(id) => self.get(format!("/logs/{}", segment(id)?), json!({})).await,
                None => self.get("/logs".into(), json!(query)).await,
            }
        };
        answer(read.await)
    }

    #[tool(
        description = "Count sent, delivered, bounced, opened and clicked emails",
        annotations(title = "Read metrics", read_only_hint = true, open_world_hint = false)
    )]
    async fn get_metrics(&self, Parameters(query): Parameters<MetricsQuery>) -> CallToolResult {
        let path = match query.by {
            Some(_) => "/metrics/breakdown",
            None => "/emails/metrics",
        };
        answer(self.get(path.into(), json!(query)).await)
    }

    #[tool(
        description = "List the runs of a workflow, newest first. Find workflows with `call_operation` and `GET /v1/workflows`",
        annotations(
            title = "List workflow runs",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn list_workflow_runs(&self, Parameters(input): Parameters<RunQuery>) -> CallToolResult {
        let read = async {
            let path = format!("/workflows/{}/runs", segment(&input.workflow)?);
            let mut query = json!(input.page);
            query["status"] = json!(input.status);
            query["transaction_id"] = json!(input.transaction_id);
            self.get(path, query).await
        };
        answer(read.await)
    }

    #[tool(
        description = "Show one workflow run and what each step did",
        annotations(
            title = "Read a workflow run",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn get_workflow_run(&self, Parameters(input): Parameters<RunId>) -> CallToolResult {
        let read = async {
            let (workflow, run) = (segment(&input.workflow)?, segment(&input.run_id)?);
            self.get(format!("/workflows/{workflow}/runs/{run}"), json!({}))
                .await
        };
        answer(read.await)
    }

    #[tool(
        description = "Search everything else the API can read, by words. Returns ids for `call_operation`",
        annotations(
            title = "Find operations",
            read_only_hint = true,
            open_world_hint = false
        )
    )]
    async fn find_operations(&self, Parameters(input): Parameters<Words>) -> CallToolResult {
        let readable = catalogue::all().iter().filter(|item| offered(item));
        let found = catalogue::search(readable, &input.query);
        let shown: Vec<Value> = found
            .iter()
            .take(MOST_OPERATIONS)
            .map(|operation| operation.describe())
            .collect();
        answer(Ok(json!({"matches": found.len(), "operations": shown})))
    }

    #[tool(
        description = "Read with one operation from `find_operations`. It never changes anything",
        annotations(title = "Call a read", read_only_hint = true, open_world_hint = false)
    )]
    async fn call_operation(&self, Parameters(input): Parameters<Call>) -> CallToolResult {
        answer(self.call(input).await)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn everything_the_old_server_could_read_is_still_offered() {
        let missing: Vec<&str> = catalogue::all()
            .iter()
            .filter(|operation| operation.path.starts_with("/v1/"))
            .filter(|operation| operation.reads && operation.takes_key && !offered(operation))
            .map(|operation| operation.id.as_str())
            .collect();
        assert_eq!(missing, ["GET /v1/subscribers/{id}/inbox-token"]);
    }

    #[test]
    fn nothing_offered_changes_data_or_shows_keys() {
        for operation in catalogue::all().iter().filter(|item| offered(item)) {
            assert!(
                operation.method == "GET" || operation.id == "POST /v1/content/preview",
                "{}",
                operation.id
            );
        }
        for id in [
            "GET /api-keys",
            "GET /sessions",
            "GET /workflows/signing-secret",
        ] {
            assert!(!offered(catalogue::find(id).unwrap()), "{id}");
        }
    }

    #[test]
    fn paths_cannot_escape_their_operation() {
        let operation = catalogue::find("GET /domains/{id}").unwrap();
        let fill = |id: &str| fill(operation, json!({"id": id}).as_object().unwrap());
        assert_eq!(fill("a/../b").unwrap(), "/domains/a%2F..%2Fb");
        assert!(fill("..").is_err());
        assert!(super::fill(operation, &Map::new()).is_err());
    }
}

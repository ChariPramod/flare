use crate::{
    api_keys::ApiKeys,
    broadcasts::Broadcasts,
    contacts::Contacts,
    domains::Domains,
    emails::Emails,
    error::{Error, ErrorResponse, Result},
    events::Events,
    metrics::Metrics,
    segments::Segments,
    suppressions::Suppressions,
    templates::Templates,
    test_inbox::TestInbox,
    webhooks::Webhooks,
    workflows::Workflows,
};
use bytes::Bytes;
use reqwest::{Method, Response, StatusCode, header};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use uuid::Uuid;

const DEFAULT_URL: &str = "http://localhost:4000";
const DEFAULT_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_RETRIES: u32 = 3;
const FIRST_PAUSE: Duration = Duration::from_millis(500);
const LONGEST_PAUSE: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct Flare {
    inner: Arc<Inner>,
}

struct Inner {
    http: reqwest::Client,
    base_url: String,
    api_key: String,
    timeout: Duration,
    retries: u32,
}

pub struct Builder {
    api_key: String,
    base_url: String,
    timeout: Duration,
    retries: u32,
}

impl Builder {
    pub fn base_url(mut self, url: impl Into<String>) -> Self {
        self.base_url = url.into();
        self
    }

    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn retries(mut self, retries: u32) -> Self {
        self.retries = retries;
        self
    }

    pub fn build(self) -> Result<Flare> {
        if self.api_key.is_empty() {
            return Err(Error::Configuration("an API key is required".into()));
        }
        let base_url = self.base_url.trim_end_matches('/').to_owned();
        if !base_url.starts_with("http://") && !base_url.starts_with("https://") {
            return Err(Error::Configuration(format!(
                "{base_url} is not an HTTP address"
            )));
        }
        let http = reqwest::Client::builder()
            .user_agent(concat!("flare-rust/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(Error::Network)?;
        Ok(Flare {
            inner: Arc::new(Inner {
                http,
                base_url,
                api_key: self.api_key,
                timeout: self.timeout,
                retries: self.retries,
            }),
        })
    }
}

impl Flare {
    pub fn new(api_key: impl Into<String>) -> Result<Self> {
        Self::builder(api_key).build()
    }

    pub fn builder(api_key: impl Into<String>) -> Builder {
        Builder {
            api_key: api_key.into(),
            base_url: DEFAULT_URL.into(),
            timeout: DEFAULT_TIMEOUT,
            retries: DEFAULT_RETRIES,
        }
    }

    pub fn from_env() -> Result<Self> {
        let api_key = std::env::var("FLARE_API_KEY")
            .map_err(|_| Error::Configuration("set FLARE_API_KEY".into()))?;
        let builder = Self::builder(api_key);
        match std::env::var("FLARE_API_URL") {
            Ok(url) => builder.base_url(url).build(),
            Err(_) => builder.build(),
        }
    }

    pub fn emails(&self) -> Emails<'_> {
        Emails(self)
    }

    pub fn domains(&self) -> Domains<'_> {
        Domains(self)
    }

    pub fn api_keys(&self) -> ApiKeys<'_> {
        ApiKeys(self)
    }

    pub fn contacts(&self) -> Contacts<'_> {
        Contacts(self)
    }

    pub fn segments(&self) -> Segments<'_> {
        Segments(self)
    }

    pub fn templates(&self) -> Templates<'_> {
        Templates(self)
    }

    pub fn broadcasts(&self) -> Broadcasts<'_> {
        Broadcasts(self)
    }

    pub fn metrics(&self) -> Metrics<'_> {
        Metrics(self)
    }

    pub fn webhooks(&self) -> Webhooks<'_> {
        Webhooks(self)
    }

    pub fn events(&self) -> Events<'_> {
        Events(self)
    }

    pub fn test_inbox(&self) -> TestInbox<'_> {
        TestInbox(self)
    }

    pub fn suppressions(&self) -> Suppressions<'_> {
        Suppressions(self)
    }

    pub fn workflows(&self) -> Workflows<'_> {
        Workflows(self)
    }

    pub fn request(&self, method: Method, path: impl Into<String>) -> Request<'_> {
        Request {
            client: &self.inner,
            method,
            path: path.into(),
            query: Vec::new(),
            headers: Vec::new(),
            body: None,
            idempotency_key: None,
            timeout: Some(self.inner.timeout),
            retries: self.inner.retries,
        }
    }

    pub(crate) fn get(&self, path: impl Into<String>) -> Request<'_> {
        self.request(Method::GET, path)
    }

    pub(crate) fn post(&self, path: impl Into<String>) -> Request<'_> {
        self.request(Method::POST, path)
    }

    pub(crate) fn patch(&self, path: impl Into<String>) -> Request<'_> {
        self.request(Method::PATCH, path)
    }

    pub(crate) fn delete(&self, path: impl Into<String>) -> Request<'_> {
        self.request(Method::DELETE, path)
    }
}

pub struct Request<'a> {
    client: &'a Inner,
    method: Method,
    path: String,
    query: Vec<(String, String)>,
    headers: Vec<(&'static str, String)>,
    body: Option<(&'static str, Bytes)>,
    idempotency_key: Option<String>,
    timeout: Option<Duration>,
    retries: u32,
}

impl Request<'_> {
    pub fn query(mut self, parameters: &impl Serialize) -> Result<Self> {
        if let Value::Object(fields) = serde_json::to_value(parameters).map_err(Error::Decode)? {
            for (name, value) in fields {
                match value {
                    Value::Null => {}
                    Value::String(text) => self.query.push((name, text)),
                    other => self.query.push((name, other.to_string())),
                }
            }
        }
        Ok(self)
    }

    pub fn header(mut self, name: &'static str, value: impl Into<String>) -> Self {
        self.headers.push((name, value.into()));
        self
    }

    pub fn json(self, body: &impl Serialize) -> Result<Self> {
        let body = serde_json::to_vec(body).map_err(Error::Decode)?;
        Ok(self.body("application/json", body))
    }

    pub fn body(mut self, content_type: &'static str, body: impl Into<Bytes>) -> Self {
        self.body = Some((content_type, body.into()));
        self
    }

    pub fn idempotency_key(mut self, key: Option<String>) -> Self {
        self.idempotency_key = Some(key.unwrap_or_else(|| Uuid::new_v4().to_string()));
        self
    }

    pub fn timeout(mut self, timeout: Option<Duration>) -> Self {
        self.timeout = timeout;
        self
    }

    pub fn retries(mut self, retries: u32) -> Self {
        self.retries = retries;
        self
    }

    pub async fn text(self) -> Result<String> {
        self.response().await?.text().await.map_err(Error::Network)
    }

    pub async fn send<T: DeserializeOwned>(self) -> Result<T> {
        let body = self
            .response()
            .await?
            .bytes()
            .await
            .map_err(Error::Network)?;
        serde_json::from_slice(&body).map_err(Error::Decode)
    }

    pub async fn response(self) -> Result<Response> {
        let mut attempt = 0;
        loop {
            let outcome = self.attempt().await;
            let Some(pause) = self.retry_pause(&outcome, attempt) else {
                return accept(outcome.map_err(Error::Network)?).await;
            };
            tokio::time::sleep(pause).await;
            attempt += 1;
        }
    }

    async fn attempt(&self) -> reqwest::Result<Response> {
        let url = format!("{}{}", self.client.base_url, self.path);
        let mut request = self
            .client
            .http
            .request(self.method.clone(), url)
            .bearer_auth(&self.client.api_key)
            .query(&self.query);
        for (name, value) in &self.headers {
            request = request.header(*name, value);
        }
        if let Some(timeout) = self.timeout {
            request = request.timeout(timeout);
        }
        if let Some(key) = &self.idempotency_key {
            request = request.header("idempotency-key", key);
        }
        if let Some((content_type, body)) = &self.body {
            request = request
                .header(header::CONTENT_TYPE, *content_type)
                .body(body.clone());
        }
        request.send().await
    }

    fn retry_pause(&self, outcome: &reqwest::Result<Response>, attempt: u32) -> Option<Duration> {
        let repeatable = self.method != Method::POST || self.idempotency_key.is_some();
        let retry = match outcome {
            Ok(response) => {
                response.status() == StatusCode::TOO_MANY_REQUESTS
                    || (repeatable && response.status().is_server_error())
            }
            Err(error) => error.is_connect() || repeatable,
        };
        if !retry || attempt >= self.retries {
            return None;
        }
        let advised = outcome.as_ref().ok().and_then(|response| {
            let seconds = response.headers().get(header::RETRY_AFTER)?;
            seconds.to_str().ok()?.parse().ok().map(Duration::from_secs)
        });
        let pause = advised.unwrap_or_else(|| {
            FIRST_PAUSE.mul_f64(f64::from(2u32.pow(attempt.min(10))) * rand::random_range(0.5..1.0))
        });
        (pause <= LONGEST_PAUSE).then_some(pause)
    }
}

async fn accept(response: Response) -> Result<Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let request_id = response
        .headers()
        .get("x-request-id")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let body = response.bytes().await.map_err(Error::Network)?;
    let described = serde_json::from_slice(&body).unwrap_or_else(|_| ErrorResponse {
        status: status.as_u16(),
        name: "unexpected_response".into(),
        message: format!("The server answered {status}"),
        hint: None,
        request_id: None,
    });
    Err(Error::Api(Box::new(ErrorResponse {
        request_id,
        ..described
    })))
}

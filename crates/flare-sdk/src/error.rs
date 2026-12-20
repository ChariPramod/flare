use serde::Deserialize;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Api(Box<ErrorResponse>),
    #[error("could not reach the Flare API: {}", root_cause(.0))]
    Network(#[source] reqwest::Error),
    #[error("the Flare API sent an unexpected response: {0}")]
    Decode(#[source] serde_json::Error),
    #[error("{0}")]
    Configuration(String),
    #[error("the webhook is not authentic: {0}")]
    Signature(&'static str),
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ErrorResponse {
    #[serde(rename = "statusCode")]
    pub status: u16,
    pub name: String,
    pub message: String,
    #[serde(default)]
    pub hint: Option<String>,
    #[serde(skip)]
    pub request_id: Option<String>,
}

impl std::fmt::Display for ErrorResponse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({} {})", self.message, self.status, self.name)?;
        if let Some(hint) = &self.hint {
            write!(f, ". {hint}")?;
        }
        Ok(())
    }
}

impl Error {
    pub fn response(&self) -> Option<&ErrorResponse> {
        match self {
            Self::Api(response) => Some(response),
            _ => None,
        }
    }
}

fn root_cause(error: &reqwest::Error) -> String {
    let mut cause: &dyn std::error::Error = error;
    while let Some(source) = cause.source() {
        cause = source;
    }
    cause.to_string()
}

use crate::render::RenderError;
use axum::http::StatusCode;
use flare_core::ApiError;
use serde_json::{Value, json};

const LONGEST_PAUSE: u64 = 3600;
const POLICY_PAUSE: u64 = 300;

#[derive(Debug)]
pub enum Failure {
    Fatal {
        code: &'static str,
        message: String,
        output: Option<Value>,
    },
    Retry {
        code: &'static str,
        message: String,
        output: Option<Value>,
    },
    Pause {
        seconds: u64,
        message: String,
    },
}

impl Failure {
    pub fn fatal(code: &'static str, message: impl Into<String>) -> Self {
        Self::Fatal {
            code,
            message: message.into(),
            output: None,
        }
    }

    pub fn retry(code: &'static str, message: impl Into<String>) -> Self {
        Self::Retry {
            code,
            message: message.into(),
            output: None,
        }
    }

    pub fn answered(mut self, answer: Value) -> Self {
        if let Self::Fatal { output, .. } | Self::Retry { output, .. } = &mut self {
            *output = Some(answer);
        }
        self
    }

    pub fn of_sending(error: ApiError) -> Self {
        let paused = format!("{}: {}", error.name, error.message);
        match error.status {
            StatusCode::TOO_MANY_REQUESTS => Self::Pause {
                seconds: error.retry_after.unwrap_or(60).clamp(60, LONGEST_PAUSE),
                message: paused,
            },
            StatusCode::FORBIDDEN if error.name == "validation_error" => {
                Self::fatal("domain_not_verified", error.message)
            }
            StatusCode::FORBIDDEN => Self::Pause {
                seconds: POLICY_PAUSE,
                message: paused,
            },
            StatusCode::CONFLICT => Self::retry("internal_error", error.message),
            _ if error.is_internal() => error.into(),
            _ => Self::fatal(error.name, error.message),
        }
    }
}

impl From<ApiError> for Failure {
    fn from(error: ApiError) -> Self {
        tracing::error!(error = %error, "workflow step failed");
        Self::retry("internal_error", "An unexpected error occurred.")
    }
}

impl From<sqlx::Error> for Failure {
    fn from(error: sqlx::Error) -> Self {
        ApiError::from(error).into()
    }
}

impl From<anyhow::Error> for Failure {
    fn from(error: anyhow::Error) -> Self {
        ApiError::from(error).into()
    }
}

impl From<Box<RenderError>> for Failure {
    fn from(error: Box<RenderError>) -> Self {
        Self::Fatal {
            code: "render_failed",
            message: error.message.clone(),
            output: Some(json!({"render_error": error})),
        }
    }
}

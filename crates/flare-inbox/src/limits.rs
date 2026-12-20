use flare_core::config::Config;

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub message_bytes: usize,
    pub attachment_bytes: usize,
    pub attachments: usize,
    pub header_bytes: usize,
    pub daily_messages: usize,
    pub daily_bytes: usize,
}

impl Limits {
    pub fn load(config: &Config) -> Self {
        let read = |name: &str, default: usize| {
            config
                .env
                .get(name)
                .and_then(|value| value.parse().ok())
                .filter(|value| *value > 0)
                .unwrap_or(default)
        };
        Self {
            message_bytes: read("INBOUND_MIME_LIMIT", 25 * 1024 * 1024),
            attachment_bytes: read("INBOUND_ATTACHMENT_LIMIT", 10 * 1024 * 1024),
            attachments: read("INBOUND_ATTACHMENT_COUNT", 100),
            header_bytes: read("INBOUND_HEADER_LIMIT", 128 * 1024),
            daily_messages: read("INBOUND_DAILY_MESSAGES", 100_000),
            daily_bytes: read("INBOUND_DAILY_BYTES", 20 * 1024 * 1024 * 1024),
        }
    }
}

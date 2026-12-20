use bytes::{Buf, BytesMut};
use rustls::ClientConfig;
use rustls_pki_types::ServerName;
use std::{fmt, future::Future, io, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt},
    time::timeout,
};
use tokio_rustls::TlsConnector;

const MAX_REPLY: usize = 64 * 1024;
const MAX_TEXT: usize = 2_000;

pub trait Io: AsyncRead + AsyncWrite + Send + Unpin {}

impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

#[derive(Debug)]
pub enum Lost {
    Closed,
    TimedOut(Duration),
    Malformed(String),
    Broken(io::Error),
}

impl fmt::Display for Lost {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => f.write_str("The server closed the connection."),
            Self::TimedOut(limit) => write!(f, "No answer within {limit:?}."),
            Self::Malformed(line) => write!(f, "The server sent an invalid reply: {line}"),
            Self::Broken(error) => write!(f, "The connection failed: {error}"),
        }
    }
}

pub async fn within<T>(
    limit: Duration,
    work: impl Future<Output = io::Result<T>>,
) -> Result<T, Lost> {
    match timeout(limit, work).await {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) if error.kind() == io::ErrorKind::UnexpectedEof => Err(Lost::Closed),
        Ok(Err(error)) => Err(Lost::Broken(error)),
        Err(_) => Err(Lost::TimedOut(limit)),
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reply {
    pub code: u16,
    pub enhanced_code: Option<String>,
    pub lines: Vec<String>,
}

pub fn enhanced_code(text: &str) -> Option<&str> {
    let candidate = text.split_whitespace().next()?;
    let mut parts = candidate.split('.');
    let class = parts.next()?;
    let valid = matches!(class, "2" | "4" | "5")
        && [parts.next()?, parts.next()?].iter().all(|part| {
            (1..=3).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit())
        })
        && parts.next().is_none();
    valid.then_some(candidate)
}

impl Reply {
    fn new(code: u16, lines: Vec<String>) -> Self {
        let enhanced_code = lines
            .first()
            .and_then(|line| enhanced_code(line))
            .map(ToOwned::to_owned);
        Self {
            code,
            enhanced_code,
            lines,
        }
    }

    pub fn positive(&self) -> bool {
        self.code / 100 == 2
    }

    pub fn text(&self) -> String {
        let mut text = String::new();
        for (index, line) in self.lines.iter().enumerate() {
            let line = match &self.enhanced_code {
                Some(code) if index > 0 => line.strip_prefix(code.as_str()).unwrap_or(line),
                _ => line,
            }
            .trim();
            if !text.is_empty() && !line.is_empty() {
                text.push(' ');
            }
            text.push_str(line);
        }
        text.chars().take(MAX_TEXT).collect()
    }

    pub fn redact(&mut self, secrets: &[&str]) {
        for line in &mut self.lines {
            for secret in secrets.iter().filter(|secret| !secret.is_empty()) {
                *line = line.replace(secret, "[redacted]");
            }
        }
    }
}

fn parse_line(line: &[u8]) -> Option<(u16, bool, String)> {
    let code = std::str::from_utf8(line.get(..3)?).ok()?;
    if !code.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let code: u16 = code.parse().ok()?;
    let last = match line.get(3) {
        None | Some(b' ') => true,
        Some(b'-') => false,
        Some(_) => return None,
    };
    let text = String::from_utf8_lossy(line.get(4..).unwrap_or_default())
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect::<String>()
        .trim()
        .to_owned();
    (200..600).contains(&code).then_some((code, last, text))
}

pub struct TlsDetails {
    pub version: Option<String>,
    pub cipher: Option<String>,
}

pub struct Wire {
    io: Box<dyn Io>,
    buffer: BytesMut,
}

impl Wire {
    pub fn new(io: impl Io + 'static) -> Self {
        Self {
            io: Box::new(io),
            buffer: BytesMut::with_capacity(4096),
        }
    }

    pub async fn secure(
        self,
        config: Arc<ClientConfig>,
        name: ServerName<'static>,
        limit: Duration,
    ) -> Result<(Self, TlsDetails), Lost> {
        if !self.buffer.is_empty() {
            return Err(Lost::Malformed(
                "unexpected data before the TLS handshake".into(),
            ));
        }
        let stream = within(limit, TlsConnector::from(config).connect(name, self.io)).await?;
        let session = stream.get_ref().1;
        let details = TlsDetails {
            version: session
                .protocol_version()
                .and_then(|version| version.as_str())
                .map(|version| version.replace("TLSv1_", "TLSv1.")),
            cipher: session
                .negotiated_cipher_suite()
                .and_then(|suite| suite.suite().as_str())
                .map(ToOwned::to_owned),
        };
        Ok((Self::new(stream), details))
    }

    pub async fn write(&mut self, bytes: &[u8], limit: Duration) -> Result<(), Lost> {
        within(limit, async {
            self.io.write_all(bytes).await?;
            self.io.flush().await
        })
        .await
    }

    pub async fn has_input(&mut self) -> bool {
        if self.buffer.is_empty() {
            let _ = timeout(Duration::ZERO, self.io.read_buf(&mut self.buffer)).await;
        }
        !self.buffer.is_empty()
    }

    pub async fn reply(&mut self, limit: Duration) -> Result<Reply, Lost> {
        timeout(limit, self.read_reply())
            .await
            .unwrap_or(Err(Lost::TimedOut(limit)))
    }

    async fn read_reply(&mut self) -> Result<Reply, Lost> {
        let mut lines = Vec::new();
        let mut size = 0;
        loop {
            let line = self.read_line().await?;
            size += line.len();
            let (code, last, text) = parse_line(&line).ok_or_else(|| {
                let shown = String::from_utf8_lossy(&line);
                let shown = shown.chars().filter(|character| !character.is_control());
                Lost::Malformed(shown.take(200).collect())
            })?;
            lines.push(text);
            if last {
                return Ok(Reply::new(code, lines));
            }
            if size > MAX_REPLY {
                return Err(Lost::Malformed("the reply is too long".into()));
            }
        }
    }

    async fn read_line(&mut self) -> Result<Vec<u8>, Lost> {
        loop {
            if let Some(end) = self.buffer.iter().position(|byte| *byte == b'\n') {
                let mut line = self.buffer.split_to(end).to_vec();
                self.buffer.advance(1);
                if line.last() == Some(&b'\r') {
                    line.pop();
                }
                return Ok(line);
            }
            if self.buffer.len() > MAX_REPLY {
                return Err(Lost::Malformed("the reply is too long".into()));
            }
            match self.io.read_buf(&mut self.buffer).await {
                Ok(0) => return Err(Lost::Closed),
                Ok(_) => {}
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => {
                    return Err(Lost::Closed);
                }
                Err(error) => return Err(Lost::Broken(error)),
            }
        }
    }
}

pub fn encode(raw: &[u8]) -> Vec<u8> {
    let mut encoded = Vec::with_capacity(raw.len() + raw.len() / 64 + 2);
    let mut rest = raw;
    while !rest.is_empty() {
        let end = rest
            .iter()
            .position(|byte| matches!(byte, b'\r' | b'\n'))
            .unwrap_or(rest.len());
        if rest.first() == Some(&b'.') {
            encoded.push(b'.');
        }
        encoded.extend_from_slice(&rest[..end]);
        encoded.extend_from_slice(b"\r\n");
        rest = &rest[end..];
        rest = rest
            .strip_prefix(b"\r\n")
            .or_else(|| rest.strip_prefix(b"\r"))
            .or_else(|| rest.strip_prefix(b"\n"))
            .unwrap_or(rest);
    }
    encoded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bodies_are_dot_stuffed_and_use_one_line_ending() {
        assert_eq!(encode(b"a\r\n.b\r\n..\r\n"), b"a\r\n..b\r\n...\r\n");
        assert_eq!(
            encode(b"a\n.\nRSET\r.\rb"),
            b"a\r\n..\r\nRSET\r\n..\r\nb\r\n"
        );
        assert_eq!(encode(b"a\r\n\r\nb"), b"a\r\n\r\nb\r\n");
        assert_eq!(encode(b""), b"");
    }

    #[tokio::test]
    async fn replies_are_read_across_lines_and_bounded() {
        let read = |input: &'static [u8]| async move {
            let mut wire = Wire::new(tokio::io::join(input, tokio::io::sink()));
            wire.reply(Duration::from_secs(1)).await
        };
        let reply = read(b"550-5.1.1 No such\r\n550 5.1.1 user\x00 here\r\n")
            .await
            .unwrap();
        assert_eq!(reply.enhanced_code.as_deref(), Some("5.1.1"));
        assert_eq!(reply.text(), "5.1.1 No such user  here");
        assert_eq!(read(b"250\r\n").await.unwrap().code, 250);
        assert!(matches!(read(b"").await, Err(Lost::Closed)));
        assert!(matches!(read(b"hello\r\n").await, Err(Lost::Malformed(_))));
        assert!(matches!(read(b"250-a\r\n").await, Err(Lost::Closed)));
    }

    #[test]
    fn enhanced_codes_need_three_numeric_parts() {
        assert_eq!(enhanced_code("5.7.26 blocked"), Some("5.7.26"));
        for text in ["", "3.1.1 x", "5.1 x", "5.1.1.1 x", "5.a.1 x", "10.0.0.1 x"] {
            assert_eq!(enhanced_code(text), None, "{text}");
        }
    }
}

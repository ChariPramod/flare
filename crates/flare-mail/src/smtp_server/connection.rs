use super::{
    Handler, Reply, ServerOptions, Session,
    command::{Path, path, split},
    data::{Decoder, Progress},
};
use crate::smtp::wire::Io;
use base64::{
    Engine,
    alphabet::STANDARD,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use bytes::{Buf, Bytes, BytesMut};
use rustls::ServerConfig;
use std::{io, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, copy, empty, sink},
    time::{Instant, timeout, timeout_at},
};
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;

const MAX_LINE: usize = 4096;
const READ_SIZE: usize = 16 * 1024;
const STRANGER_PATIENCE: Duration = Duration::from_secs(60);
const IDLE: Duration = Duration::from_secs(300);
const UPLOAD: Duration = Duration::from_secs(900);
const LINGER: Duration = Duration::from_secs(1);
const MAX_UNREAD: u64 = 1024 * 1024;
const MAX_MISTAKES: usize = 10;
const MAX_FAILED_LOGINS: usize = 3;
const OVERSIZE_ALLOWANCE: usize = 1024 * 1024;
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

pub enum End {
    Closed,
    Idle,
    Stopping,
    Overlong,
}

impl From<io::Error> for End {
    fn from(_: io::Error) -> Self {
        Self::Closed
    }
}

enum Next {
    Continue,
    Close,
}

struct Envelope {
    from: String,
    to: Vec<String>,
}

pub struct Connection<H: Handler> {
    io: Box<dyn Io>,
    input: BytesMut,
    output: Vec<u8>,
    options: Arc<ServerOptions>,
    handler: Arc<H>,
    stop: CancellationToken,
    session: Session<H::Account>,
    envelope: Option<Envelope>,
    mistakes: usize,
    failed_logins: usize,
}

impl<H: Handler> Connection<H> {
    pub fn new(
        io: Box<dyn Io>,
        peer: SocketAddr,
        options: Arc<ServerOptions>,
        handler: Arc<H>,
        stop: CancellationToken,
    ) -> Self {
        Self {
            io,
            input: BytesMut::new(),
            output: Vec::new(),
            options,
            handler,
            stop,
            session: Session {
                peer,
                helo: String::new(),
                tls: false,
                account: None,
            },
            envelope: None,
            mistakes: 0,
            failed_logins: 0,
        }
    }

    pub async fn run(mut self, encrypted: bool) {
        let ended = self.converse(encrypted).await;
        let farewell = match ended {
            Ok(()) => None,
            Err(End::Closed) => return,
            Err(End::Idle) => Some((421, "4.4.2", "Closing an idle connection.")),
            Err(End::Stopping) => Some((421, "4.3.2", "The server is shutting down.")),
            Err(End::Overlong) => Some((500, "5.5.2", "The line is too long.")),
        };
        if let Some((code, enhanced_code, text)) = farewell {
            self.say(code, enhanced_code, text);
        }
        if self.flush().await.is_ok() && self.io.shutdown().await.is_ok() {
            let mut unread = self.io.take(MAX_UNREAD);
            let _ = timeout(LINGER, copy(&mut unread, &mut sink())).await;
        }
    }

    async fn converse(&mut self, encrypted: bool) -> Result<(), End> {
        if encrypted && let Some(config) = self.options.tls.clone() {
            self.encrypt(config).await?;
        }
        let greeting = format!("220 {} ESMTP Flare\r\n", self.options.hostname);
        self.output.extend_from_slice(greeting.as_bytes());
        loop {
            let line = self.read_line().await?;
            let mistakes = self.mistakes;
            if let Next::Close = self.obey(&line).await? {
                return Ok(());
            }
            if self.mistakes > mistakes && self.mistakes >= MAX_MISTAKES {
                self.say(421, "4.7.0", "Too many errors on this connection.");
                return Ok(());
            }
        }
    }

    fn say(&mut self, code: u16, enhanced_code: &str, text: &str) {
        let text: String = text
            .chars()
            .map(|character| {
                if character.is_control() {
                    ' '
                } else {
                    character
                }
            })
            .collect();
        let line = format!("{code} {enhanced_code} {}\r\n", text.trim());
        self.output.extend_from_slice(line.as_bytes());
    }

    fn mistake(&mut self, code: u16, enhanced_code: &str, text: &str) {
        self.mistakes += 1;
        self.say(code, enhanced_code, text);
    }

    fn refuse(&mut self, reply: &Reply) {
        if (400..600).contains(&reply.code) {
            self.say(reply.code, reply.enhanced_code, &reply.text);
        } else {
            self.say(451, "4.3.0", &reply.text);
        }
    }

    async fn flush(&mut self) -> Result<(), End> {
        if self.output.is_empty() {
            return Ok(());
        }
        let output = std::mem::take(&mut self.output);
        let sent = timeout(IDLE, async {
            self.io.write_all(&output).await?;
            self.io.flush().await
        });
        Ok(sent.await.map_err(|_| End::Closed)??)
    }

    async fn fill(&mut self, deadline: Instant) -> Result<(), End> {
        self.flush().await?;
        self.input.reserve(READ_SIZE);
        let read = tokio::select! {
            biased;
            () = self.stop.cancelled() => return Err(End::Stopping),
            read = timeout_at(deadline, self.io.read_buf(&mut self.input)) => read,
        };
        match read {
            Err(_) => Err(End::Idle),
            Ok(Ok(0)) => Err(End::Closed),
            Ok(Ok(_)) => Ok(()),
            Ok(Err(_)) => Err(End::Closed),
        }
    }

    async fn read_line(&mut self) -> Result<Vec<u8>, End> {
        let stranger = self.options.require_auth && self.session.account.is_none();
        let patience = if stranger { STRANGER_PATIENCE } else { IDLE };
        let deadline = Instant::now() + patience;
        loop {
            match self.input.iter().position(|byte| *byte == b'\n') {
                Some(end) if end < MAX_LINE => {
                    let line = self.input.split_to(end).to_vec();
                    self.input.advance(1);
                    return Ok(line);
                }
                Some(_) => return Err(End::Overlong),
                None if self.input.len() >= MAX_LINE => return Err(End::Overlong),
                None => self.fill(deadline).await?,
            }
        }
    }

    async fn obey(&mut self, line: &[u8]) -> Result<Next, End> {
        let Some(line) = line
            .strip_suffix(b"\r")
            .and_then(|line| std::str::from_utf8(line).ok())
            .filter(|line| !line.chars().any(char::is_control))
        else {
            self.mistake(
                500,
                "5.5.2",
                "Commands are plain text lines that end with CRLF.",
            );
            return Ok(Next::Continue);
        };
        let (verb, argument) = split(line);
        match verb.as_str() {
            "EHLO" | "HELO" => self.hello(&verb, argument),
            "STARTTLS" => return self.starttls(argument).await,
            "AUTH" => return self.auth(argument).await,
            "MAIL" => self.mail(argument),
            "RCPT" => self.recipient(argument).await,
            "DATA" => return self.data(argument).await,
            "RSET" => {
                self.envelope = None;
                self.say(250, "2.0.0", "Reset.");
            }
            "NOOP" => self.say(250, "2.0.0", "Ok."),
            "VRFY" => self.say(252, "2.5.2", "Send a message to find out."),
            "QUIT" => {
                self.say(221, "2.0.0", "Bye.");
                return Ok(Next::Close);
            }
            _ => self.mistake(502, "5.5.1", "This command is not supported."),
        }
        Ok(Next::Continue)
    }

    fn hello(&mut self, verb: &str, name: &str) {
        if name.is_empty() || name.len() > 255 || name.contains(char::is_whitespace) {
            return self.mistake(
                501,
                "5.5.4",
                "Say which host you are, as in EHLO example.com.",
            );
        }
        name.clone_into(&mut self.session.helo);
        self.envelope = None;
        let greeting = format!("{} greets {name}", self.options.hostname);
        if verb == "HELO" {
            self.output
                .extend_from_slice(format!("250 {greeting}\r\n").as_bytes());
            return;
        }
        let mut lines = vec![
            greeting,
            "PIPELINING".to_owned(),
            format!("SIZE {}", self.options.max_message_bytes),
            "8BITMIME".to_owned(),
        ];
        if self.options.tls.is_some() && !self.session.tls {
            lines.push("STARTTLS".to_owned());
        }
        if self.options.require_auth && self.may_authenticate() {
            lines.push("AUTH PLAIN LOGIN".to_owned());
        }
        for line in lines {
            self.output
                .extend_from_slice(format!("250-{line}\r\n").as_bytes());
        }
        self.output
            .extend_from_slice(b"250 ENHANCEDSTATUSCODES\r\n");
    }

    fn may_authenticate(&self) -> bool {
        self.session.tls || !self.options.require_tls_for_auth
    }

    async fn starttls(&mut self, argument: &str) -> Result<Next, End> {
        let Some(config) = self.options.tls.clone().filter(|_| !self.session.tls) else {
            self.mistake(503, "5.5.1", "TLS is already active or not available.");
            return Ok(Next::Continue);
        };
        if !argument.is_empty() {
            self.mistake(501, "5.5.4", "STARTTLS takes no argument.");
            return Ok(Next::Continue);
        }
        self.input.clear();
        self.say(220, "2.0.0", "Ready to start TLS.");
        self.flush().await?;
        self.encrypt(config).await?;
        Ok(Next::Continue)
    }

    async fn encrypt(&mut self, config: Arc<ServerConfig>) -> Result<(), End> {
        let plain = std::mem::replace(&mut self.io, Box::new(empty()));
        let handshake = TlsAcceptor::from(config).accept(plain);
        let stream = timeout(STRANGER_PATIENCE, handshake)
            .await
            .map_err(|_| End::Closed)??;
        self.io = Box::new(stream);
        self.session.tls = true;
        self.session.helo.clear();
        self.session.account = None;
        self.envelope = None;
        Ok(())
    }

    async fn auth(&mut self, argument: &str) -> Result<Next, End> {
        if !self.options.require_auth {
            self.mistake(502, "5.5.1", "This server does not use authentication.");
            return Ok(Next::Continue);
        }
        if !self.may_authenticate() {
            self.mistake(538, "5.7.11", "Start TLS before you authenticate.");
            return Ok(Next::Continue);
        }
        if self.session.account.is_some() || self.envelope.is_some() {
            self.mistake(503, "5.5.1", "Authenticate once, before MAIL FROM.");
            return Ok(Next::Continue);
        }
        let (mechanism, initial) = split(argument);
        let initial = Some(initial).filter(|initial| !initial.is_empty());
        let credentials = match mechanism.as_str() {
            "PLAIN" => self.plain(initial).await?,
            "LOGIN" => self.login(initial).await?,
            _ => {
                self.mistake(504, "5.5.4", "Use AUTH PLAIN or AUTH LOGIN.");
                return Ok(Next::Continue);
            }
        };
        let Some((user, password)) = credentials else {
            self.mistake(501, "5.5.2", "The credentials could not be read.");
            return Ok(Next::Continue);
        };
        let peer = self.session.peer.ip();
        self.session.account = match self.handler.sign_in(&user, &password, peer).await {
            Ok(account) => account,
            Err(reply) => {
                self.refuse(&reply);
                return Ok(Next::Continue);
            }
        };
        if self.session.account.is_some() {
            self.say(235, "2.7.0", "Authenticated.");
            return Ok(Next::Continue);
        }
        self.failed_logins += 1;
        self.say(535, "5.7.8", "The credentials are not valid.");
        Ok(if self.failed_logins < MAX_FAILED_LOGINS {
            Next::Continue
        } else {
            Next::Close
        })
    }

    async fn challenge(&mut self, prompt: &str) -> Result<Option<String>, End> {
        self.output
            .extend_from_slice(format!("334 {prompt}\r\n").as_bytes());
        let line = self.read_line().await?;
        Ok(decode(line.strip_suffix(b"\r").unwrap_or(&line)))
    }

    async fn plain(&mut self, initial: Option<&str>) -> Result<Option<(String, String)>, End> {
        let token = match initial {
            Some(initial) => decode(initial.as_bytes()),
            None => self.challenge("").await?,
        };
        Ok(token.and_then(|token| {
            let mut parts = token.split('\0').skip(1);
            let credentials = (parts.next()?.to_owned(), parts.next()?.to_owned());
            parts.next().is_none().then_some(credentials)
        }))
    }

    async fn login(&mut self, initial: Option<&str>) -> Result<Option<(String, String)>, End> {
        let user = match initial {
            Some(initial) => decode(initial.as_bytes()),
            None => self.challenge("VXNlcm5hbWU6").await?,
        };
        let Some(user) = user else {
            return Ok(None);
        };
        let password = self.challenge("UGFzc3dvcmQ6").await?;
        Ok(password.map(|password| (user, password)))
    }

    fn mail(&mut self, argument: &str) {
        if self.session.helo.is_empty() {
            return self.mistake(503, "5.5.1", "Send EHLO first.");
        }
        if self.options.require_auth && self.session.account.is_none() {
            let hint = if self.may_authenticate() {
                "Authenticate first."
            } else {
                "Start TLS and authenticate first."
            };
            return self.mistake(530, "5.7.0", hint);
        }
        if self.envelope.is_some() {
            return self.mistake(503, "5.5.1", "A message is already in progress.");
        }
        let Some(Path {
            address,
            parameters,
        }) = path(argument, "FROM:")
        else {
            return self.mistake(501, "5.1.7", "Use MAIL FROM:<you@example.com>.");
        };
        for (name, value) in parameters {
            match (name.as_str(), value.as_deref()) {
                ("SIZE", Some(size)) => match size.parse::<usize>() {
                    Ok(size) if size > self.options.max_message_bytes => {
                        return self.say(552, "5.3.4", &self.too_large());
                    }
                    Ok(_) => {}
                    Err(_) => return self.mistake(501, "5.5.4", "SIZE must be a number."),
                },
                ("BODY", Some(kind))
                    if kind.eq_ignore_ascii_case("7BIT")
                        || kind.eq_ignore_ascii_case("8BITMIME") => {}
                ("AUTH", Some(_)) => {}
                _ => {
                    let text = format!("The parameter {name} is not supported.");
                    return self.mistake(555, "5.5.4", &text);
                }
            }
        }
        self.envelope = Some(Envelope {
            from: address,
            to: Vec::new(),
        });
        self.say(250, "2.1.0", "Sender ok.");
    }

    fn too_large(&self) -> String {
        format!(
            "The message is larger than {} bytes.",
            self.options.max_message_bytes
        )
    }

    async fn recipient(&mut self, argument: &str) {
        let Some(envelope) = &self.envelope else {
            return self.mistake(503, "5.5.1", "Send MAIL FROM first.");
        };
        let Some(Path {
            address,
            parameters,
        }) = path(argument, "TO:").filter(|path| !path.address.is_empty())
        else {
            return self.mistake(501, "5.1.3", "Use RCPT TO:<them@example.com>.");
        };
        if let Some((name, _)) = parameters.first() {
            let text = format!("The parameter {name} is not supported.");
            return self.mistake(555, "5.5.4", &text);
        }
        if envelope.to.len() >= self.options.max_recipients {
            let text = format!(
                "A message can have at most {} recipients.",
                self.options.max_recipients
            );
            return self.say(452, "4.5.3", &text);
        }
        let verdict = self
            .handler
            .recipient(&self.session, &envelope.from, &address)
            .await;
        match verdict {
            Ok(()) => {
                if let Some(envelope) = &mut self.envelope {
                    envelope.to.push(address);
                }
                self.say(250, "2.1.5", "Recipient ok.");
            }
            Err(reply) => self.refuse(&reply),
        }
    }

    async fn data(&mut self, argument: &str) -> Result<Next, End> {
        if !argument.is_empty() {
            self.mistake(501, "5.5.4", "DATA takes no argument.");
            return Ok(Next::Continue);
        }
        match self.envelope.take() {
            None => {
                self.mistake(503, "5.5.1", "Send MAIL FROM first.");
                Ok(Next::Continue)
            }
            Some(envelope) if envelope.to.is_empty() => {
                self.envelope = Some(envelope);
                self.mistake(554, "5.5.1", "No recipient was accepted.");
                Ok(Next::Continue)
            }
            Some(envelope) => self.receive(envelope).await,
        }
    }

    async fn receive(&mut self, envelope: Envelope) -> Result<Next, End> {
        self.output
            .extend_from_slice(b"354 End the message with a line that holds a single dot.\r\n");
        let limit = self.options.max_message_bytes;
        let mut decoder = Decoder::new(limit);
        let finish = Instant::now() + UPLOAD;
        loop {
            let (used, progress) = decoder.feed(&self.input);
            self.input.advance(used);
            match progress {
                Progress::Finished => break,
                Progress::Smuggled => {
                    self.say(
                        554,
                        "5.5.2",
                        "Lines must end with CRLF, not a bare CR or LF.",
                    );
                    return Ok(Next::Close);
                }
                Progress::NeedMore
                    if decoder.received() > limit.saturating_mul(2) + OVERSIZE_ALLOWANCE =>
                {
                    self.say(552, "5.3.4", &self.too_large());
                    return Ok(Next::Close);
                }
                Progress::NeedMore => self.fill(finish.min(Instant::now() + IDLE)).await?,
            }
        }
        if decoder.oversized() {
            self.say(552, "5.3.4", &self.too_large());
            return Ok(Next::Continue);
        }
        let raw = Bytes::from(decoder.into_message());
        let accepted = self
            .handler
            .message(&self.session, &envelope.from, &envelope.to, raw)
            .await;
        match accepted {
            Ok(id) => self.say(250, "2.0.0", &format!("Accepted {id}")),
            Err(reply) => self.refuse(&reply),
        }
        Ok(Next::Continue)
    }
}

fn decode(text: &[u8]) -> Option<String> {
    let text = if text == b"=" { b"" } else { text };
    String::from_utf8(BASE64.decode(text).ok()?).ok()
}

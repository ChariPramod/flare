use super::{
    ENVELOPE_STEP, Journal, RecipientResult, Target, TlsPolicy, Verdict,
    wire::{Lost, Reply, TlsDetails, Wire, within},
};
use crate::tls::client_config;
use base64::{Engine, engine::general_purpose::STANDARD};
use rustls::RootCertStore;
use rustls_pki_types::ServerName;
use std::{
    io,
    net::{IpAddr, SocketAddr},
    sync::Arc,
    time::Duration,
};
use tokio::net::{TcpSocket, TcpStream};

const UPLOAD_CHUNK: usize = 64 * 1024;
const PIPELINE_WINDOW: usize = 50;
const ACCEPTANCE_PATIENCE: u32 = 5;
const FAREWELL: Duration = Duration::from_secs(2);

#[derive(Clone, Debug)]
pub struct Outcome {
    pub verdict: Verdict,
    code: Option<u16>,
    enhanced_code: Option<String>,
    reply: String,
}

impl Outcome {
    pub fn local(verdict: Verdict, enhanced_code: Option<&str>, reply: impl Into<String>) -> Self {
        Self {
            verdict,
            code: None,
            enhanced_code: enhanced_code.map(ToOwned::to_owned),
            reply: reply.into(),
        }
    }

    fn lost(verdict: Verdict, lost: &Lost) -> Self {
        Self::local(verdict, None, lost.to_string())
    }

    fn replied(verdict: Verdict, reply: &Reply) -> Self {
        Self {
            verdict,
            code: Some(reply.code),
            enhanced_code: reply.enhanced_code.clone(),
            reply: reply.text(),
        }
    }

    fn refused(reply: &Reply) -> Self {
        let verdict = match reply.code {
            500.. => Verdict::Permanent,
            _ => Verdict::Transient,
        };
        Self::replied(verdict, reply)
    }

    fn final_answer(reply: &Reply) -> Self {
        let verdict = match reply.code / 100 {
            2 => Verdict::Accepted,
            4 => Verdict::Transient,
            5 => Verdict::Permanent,
            _ => Verdict::Ambiguous,
        };
        Self::replied(verdict, reply)
    }

    pub fn for_recipient(self, address: &str) -> RecipientResult {
        RecipientResult {
            address: address.to_owned(),
            verdict: self.verdict,
            code: self.code,
            enhanced_code: self.enhanced_code,
            reply: self.reply,
        }
    }
}

pub struct Refusal {
    pub outcome: Outcome,
    pub retry_in_plaintext: bool,
}

impl From<Outcome> for Refusal {
    fn from(outcome: Outcome) -> Self {
        Self {
            outcome,
            retry_in_plaintext: false,
        }
    }
}

#[derive(Default)]
struct Capabilities {
    starttls: bool,
    pipelining: bool,
    eight_bit: bool,
    size: bool,
    max_size: usize,
    auth: Vec<String>,
}

impl Capabilities {
    fn read(reply: &Reply) -> Self {
        let mut capabilities = Self::default();
        for line in reply.lines.iter().skip(1) {
            let line = line.to_ascii_uppercase().replacen("AUTH=", "AUTH ", 1);
            let mut words = line.split_whitespace();
            match words.next() {
                Some("STARTTLS") => capabilities.starttls = true,
                Some("PIPELINING") => capabilities.pipelining = true,
                Some("8BITMIME") => capabilities.eight_bit = true,
                Some("SIZE") => {
                    capabilities.size = true;
                    capabilities.max_size = words
                        .next()
                        .and_then(|size| size.parse().ok())
                        .unwrap_or(0);
                }
                Some("AUTH") => capabilities.auth.extend(words.map(ToOwned::to_owned)),
                _ => {}
            }
        }
        capabilities
    }
}

pub struct Envelope<'a> {
    pub from: &'a str,
    pub to: &'a [String],
    pub body: &'a [u8],
}

pub struct Session {
    wire: Wire,
    capabilities: Capabilities,
    limit: Duration,
    usable: bool,
    pub tls: Option<TlsDetails>,
}

async fn dial(ip: IpAddr, port: u16, source: Option<IpAddr>) -> io::Result<TcpStream> {
    let socket = match ip {
        IpAddr::V4(_) => TcpSocket::new_v4()?,
        IpAddr::V6(_) => TcpSocket::new_v6()?,
    };
    if let Some(source) = source {
        socket.bind(SocketAddr::new(source, 0))?;
    }
    let stream = socket.connect(SocketAddr::new(ip, port)).await?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

impl Session {
    pub async fn open(
        target: &Target,
        ip: IpAddr,
        roots: &Arc<RootCertStore>,
        encrypt: bool,
        journal: &mut Journal,
    ) -> Result<Self, Refusal> {
        let address = SocketAddr::new(ip, target.port);
        let stream = within(target.timeout, dial(ip, target.port, target.source_ip))
            .await
            .map_err(|lost| {
                journal.note("connect", None, format!("{address}: {lost}"));
                Outcome::lost(Verdict::Transient, &lost)
            })?;
        journal.note("connect", None, format!("Connected to {address}."));
        let mut session = Self {
            wire: Wire::new(stream),
            capabilities: Capabilities::default(),
            limit: target.timeout,
            usable: true,
            tls: None,
        };
        if target.implicit_tls {
            session = session.secure(target, ip, roots, journal).await?;
        }
        let greeting = session.answer("greeting", journal).await?;
        if !greeting.positive() {
            return Err(Outcome::refused(&greeting).into());
        }
        session.hello(&target.helo, journal).await?;
        if !target.implicit_tls && target.tls != TlsPolicy::Never && encrypt {
            session = session.upgrade(target, ip, roots, journal).await?;
        }
        if let Some((user, password)) = &target.credentials {
            if session.tls.is_none() && !ip.is_loopback() {
                return Err(Outcome::local(
                    Verdict::Transient,
                    Some("4.7.11"),
                    "Credentials are only sent over TLS, and this connection is not encrypted.",
                )
                .into());
            }
            session.authenticate(user, password, journal).await?;
        }
        Ok(session)
    }

    async fn upgrade(
        mut self,
        target: &Target,
        ip: IpAddr,
        roots: &Arc<RootCertStore>,
        journal: &mut Journal,
    ) -> Result<Self, Refusal> {
        let required = target.tls == TlsPolicy::Required;
        if !self.capabilities.starttls {
            return if required {
                Err(Outcome::local(
                    Verdict::Transient,
                    Some("4.7.4"),
                    "TLS is required, but the server does not offer STARTTLS.",
                )
                .into())
            } else {
                Ok(self)
            };
        }
        let reply = self.command("starttls", "STARTTLS", journal).await?;
        if !reply.positive() {
            return if required {
                Err(Outcome::replied(Verdict::Transient, &reply).into())
            } else {
                Ok(self)
            };
        }
        let mut session = self.secure(target, ip, roots, journal).await?;
        session.hello(&target.helo, journal).await?;
        Ok(session)
    }

    async fn secure(
        self,
        target: &Target,
        ip: IpAddr,
        roots: &Arc<RootCertStore>,
        journal: &mut Journal,
    ) -> Result<Self, Refusal> {
        let required = target.tls == TlsPolicy::Required;
        let name = ServerName::try_from(target.host.trim_end_matches('.').to_owned())
            .unwrap_or_else(|_| ServerName::IpAddress(ip.into()));
        let secured = match client_config(required.then(|| roots.clone())) {
            Ok(config) => self.wire.secure(config, name, self.limit).await,
            Err(error) => Err(Lost::Broken(io::Error::other(error))),
        };
        match secured {
            Ok((wire, details)) => {
                let label = [details.version.as_deref(), details.cipher.as_deref()]
                    .into_iter()
                    .flatten()
                    .collect::<Vec<_>>()
                    .join(" ");
                journal.note("tls", None, label);
                Ok(Self {
                    wire,
                    tls: Some(details),
                    ..self
                })
            }
            Err(lost) => {
                let text = format!("The TLS handshake failed. {lost}");
                journal.note("tls", None, text.as_str());
                Err(Refusal {
                    outcome: Outcome::local(Verdict::Transient, Some("4.7.5"), text),
                    retry_in_plaintext: !required && !target.implicit_tls,
                })
            }
        }
    }

    async fn hello(&mut self, name: &str, journal: &mut Journal) -> Result<(), Outcome> {
        self.send(&format!("EHLO {name}\r\n"), "ehlo", journal)
            .await?;
        let reply = self.receive("ehlo", self.limit, journal).await?;
        journal.note("ehlo", Some(reply.code), reply.lines.join(", "));
        if reply.positive() {
            self.capabilities = Capabilities::read(&reply);
            return Ok(());
        }
        if reply.code < 500 {
            return Err(Outcome::refused(&reply));
        }
        self.capabilities = Capabilities::default();
        let reply = self.command("helo", &format!("HELO {name}"), journal).await?;
        if reply.positive() {
            Ok(())
        } else {
            Err(Outcome::refused(&reply))
        }
    }

    async fn authenticate(
        &mut self,
        user: &str,
        password: &str,
        journal: &mut Journal,
    ) -> Result<(), Outcome> {
        let offered = |name: &str| self.capabilities.auth.iter().any(|offer| offer == name);
        let token = STANDARD.encode(format!("\0{user}\0{password}"));
        let (user, secret) = (STANDARD.encode(user), STANDARD.encode(password));
        let script: Vec<String> = if offered("PLAIN") {
            vec![format!("AUTH PLAIN {token}")]
        } else if offered("LOGIN") {
            vec!["AUTH LOGIN".into(), user, secret.clone()]
        } else {
            let text = "The server offers neither AUTH PLAIN nor AUTH LOGIN.";
            journal.note("auth", None, text);
            return Err(Outcome::local(Verdict::Transient, Some("4.7.4"), text));
        };
        let last = script.len() - 1;
        for (index, line) in script.iter().enumerate() {
            self.send(&format!("{line}\r\n"), "auth", journal).await?;
            let mut reply = self.receive("auth", self.limit, journal).await?;
            if index < last && reply.code == 334 {
                continue;
            }
            reply.redact(&[password, &token, &secret]);
            journal.note("auth", Some(reply.code), reply.text());
            return if reply.positive() {
                Ok(())
            } else {
                Err(Outcome::refused(&reply))
            };
        }
        Ok(())
    }

    pub async fn transact(
        &mut self,
        envelope: &Envelope<'_>,
        decided: &mut [Option<Outcome>],
        journal: &mut Journal,
    ) -> Outcome {
        match self.converse(envelope, decided, journal).await {
            Ok(outcome) | Err(outcome) => outcome,
        }
    }

    async fn converse(
        &mut self,
        envelope: &Envelope<'_>,
        decided: &mut [Option<Outcome>],
        journal: &mut Journal,
    ) -> Result<Outcome, Outcome> {
        let size = envelope.body.len();
        let max_size = self.capabilities.max_size;
        if max_size > 0 && size > max_size {
            let text = format!(
                "The message is {size} bytes and the server accepts at most {max_size} bytes."
            );
            journal.note(ENVELOPE_STEP, None, text.as_str());
            return Err(Outcome::local(Verdict::Permanent, Some("5.3.4"), text));
        }
        self.address(envelope, decided, journal).await?;
        if decided.iter().all(Option::is_some) {
            return Err(Outcome::local(
                Verdict::Transient,
                None,
                "No recipient was accepted.",
            ));
        }
        let reply = self.command("data", "DATA", journal).await?;
        if reply.code / 100 != 3 {
            return Err(Outcome::refused(&reply));
        }
        self.submit(envelope.body, journal).await
    }

    async fn address(
        &mut self,
        envelope: &Envelope<'_>,
        decided: &mut [Option<Outcome>],
        journal: &mut Journal,
    ) -> Result<(), Outcome> {
        let mut commands = vec![(None, self.mail_command(envelope))];
        for (index, address) in envelope.to.iter().enumerate() {
            if decided[index].is_none() {
                commands.push((Some(index), format!("RCPT TO:<{address}>\r\n")));
            }
        }
        let window = if self.capabilities.pipelining {
            PIPELINE_WINDOW
        } else {
            1
        };
        for batch in commands.chunks(window) {
            let text: String = batch.iter().map(|(_, line)| line.as_str()).collect();
            let first = if batch[0].0.is_none() {
                ENVELOPE_STEP
            } else {
                "rcpt_to"
            };
            self.send(&text, first, journal).await?;
            let mut sender_refused = None;
            for (recipient, _) in batch {
                let step = recipient.map_or(ENVELOPE_STEP, |_| "rcpt_to");
                let reply = self.receive(step, self.limit, journal).await?;
                if sender_refused.is_some() {
                    continue;
                }
                journal.note(step, Some(reply.code), reply.text());
                if reply.positive() {
                    continue;
                }
                match recipient {
                    Some(index) => decided[*index] = Some(Outcome::refused(&reply)),
                    None => sender_refused = Some(Outcome::refused(&reply)),
                }
            }
            if let Some(outcome) = sender_refused {
                return Err(outcome);
            }
        }
        Ok(())
    }

    fn mail_command(&self, envelope: &Envelope<'_>) -> String {
        let mut command = format!("MAIL FROM:<{}>", envelope.from);
        if self.capabilities.size {
            command.push_str(&format!(" SIZE={}", envelope.body.len()));
        }
        if self.capabilities.eight_bit && !envelope.body.is_ascii() {
            command.push_str(" BODY=8BITMIME");
        }
        command.push_str("\r\n");
        command
    }

    async fn submit(&mut self, body: &[u8], journal: &mut Journal) -> Result<Outcome, Outcome> {
        for chunk in body.chunks(UPLOAD_CHUNK) {
            let uploaded = self.wire.write(chunk, self.limit).await;
            if uploaded.is_err() || self.wire.has_input().await {
                return Err(self.interrupted(uploaded, journal).await);
            }
        }
        let patience = match self.wire.write(b".\r\n", self.limit).await {
            Ok(()) => self.limit * ACCEPTANCE_PATIENCE,
            Err(_) => FAREWELL,
        };
        match self.wire.reply(patience).await {
            Ok(reply) => {
                journal.note("message", Some(reply.code), reply.text());
                Ok(Outcome::final_answer(&reply))
            }
            Err(lost) => {
                self.usable = false;
                let text = format!(
                    "The whole message was sent, but the server never confirmed it. {lost}"
                );
                journal.note("message", None, text.as_str());
                Err(Outcome::local(Verdict::Ambiguous, None, text))
            }
        }
    }

    async fn interrupted(
        &mut self,
        uploaded: Result<(), Lost>,
        journal: &mut Journal,
    ) -> Outcome {
        self.usable = false;
        match (self.wire.reply(FAREWELL).await, uploaded) {
            (Ok(reply), _) => {
                journal.note("message", Some(reply.code), reply.text());
                Outcome::refused(&reply)
            }
            (Err(lost), Ok(())) | (Err(_), Err(lost)) => {
                journal.note("message", None, lost.to_string());
                Outcome::lost(Verdict::Transient, &lost)
            }
        }
    }

    pub async fn quit(&mut self, journal: &mut Journal) {
        if !self.usable || self.wire.write(b"QUIT\r\n", FAREWELL).await.is_err() {
            return;
        }
        if let Ok(reply) = self.wire.reply(self.limit.min(FAREWELL)).await {
            journal.note("quit", Some(reply.code), reply.text());
        }
    }

    async fn command(
        &mut self,
        step: &str,
        line: &str,
        journal: &mut Journal,
    ) -> Result<Reply, Outcome> {
        self.send(&format!("{line}\r\n"), step, journal).await?;
        self.answer(step, journal).await
    }

    async fn answer(&mut self, step: &str, journal: &mut Journal) -> Result<Reply, Outcome> {
        let reply = self.receive(step, self.limit, journal).await?;
        journal.note(step, Some(reply.code), reply.text());
        Ok(reply)
    }

    async fn send(
        &mut self,
        text: &str,
        step: &str,
        journal: &mut Journal,
    ) -> Result<(), Outcome> {
        let sent = self.wire.write(text.as_bytes(), self.limit).await;
        sent.map_err(|lost| self.abandon(&lost, step, journal))
    }

    async fn receive(
        &mut self,
        step: &str,
        limit: Duration,
        journal: &mut Journal,
    ) -> Result<Reply, Outcome> {
        let received = self.wire.reply(limit).await;
        received.map_err(|lost| self.abandon(&lost, step, journal))
    }

    fn abandon(&mut self, lost: &Lost, step: &str, journal: &mut Journal) -> Outcome {
        self.usable = false;
        journal.note(step, None, lost.to_string());
        Outcome::lost(Verdict::Transient, lost)
    }
}

use async_trait::async_trait;
use bytes::Bytes;
use flare_mail::{
    smtp::{Exchange, Step, Target, TlsPolicy, Verdict},
    smtp_server::{Handler, Reply, ServerOptions, Session, serve},
    tls::server_config,
};
use rcgen::{BasicConstraints, CertificateParams, IsCa, Issuer, KeyPair};
use rustls::{RootCertStore, ServerConfig};
use std::{
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

pub const LOCAL: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);
pub const HOST: &str = "mx.example.test";

pub struct Certificate {
    pub config: Arc<ServerConfig>,
    pub roots: Arc<RootCertStore>,
}

pub fn certificate(host: &str) -> Certificate {
    let authority_key = KeyPair::generate().unwrap();
    let mut authority = CertificateParams::new(Vec::new()).unwrap();
    authority.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    let authority_certificate = authority.self_signed(&authority_key).unwrap();
    let key = KeyPair::generate().unwrap();
    let leaf = CertificateParams::new(vec![host.to_owned()])
        .unwrap()
        .signed_by(&key, &Issuer::from_params(&authority, &authority_key))
        .unwrap();
    let mut roots = RootCertStore::empty();
    roots.add(authority_certificate.der().clone()).unwrap();
    Certificate {
        config: server_config(&leaf.pem(), &key.serialize_pem()).unwrap(),
        roots: Arc::new(roots),
    }
}

#[derive(Clone, Debug)]
pub struct Received {
    pub account: Option<String>,
    pub tls: bool,
    pub helo: String,
    pub from: String,
    pub to: Vec<String>,
    pub raw: Bytes,
}

#[derive(Default)]
pub struct Inbox {
    pub messages: Mutex<Vec<Received>>,
}

#[async_trait]
impl Handler for Inbox {
    type Account = String;

    async fn sign_in(
        &self,
        user: &str,
        password: &str,
        _: IpAddr,
    ) -> Result<Option<String>, Reply> {
        if password == "away" {
            return Err(Reply {
                code: 454,
                enhanced_code: "4.7.0",
                text: "Try again later.".into(),
            });
        }
        Ok((password == "s3cret").then(|| user.to_owned()))
    }

    async fn recipient(
        &self,
        _session: &Session<String>,
        _from: &str,
        to: &str,
    ) -> Result<(), Reply> {
        if to.starts_with("unknown@") {
            return Err(Reply {
                code: 550,
                enhanced_code: "5.1.1",
                text: "No such user\r\n250 injected".into(),
            });
        }
        Ok(())
    }

    async fn message(
        &self,
        session: &Session<String>,
        from: &str,
        to: &[String],
        raw: Bytes,
    ) -> Result<String, Reply> {
        if raw.starts_with(b"Subject: slow") {
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let mut messages = self.messages.lock().unwrap();
        messages.push(Received {
            account: session.account.clone(),
            tls: session.tls,
            helo: session.helo.clone(),
            from: from.to_owned(),
            to: to.to_vec(),
            raw,
        });
        Ok(format!("m{}", messages.len()))
    }
}

pub struct Running {
    pub address: SocketAddr,
    pub inbox: Arc<Inbox>,
    pub stop: CancellationToken,
    pub task: JoinHandle<anyhow::Result<()>>,
}

impl Running {
    pub fn messages(&self) -> Vec<Received> {
        self.inbox.messages.lock().unwrap().clone()
    }
}

pub fn options() -> ServerOptions {
    ServerOptions {
        hostname: HOST.into(),
        tls: None,
        require_auth: false,
        require_tls_for_auth: true,
        max_message_bytes: 1024 * 1024,
        max_recipients: 5,
        max_connections: 20,
        max_connections_per_ip: 20,
    }
}

pub async fn start(options: ServerOptions) -> Running {
    let listener = TcpListener::bind((LOCAL, 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let inbox = Arc::new(Inbox::default());
    let stop = CancellationToken::new();
    let task = tokio::spawn(serve(listener, options, inbox.clone(), stop.clone()));
    Running {
        address,
        inbox,
        stop,
        task,
    }
}

pub fn target(port: u16) -> Target {
    Target {
        host: HOST.into(),
        ips: vec![LOCAL],
        port,
        implicit_tls: false,
        tls: TlsPolicy::Opportunistic,
        credentials: None,
        helo: "sender.example.test".into(),
        source_ip: None,
        timeout: Duration::from_secs(5),
    }
}

pub fn people(names: &[&str]) -> Vec<String> {
    names
        .iter()
        .map(|name| format!("{name}@example.test"))
        .collect()
}

pub fn verdicts(exchange: &Exchange) -> Vec<Verdict> {
    exchange
        .recipients
        .iter()
        .map(|recipient| recipient.verdict)
        .collect()
}

pub fn step_names(exchange: &Exchange) -> Vec<&str> {
    exchange
        .steps
        .iter()
        .map(|step| step.name.as_str())
        .collect()
}

pub fn step<'a>(exchange: &'a Exchange, name: &str) -> &'a Step {
    exchange
        .steps
        .iter()
        .rfind(|step| step.name == name)
        .unwrap_or_else(|| panic!("no {name} in {:?}", exchange.steps))
}

pub struct Peer {
    stream: BufReader<TcpStream>,
    pub heard: Vec<String>,
}

impl Peer {
    pub fn new(stream: TcpStream) -> Self {
        Self {
            stream: BufReader::new(stream),
            heard: Vec::new(),
        }
    }

    pub async fn connect(address: SocketAddr) -> Self {
        Self::new(TcpStream::connect(address).await.unwrap())
    }

    pub async fn say(&mut self, text: &str) {
        let _ = self.stream.write_all(text.as_bytes()).await;
        let _ = self.stream.flush().await;
    }

    pub async fn hear(&mut self) -> String {
        let mut line = Vec::new();
        let _ = self.stream.read_until(b'\n', &mut line).await;
        let line = String::from_utf8_lossy(&line).trim_end().to_owned();
        self.heard.push(line.clone());
        line
    }

    pub async fn hear_reply(&mut self) -> String {
        loop {
            let line = self.hear().await;
            if line.as_bytes().get(3) != Some(&b'-') {
                return line;
            }
        }
    }

    pub async fn ask(&mut self, line: &str) -> String {
        self.say(&format!("{line}\r\n")).await;
        self.hear_reply().await
    }

    pub async fn answer(&mut self, script: &[(&str, &str)]) {
        for (command, reply) in script {
            let heard = self.hear().await;
            assert!(heard.starts_with(command), "wanted {command}, got {heard}");
            self.say(reply).await;
        }
    }

    pub async fn hear_message(&mut self) -> Vec<String> {
        let mut lines = Vec::new();
        loop {
            let line = self.hear().await;
            if line == "." {
                return lines;
            }
            lines.push(line);
        }
    }

    pub fn into_stream(self) -> TcpStream {
        self.stream.into_inner()
    }
}

pub async fn fake<F, W>(script: F) -> u16
where
    F: Fn(usize, Peer) -> W + Send + 'static,
    W: Future<Output = ()> + Send + 'static,
{
    let listener = TcpListener::bind((LOCAL, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut count = 0;
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(script(count, Peer::new(stream)));
            count += 1;
        }
    });
    port
}

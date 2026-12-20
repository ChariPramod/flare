use async_trait::async_trait;
use bytes::Bytes;
use flare_mail::smtp_server::{Handler, Reply, ServerOptions, Session, serve};
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio_util::sync::{CancellationToken, DropGuard};

#[derive(Clone, Debug)]
pub struct Received {
    pub from: String,
    pub to: Vec<String>,
    pub raw: Bytes,
}

#[derive(Default)]
struct Mailbox {
    received: Mutex<Vec<Received>>,
    asked: Mutex<Vec<String>>,
}

pub struct MailServer {
    pub port: u16,
    mailbox: Arc<Mailbox>,
    _stop: DropGuard,
}

fn refuse(code: u16, enhanced_code: &'static str, text: &str) -> Result<(), Reply> {
    Err(Reply {
        code,
        enhanced_code,
        text: text.into(),
    })
}

#[async_trait]
impl Handler for Mailbox {
    type Account = ();

    async fn authenticate(&self, _user: &str, _password: &str) -> Option<()> {
        None
    }

    async fn recipient(&self, _: &Session<()>, _from: &str, to: &str) -> Result<(), Reply> {
        self.asked.lock().unwrap().push(to.to_owned());
        match to.split(['@', '+']).next().unwrap_or_default() {
            "unknown" => refuse(550, "5.1.1", "User unknown"),
            "later" => refuse(451, "4.3.0", "Try again later"),
            "throttle" => refuse(421, "4.7.0", "Too many messages"),
            "blocked" => refuse(554, "5.7.1", "Client host blocked using zen.spamhaus.org"),
            _ => Ok(()),
        }
    }

    async fn message(
        &self,
        _: &Session<()>,
        from: &str,
        to: &[String],
        raw: Bytes,
    ) -> Result<String, Reply> {
        self.received.lock().unwrap().push(Received {
            from: from.to_owned(),
            to: to.to_vec(),
            raw,
        });
        Ok("queued".into())
    }
}

impl MailServer {
    pub async fn start() -> Self {
        Self::on(TcpListener::bind("127.0.0.1:0").await.unwrap())
    }

    pub fn on(listener: TcpListener) -> Self {
        let port = listener.local_addr().unwrap().port();
        let mailbox = Arc::new(Mailbox::default());
        let stop = CancellationToken::new();
        let options = ServerOptions {
            hostname: "mx.example.org".into(),
            tls: None,
            require_auth: false,
            require_tls_for_auth: false,
            max_message_bytes: 1_000_000,
            max_recipients: 100,
            max_connections: 200,
            max_connections_per_ip: 200,
        };
        tokio::spawn(serve(listener, options, mailbox.clone(), stop.clone()));
        Self {
            port,
            mailbox,
            _stop: stop.drop_guard(),
        }
    }

    pub fn received(&self) -> Vec<Received> {
        self.mailbox.received.lock().unwrap().clone()
    }

    pub fn times_asked(&self, address: &str) -> usize {
        let asked = self.mailbox.asked.lock().unwrap();
        asked.iter().filter(|known| *known == address).count()
    }
}

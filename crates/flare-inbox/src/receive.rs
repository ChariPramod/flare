use crate::{
    accept::{self, Arrival, Place, places},
    limits::Limits,
    message::header_size,
};
use async_trait::async_trait;
use bytes::Bytes;
use flare_core::{App, config::Config};
use flare_delivery::feedback;
use flare_mail::{
    address::Mailbox,
    smtp_server::{Handler, Reply, Session},
};
use std::convert::Infallible;
use uuid::Uuid;

struct Receiver(App);

pub fn handler(app: App) -> impl Handler {
    Receiver(app)
}

pub fn max_message_bytes(config: &Config) -> usize {
    Limits::load(config).message_bytes
}

fn reply(code: u16, enhanced_code: &'static str, text: &str) -> Reply {
    Reply {
        code,
        enhanced_code,
        text: text.to_owned(),
    }
}

fn unknown_address() -> Reply {
    reply(550, "5.1.1", "No such address")
}

fn relaying_denied() -> Reply {
    reply(
        550,
        "5.7.1",
        "This server does not accept mail for that domain",
    )
}

fn try_again(error: &anyhow::Error) -> Reply {
    tracing::error!(error = %format!("{error:#}"), "inbound mail could not be accepted");
    reply(451, "4.3.0", "Temporary failure, try again later")
}

impl Receiver {
    async fn destinations(&self, address: &str) -> Result<Vec<Place>, Reply> {
        let places = places(&self.0, address)
            .await
            .map_err(|error| try_again(&error.into()))?;
        if places.is_empty() {
            return Err(relaying_denied());
        }
        Ok(places)
    }

    async fn is_absorbed_report(&self, from: &str, raw: &Bytes) -> Result<bool, Reply> {
        let headers = String::from_utf8_lossy(&raw[..header_size(raw)]).to_ascii_lowercase();
        let absorbed = if headers.contains("feedback-report") {
            feedback::from_complaint(&self.0, raw).await
        } else if from.is_empty() && headers.contains("delivery-status") {
            feedback::from_dsn(&self.0, raw).await
        } else {
            Ok(0)
        };
        absorbed
            .map(|absorbed| absorbed > 0)
            .map_err(|error| try_again(&error.into()))
    }
}

fn recipient_address(to: &str) -> Result<String, Reply> {
    Mailbox::parse(to)
        .map(|mailbox| mailbox.address)
        .map_err(|_| unknown_address())
}

#[async_trait]
impl Handler for Receiver {
    type Account = Infallible;

    async fn authenticate(&self, _user: &str, _password: &str) -> Option<Self::Account> {
        None
    }

    async fn recipient(
        &self,
        _session: &Session<Self::Account>,
        _from: &str,
        to: &str,
    ) -> Result<(), Reply> {
        let address = recipient_address(to)?;
        if feedback::parse_return_path(&self.0, &address).is_some() {
            return Ok(());
        }
        self.destinations(&address).await.map(|_| ())
    }

    async fn message(
        &self,
        session: &Session<Self::Account>,
        from: &str,
        to: &[String],
        raw: Bytes,
    ) -> Result<String, Reply> {
        if accept::oversized(&self.0, &raw) {
            return Err(reply(552, "5.3.4", "The message is too large"));
        }
        let mut deliveries = Vec::new();
        let mut bounces = Vec::new();
        for recipient in to {
            let address = recipient_address(recipient)?;
            if feedback::parse_return_path(&self.0, &address).is_some() {
                bounces.push(address);
            } else {
                let places = self.destinations(&address).await?;
                deliveries.push((address, places));
            }
        }
        for address in &bounces {
            feedback::from_return_path(&self.0, address, &raw)
                .await
                .map_err(|error| try_again(&error.into()))?;
        }
        if deliveries.is_empty() || self.is_absorbed_report(from, &raw).await? {
            return Ok(Uuid::new_v4().to_string());
        }
        let remote_ip = session.peer.ip().to_canonical().to_string();
        let mut stored = None;
        for (recipient, places) in &deliveries {
            for place in places {
                let arrival = Arrival {
                    mail_from: from,
                    recipient,
                    raw: &raw,
                    remote_ip: Some(&remote_ip),
                    helo: Some(&session.helo),
                    simulated: false,
                };
                let id = accept::store(&self.0, *place, arrival)
                    .await
                    .map_err(|error| try_again(&error))?;
                stored.get_or_insert(id);
            }
        }
        match stored {
            Some(id) => Ok(id.to_string()),
            None => Err(unknown_address()),
        }
    }
}

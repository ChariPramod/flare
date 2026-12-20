use crate::{
    accept::{self, Arrival, Place, Target, is_known, places},
    limits::Limits,
    message::header_size,
};
use async_trait::async_trait;
use bytes::Bytes;
use flare_core::{App, Tenant, config::Config};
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

fn not_verified() -> Reply {
    reply(
        451,
        "4.3.0",
        "That domain is not verified at the moment, try again later",
    )
}

fn limit_reached() -> Reply {
    reply(
        452,
        "4.2.2",
        "This recipient has received too many messages today, try again later",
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
        if !places.is_empty() {
            return Ok(places);
        }
        let known = is_known(&self.0, address)
            .await
            .map_err(|error| try_again(&error.into()))?;
        Err(if known {
            not_verified()
        } else {
            relaying_denied()
        })
    }

    async fn is_absorbed_complaint(&self, raw: &Bytes) -> Result<bool, Reply> {
        let headers = String::from_utf8_lossy(&raw[..header_size(raw)]).to_ascii_lowercase();
        if !headers.contains("feedback-report") {
            return Ok(false);
        }
        feedback::from_complaint(&self.0, raw)
            .await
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
        let places = self.destinations(&address).await?;
        if places.iter().all(|place| place.full) {
            return Err(limit_reached());
        }
        Ok(())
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
        let mut deliveries: Vec<(Tenant, Vec<Target>)> = Vec::new();
        let mut bounces = Vec::new();
        for recipient in to {
            let address = recipient_address(recipient)?;
            if feedback::parse_return_path(&self.0, &address).is_some() {
                bounces.push(address);
                continue;
            }
            for place in self.destinations(&address).await? {
                let target = Target {
                    domain_id: place.domain_id,
                    recipient: address.clone(),
                };
                match deliveries
                    .iter_mut()
                    .find(|(tenant, _)| *tenant == place.tenant)
                {
                    Some((_, targets)) => targets.push(target),
                    None => deliveries.push((place.tenant, vec![target])),
                }
            }
        }
        for address in &bounces {
            feedback::from_return_path(&self.0, address, &raw)
                .await
                .map_err(|error| try_again(&error.into()))?;
        }
        if deliveries.is_empty() || self.is_absorbed_complaint(&raw).await? {
            return Ok(Uuid::new_v4().to_string());
        }
        let remote_ip = session.peer.ip().to_canonical().to_string();
        let arrival = Arrival {
            mail_from: from,
            raw: &raw,
            remote_ip: Some(&remote_ip),
            helo: Some(&session.helo),
            simulated: false,
        };
        let mut accepted = None;
        let mut refused = false;
        for (tenant, targets) in &deliveries {
            match accept::store(&self.0, *tenant, arrival, targets).await {
                Ok(Some(id)) => {
                    accepted.get_or_insert(id);
                }
                Ok(None) => refused = true,
                Err(error) => return Err(try_again(&error)),
            }
        }
        match accepted {
            Some(id) if !refused => Ok(id.to_string()),
            _ => Err(limit_reached()),
        }
    }
}

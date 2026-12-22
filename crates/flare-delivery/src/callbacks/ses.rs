use super::{
    evidence::{BounceClass, Evidence, bounce},
    recipient_address,
};
use crate::events::EventKind;
use chrono::{DateTime, Utc};
use flare_core::{ApiError, Result};
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_RECIPIENTS: usize = 50;
const MAX_PROVIDER_ID: usize = 256;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Notification {
    notification_type: Option<String>,
    event_type: Option<String>,
    mail: Mail,
    bounce: Option<Bounce>,
    complaint: Option<Complaint>,
    delivery: Option<Delivery>,
    delivery_delay: Option<Delay>,
    reject: Option<Reject>,
    failure: Option<Failure>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Mail {
    message_id: String,
    destination: Vec<String>,
    #[serde(default)]
    tags: HashMap<String, Vec<String>>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Affected {
    email_address: String,
    status: Option<String>,
    diagnostic_code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bounce {
    bounce_type: String,
    bounce_sub_type: Option<String>,
    timestamp: Option<String>,
    bounced_recipients: Vec<Affected>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Complaint {
    complaint_feedback_type: Option<String>,
    timestamp: Option<String>,
    complained_recipients: Vec<Affected>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delivery {
    recipients: Vec<String>,
    smtp_response: Option<String>,
    remote_mta_ip: Option<String>,
    timestamp: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Delay {
    delay_type: Option<String>,
    timestamp: Option<String>,
    delayed_recipients: Vec<Affected>,
}

#[derive(Debug, Deserialize)]
struct Reject {
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Failure {
    error_message: Option<String>,
}

#[derive(Debug)]
pub struct Feedback {
    pub provider_id: String,
    pub recipient: String,
    pub kind: EventKind,
    pub reported_at: Option<DateTime<Utc>>,
    pub data: Value,
}

struct Report {
    kind: EventKind,
    classification: &'static str,
    bounce: Option<BounceClass>,
    affected: Vec<Affected>,
    diagnostic: Option<String>,
    reason: Option<String>,
    timestamp: Option<String>,
    remote_ip: Option<String>,
}

fn invalid() -> ApiError {
    ApiError::validation("Invalid SES notification")
}

fn named(addresses: &[String]) -> Vec<Affected> {
    addresses
        .iter()
        .map(|address| Affected {
            email_address: address.clone(),
            status: None,
            diagnostic_code: None,
        })
        .collect()
}

impl Notification {
    fn report(self) -> Option<Report> {
        let name = self.event_type.or(self.notification_type)?;
        let empty = |kind, classification| Report {
            kind,
            classification,
            bounce: None,
            affected: Vec::new(),
            diagnostic: None,
            reason: None,
            timestamp: None,
            remote_ip: None,
        };
        Some(match name.as_str() {
            "Delivery" => {
                let report = empty(EventKind::Delivered, "delivered");
                match self.delivery {
                    Some(delivery) => Report {
                        affected: named(&delivery.recipients),
                        diagnostic: delivery.smtp_response,
                        timestamp: delivery.timestamp,
                        remote_ip: delivery.remote_mta_ip,
                        ..report
                    },
                    None => report,
                }
            }
            "Bounce" => match self.bounce {
                Some(bounce) => {
                    let class = match bounce.bounce_type.as_str() {
                        "Permanent" => BounceClass::Hard,
                        "Transient" => BounceClass::Soft,
                        _ => BounceClass::Unknown,
                    };
                    Report {
                        bounce: Some(class),
                        affected: bounce.bounced_recipients,
                        reason: bounce.bounce_sub_type,
                        timestamp: bounce.timestamp,
                        ..empty(EventKind::Bounced, class.classification())
                    }
                }
                None => empty(EventKind::Bounced, "unknown"),
            },
            "Complaint" => {
                let report = empty(EventKind::Complained, "complaint");
                match self.complaint {
                    Some(complaint) => Report {
                        affected: complaint.complained_recipients,
                        reason: complaint.complaint_feedback_type,
                        timestamp: complaint.timestamp,
                        ..report
                    },
                    None => report,
                }
            }
            "DeliveryDelay" => {
                let report = empty(EventKind::DeliveryDelayed, "transient");
                match self.delivery_delay {
                    Some(delay) => Report {
                        affected: delay.delayed_recipients,
                        reason: delay.delay_type,
                        timestamp: delay.timestamp,
                        ..report
                    },
                    None => report,
                }
            }
            "Reject" => Report {
                affected: named(&self.mail.destination),
                reason: self.reject.and_then(|reject| reject.reason),
                ..empty(EventKind::Failed, "policy")
            },
            "RenderingFailure" => Report {
                affected: named(&self.mail.destination),
                diagnostic: self.failure.and_then(|failure| failure.error_message),
                ..empty(EventKind::Failed, "failed")
            },
            _ => return None,
        })
    }
}

pub fn read(message: Value) -> Result<Vec<Feedback>> {
    let notification: Notification = serde_json::from_value(message).map_err(|_| invalid())?;
    let mail = &notification.mail;
    let provider_id = mail.message_id.clone();
    let known: Option<HashSet<String>> = mail
        .destination
        .iter()
        .map(|address| recipient_address(address))
        .collect();
    let known = known.ok_or_else(invalid)?;
    if provider_id.is_empty()
        || provider_id.len() > MAX_PROVIDER_ID
        || mail.destination.len() > MAX_RECIPIENTS
    {
        return Err(invalid());
    }
    let sending_ip = mail
        .tags
        .get("ses:outgoing-ip")
        .and_then(|ips| ips.first().cloned());
    let Some(report) = notification.report() else {
        return Ok(Vec::new());
    };
    if report.affected.is_empty() {
        return Err(ApiError::validation(
            "SES feedback is missing affected recipients",
        ));
    }
    if report.affected.len() > MAX_RECIPIENTS {
        return Err(invalid());
    }
    let reported_at = report
        .timestamp
        .as_deref()
        .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
        .map(|at| at.to_utc());
    let mut seen = HashSet::new();
    let mut feedback = Vec::new();
    for affected in &report.affected {
        let recipient = recipient_address(&affected.email_address).ok_or_else(invalid)?;
        if !known.contains(&recipient) {
            return Err(ApiError::validation(
                "SES feedback recipient is not a destination",
            ));
        }
        if !seen.insert(recipient.clone()) {
            continue;
        }
        let mut data = Evidence {
            classification: report.classification,
            diagnostic: affected
                .diagnostic_code
                .as_deref()
                .or(report.diagnostic.as_deref()),
            status: affected.status.as_deref(),
            reason: report.reason.as_deref(),
            reported_at,
            sending_ip: sending_ip.as_deref(),
            remote_ip: report.remote_ip.as_deref(),
            tls: None,
        }
        .data();
        if let Some(class) = report.bounce {
            bounce(&mut data, class);
        }
        feedback.push(Feedback {
            provider_id: provider_id.clone(),
            recipient,
            kind: report.kind,
            reported_at,
            data,
        });
    }
    Ok(feedback)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const FIRST: &str = "first@example.net";

    fn mail() -> Value {
        json!({"messageId": "native-id", "destination": [FIRST, "second@example.net"]})
    }

    #[test]
    fn only_the_delayed_recipient_is_reported() {
        let delayed = read(json!({
            "eventType": "DeliveryDelay",
            "mail": mail(),
            "deliveryDelay": {
                "delayType": "IPFailure",
                "timestamp": "2026-10-15T12:00:00Z",
                "delayedRecipients": [{
                    "emailAddress": "SECOND@example.net",
                    "status": "4.7.1",
                    "diagnosticCode": "421 4.7.1 deferred second@example.net",
                }],
            },
        }))
        .unwrap();
        assert_eq!(delayed.len(), 1);
        assert_eq!(delayed[0].recipient, "second@example.net");
        assert_eq!(delayed[0].kind, EventKind::DeliveryDelayed);
        assert_eq!(delayed[0].data["classification"], "transient");
        assert_eq!(delayed[0].data["smtp_status"], 421);
        assert!(read(json!({"eventType": "DeliveryDelay", "mail": mail()})).is_err());
    }

    #[test]
    fn unknown_bounces_stay_apart_from_soft_and_hard_ones() {
        for (kind, classification) in [
            ("Permanent", "hard_bounce"),
            ("Transient", "soft_bounce"),
            ("Undetermined", "unknown"),
        ] {
            let bounce =
                json!({"bounceType": kind, "bouncedRecipients": [{"emailAddress": FIRST}]});
            let feedback =
                read(json!({"eventType": "Bounce", "mail": mail(), "bounce": bounce})).unwrap();
            assert_eq!(feedback[0].data["classification"], classification);
            assert_eq!(feedback[0].data["bounce"]["type"], kind);
        }
    }

    #[test]
    fn the_sending_address_is_not_taken_from_the_caller() {
        let mut mail = mail();
        mail["tags"] = json!({"ses:outgoing-ip": ["192.0.2.4"], "ses:source-ip": ["192.0.2.8"]});
        let feedback = read(json!({
            "eventType": "Delivery",
            "mail": mail,
            "delivery": {"recipients": [FIRST], "smtpResponse": "250 accepted", "remoteMtaIp": "2001:db8::1"},
        }))
        .unwrap();
        assert_eq!(feedback[0].data["sending_ip"], "192.0.2.4");
        assert_eq!(feedback[0].data["remote_mta_ip"], "2001:db8::1");
        assert!(!feedback[0].data.to_string().contains("192.0.2.8"));
    }

    #[test]
    fn recipients_outside_the_envelope_are_refused_and_repeats_count_once() {
        let delivery = |recipients: Value| {
            read(
                json!({"eventType": "Delivery", "mail": mail(), "delivery": {"recipients": recipients}}),
            )
        };
        assert!(delivery(json!(["foreign@example.net"])).is_err());
        assert_eq!(
            delivery(json!(["FIRST@example.net", FIRST])).unwrap().len(),
            1
        );
        let ignored = read(json!({"eventType": "Open", "mail": mail()})).unwrap();
        assert!(ignored.is_empty());
    }
}

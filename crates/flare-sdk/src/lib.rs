mod api_keys;
mod client;
mod contacts;
mod domains;
mod emails;
mod error;
mod events;
mod page;
mod test_inbox;
mod webhooks;

pub use api_keys::{ApiKey, ApiKeys, NewApiKey, NewApiKeyToken};
pub use client::{Builder, Flare, Request};
pub use contacts::{Contact, ContactUpdate, Contacts, NewContact};
pub use domains::{DnsRecord, Domain, DomainUpdate, Domains, NewDomain};
pub use emails::{
    Attachment, Batch, BatchError, BatchResult, Email, EmailDetails, Emails, ScheduledEmail,
    SentEmail, Tag,
};
pub use error::{Error, ErrorResponse, Result};
pub use events::{AcceptedEvent, Event, Events};
pub use page::{Created, Deleted, List, Page};
pub use reqwest::{Method, header};
pub use test_inbox::{Link, TestEmail, TestInbox, WaitFor};
pub use webhooks::{
    NewWebhook, Webhook, WebhookEvent, WebhookUpdate, Webhooks, verifier::Verifier,
};

mod api_keys;
mod broadcasts;
mod client;
mod contacts;
mod domains;
mod emails;
mod error;
mod events;
mod metrics;
mod page;
mod path;
mod segments;
mod templates;
mod test_inbox;
mod webhooks;

pub use api_keys::{ApiKey, ApiKeys, NewApiKey, NewApiKeyToken};
pub use broadcasts::{Broadcast, BroadcastDraft, BroadcastStatistics, Broadcasts};
pub use client::{Builder, Flare, Request};
pub use contacts::{Contact, ContactUpdate, Contacts, NewContact};
pub use domains::{DnsRecord, Domain, DomainUpdate, Domains, NewDomain};
pub use emails::{
    Attachment, Batch, BatchError, BatchResult, Email, EmailDetails, Emails, SentEmail,
    StoredAttachment, Tag, TimelineEntry,
};
pub use error::{Error, ErrorResponse, Result};
pub use events::{AcceptedEvent, Event, Events};
pub use metrics::{Metrics, MetricsQuery, MetricsRow, Numbers, Report};
pub use page::{Created, Deleted, List, Page};
pub use reqwest::{Method, header};
pub use segments::{Filter, Operator, Segment, SegmentDraft, Segments};
pub use templates::{Template, TemplateDraft, TemplatePreview, Templates, Variable, VariableKind};
pub use test_inbox::{Link, TestEmail, TestInbox, WaitFor};
pub use webhooks::{
    NewWebhook, Webhook, WebhookEvent, WebhookTest, WebhookUpdate, Webhooks, verifier::Verifier,
};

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
mod suppressions;
mod templates;
mod test_inbox;
mod webhooks;
mod workflows;

pub use api_keys::{ApiKey, ApiKeys, NewApiKey, NewApiKeyToken};
pub use broadcasts::{Broadcast, BroadcastDraft, BroadcastStatistics, Broadcasts};
pub use client::{Builder, Flare, Request};
pub use contacts::{Contact, ContactActivity, ContactUpdate, Contacts, NewContact};
pub use domains::{
    DmarcIntake, DmarcSource, DmarcSummary, DnsProvider, DnsRecord, Domain, DomainDmarc, DomainDns,
    DomainUpdate, Domains, NewDomain,
};
pub use emails::{
    Attachment, Batch, BatchError, BatchResult, Canceled, Email, EmailDetails, EmailFilter, Emails,
    Refusal, Resent, Selection, SentEmail, StoredAttachment, Tag, TimelineEntry,
};
pub use error::{Error, ErrorResponse, Result};
pub use events::{AcceptedEvent, Event, Events};
pub use metrics::{Metrics, MetricsQuery, MetricsRow, Numbers, Report};
pub use page::{Created, Deleted, ExportFormat, List, Page};
pub use path::segment;
pub use reqwest::{Method, Response, header};
pub use segments::{Filter, Operator, Segment, SegmentDraft, Segments};
pub use suppressions::{RefusedLine, Suppression, SuppressionImport, Suppressions};
pub use templates::{Template, TemplateDraft, TemplatePreview, Templates, Variable, VariableKind};
pub use test_inbox::{Link, TestEmail, TestInbox, WaitFor};
pub use webhooks::{
    NewWebhook, Webhook, WebhookEvent, WebhookTest, WebhookUpdate, Webhooks, verifier::Verifier,
};
pub use workflows::{
    Observation, Reconcile, Reconciliation, RunRecord, RunState, RunStep, RunSummary, StopReason,
    Trigger, Triggered, WorkflowRun, Workflows,
};

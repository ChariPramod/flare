use serde::{Serialize, Serializer};

macro_rules! kinds {
    ($($kind:ident $name:literal),* $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
        pub enum Kind { $($kind),* }

        impl Kind {
            pub fn as_str(self) -> &'static str {
                match self { $(Self::$kind => $name),* }
            }

            pub fn parse(name: &str) -> Option<Self> {
                match name {
                    $($name => Some(Self::$kind),)*
                    _ => None,
                }
                .filter(|kind| *kind <= Self::Log)
            }
        }
    };
}

kinds! {
    Email "email",
    Contact "contact",
    Domain "domain",
    ApiKey "api-key",
    Webhook "webhook",
    Template "template",
    Broadcast "broadcast",
    Automation "automation",
    Workflow "workflow",
    Subscriber "subscriber",
    Topic "topic",
    Layout "layout",
    Integration "integration",
    Image "image",
    Inbox "inbox",
    Inbound "inbound",
    Suppression "suppression",
    Segment "segment",
    List "list",
    AudienceTopic "audience-topic",
    Log "log",
    WebhookDelivery "webhook-delivery",
    AutomationRun "automation-run",
    WorkflowRun "workflow-run",
    InboxThread "inbox-thread",
    DmarcReport "dmarc-report",
    Translation "translation",
    ReceivingRule "receiving-rule",
    DeadLetter "dead-letter",
    Person "person",
}

impl Serialize for Kind {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

impl Kind {
    pub fn lives_in_parent(self) -> bool {
        matches!(
            self,
            Self::WebhookDelivery | Self::AutomationRun | Self::InboxThread
        )
    }

    pub fn normal(self, reference: &str) -> String {
        match self {
            Self::Contact | Self::Suppression => reference.trim().to_lowercase(),
            _ => reference.to_owned(),
        }
    }

    pub fn other_reference(self) -> Option<&'static str> {
        Some(match self {
            Self::Template => "email_templates.identifier",
            Self::Contact => "contacts.email",
            Self::Workflow => "workflows.identifier",
            Self::Subscriber => "subscribers.subscriber_id",
            Self::Topic => "topics.key",
            Self::Layout => "layouts.identifier",
            Self::Integration => "integrations.identifier",
            Self::Suppression => "suppressions.address",
            _ => return None,
        })
    }
}

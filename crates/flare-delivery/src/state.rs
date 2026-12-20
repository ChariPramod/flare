#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Queued,
    Sent,
    DeliveryDelayed,
    Delivered,
    Bounced,
    Complained,
    Failed,
    Suppressed,
    Canceled,
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Sent => "sent",
            Self::DeliveryDelayed => "delivery_delayed",
            Self::Delivered => "delivered",
            Self::Bounced => "bounced",
            Self::Complained => "complained",
            Self::Failed => "failed",
            Self::Suppressed => "suppressed",
            Self::Canceled => "canceled",
        }
    }

    pub fn parse(value: &str) -> Self {
        match value {
            "sent" => Self::Sent,
            "delivery_delayed" => Self::DeliveryDelayed,
            "delivered" => Self::Delivered,
            "bounced" => Self::Bounced,
            "complained" => Self::Complained,
            "failed" => Self::Failed,
            "suppressed" => Self::Suppressed,
            "canceled" => Self::Canceled,
            _ => Self::Queued,
        }
    }

    pub fn allows(self, next: Self) -> bool {
        use State::{Bounced, Canceled, Complained, Delivered, DeliveryDelayed, Failed, Sent};
        match self {
            Self::Queued => matches!(next, Sent | Failed | Self::Suppressed | Canceled),
            Sent => matches!(
                next,
                Delivered | DeliveryDelayed | Bounced | Complained | Failed
            ),
            DeliveryDelayed => matches!(next, Delivered | Bounced | Complained | Failed),
            Delivered => matches!(next, Bounced | Complained),
            Bounced => next == Complained,
            Complained | Failed | Self::Suppressed | Canceled => false,
        }
    }
}

pub fn summarize(recipients: &[State], retrying: bool) -> State {
    let any = |state| recipients.contains(&state);
    if let Some(worst) = [State::Complained, State::Bounced, State::DeliveryDelayed]
        .into_iter()
        .find(|state| any(*state))
    {
        return worst;
    }
    if any(State::Queued) {
        return if retrying {
            State::DeliveryDelayed
        } else if any(State::Sent) || any(State::Delivered) {
            State::Sent
        } else {
            State::Queued
        };
    }
    [
        State::Sent,
        State::Failed,
        State::Delivered,
        State::Canceled,
    ]
    .into_iter()
    .find(|state| any(*state))
    .unwrap_or(State::Suppressed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_moves_backwards() {
        assert!(State::Queued.allows(State::Sent));
        assert!(State::Delivered.allows(State::Complained));
        for (from, to) in [
            (State::Delivered, State::Sent),
            (State::Delivered, State::DeliveryDelayed),
            (State::Bounced, State::Delivered),
            (State::Complained, State::Bounced),
            (State::Suppressed, State::Sent),
            (State::Canceled, State::Sent),
            (State::Queued, State::Delivered),
        ] {
            assert!(!from.allows(to), "{from:?} -> {to:?}");
        }
    }

    #[test]
    fn a_message_reports_its_most_important_recipient() {
        use State::{Bounced, Delivered, Failed, Queued, Sent, Suppressed};
        assert_eq!(summarize(&[Delivered, Bounced], false), Bounced);
        assert_eq!(summarize(&[Delivered, Queued], false), Sent);
        assert_eq!(
            summarize(&[Delivered, Queued], true),
            State::DeliveryDelayed
        );
        assert_eq!(summarize(&[Delivered, Failed], false), Failed);
        assert_eq!(summarize(&[Delivered, Suppressed], false), Delivered);
        assert_eq!(summarize(&[Suppressed], false), Suppressed);
        assert_eq!(summarize(&[Queued], false), Queued);
    }
}

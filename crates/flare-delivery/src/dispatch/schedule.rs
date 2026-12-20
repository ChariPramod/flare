use flare_core::crypto::random_bytes;
use std::time::Duration;

const RETRIES: [u64; 9] = [
    60, 300, 900, 3_600, 10_800, 21_600, 43_200, 43_200, 43_200,
];
const ATTEMPTS_BEFORE_FAILOVER: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    Retry(Duration),
    Failover,
    GiveUp,
}

pub fn attempts_allowed(last_transport: bool) -> usize {
    if last_transport {
        RETRIES.len() + 1
    } else {
        ATTEMPTS_BEFORE_FAILOVER
    }
}

pub fn after_failure(attempts: usize, last_transport: bool, retry_after: Option<u64>) -> Next {
    if attempts < attempts_allowed(last_transport) {
        let index = attempts.saturating_sub(1).min(RETRIES.len() - 1);
        let wait = jittered(RETRIES[index]);
        Next::Retry(wait.max(Duration::from_secs(retry_after.unwrap_or(0))))
    } else if last_transport {
        Next::GiveUp
    } else {
        Next::Failover
    }
}

pub fn jittered(seconds: u64) -> Duration {
    let random = f64::from(u16::from_ne_bytes(random_bytes())) / f64::from(u16::MAX);
    Duration::from_secs(seconds).mul_f64(0.8 + 0.4 * random)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_transport_is_tried_for_two_days() {
        let mut total = Duration::ZERO;
        for attempts in 1..10 {
            let Next::Retry(wait) = after_failure(attempts, true, None) else {
                panic!("attempt {attempts} must be retried");
            };
            total += wait;
        }
        assert!(total > Duration::from_hours(37) && total < Duration::from_hours(56));
        assert_eq!(after_failure(10, true, None), Next::GiveUp);
        assert_eq!(after_failure(4, false, None), Next::Failover);
        assert_eq!(
            after_failure(1, true, Some(7_200)),
            Next::Retry(Duration::from_hours(2))
        );
    }
}

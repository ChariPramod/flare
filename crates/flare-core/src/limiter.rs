use dashmap::DashMap;
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Clone, Copy, Debug)]
pub struct Decision {
    pub allowed: bool,
    pub limit: u32,
    pub remaining: u32,
    pub reset_seconds: u64,
}

struct Bucket {
    tokens: f64,
    updated: Instant,
}

#[derive(Default)]
pub struct Limiter {
    buckets: DashMap<Uuid, Bucket>,
}

impl Limiter {
    pub fn take(&self, key: Uuid, per_second: u32, burst: u32) -> Decision {
        self.take_at(key, per_second, burst, Instant::now())
    }

    fn take_at(&self, key: Uuid, per_second: u32, burst: u32, now: Instant) -> Decision {
        let capacity = f64::from(burst.max(1));
        let rate = f64::from(per_second.max(1));
        let mut bucket = self.buckets.entry(key).or_insert(Bucket {
            tokens: capacity,
            updated: now,
        });
        let elapsed = now.saturating_duration_since(bucket.updated).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * rate).min(capacity);
        bucket.updated = now;
        let allowed = bucket.tokens >= 1.0;
        if allowed {
            bucket.tokens -= 1.0;
        }
        Decision {
            allowed,
            limit: per_second,
            remaining: bucket.tokens as u32,
            reset_seconds: ((capacity - bucket.tokens) / rate).ceil().max(1.0) as u64,
        }
    }

    pub fn forget_idle(&self, idle: Duration) {
        self.buckets
            .retain(|_, bucket| bucket.updated.elapsed() < idle);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuses_after_the_burst_and_refills_over_time() {
        let limiter = Limiter::default();
        let key = Uuid::new_v4();
        let start = Instant::now();
        for _ in 0..3 {
            assert!(limiter.take_at(key, 2, 3, start).allowed);
        }
        assert!(!limiter.take_at(key, 2, 3, start).allowed);
        let later = start + Duration::from_millis(500);
        assert!(limiter.take_at(key, 2, 3, later).allowed);
        assert!(!limiter.take_at(key, 2, 3, later).allowed);
    }
}

const LONGEST_PAUSE: i32 = 3600;

pub const MAX_ATTEMPTS: i32 = 128;

pub fn pause(attempts: i32) -> f64 {
    f64::from((5 * 2_i32.pow(attempts.clamp(0, 10) as u32)).min(LONGEST_PAUSE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pauses_grow_and_cover_five_days() {
        assert_eq!([1, 2, 3].map(pause), [10.0, 20.0, 40.0]);
        assert_eq!(pause(MAX_ATTEMPTS), 3600.0);
        let days = (1..MAX_ATTEMPTS).map(pause).sum::<f64>() / 86_400.0;
        assert!((4.9..5.1).contains(&days), "{days}");
    }
}

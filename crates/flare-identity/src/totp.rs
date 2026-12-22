use anyhow::{Context, ensure};
use flare_core::crypto::random_bytes;
use hmac::{Hmac, Mac};
use sha1::Sha1;
use subtle::ConstantTimeEq;

const ALPHABET: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS: i64 = 30;

pub fn new_secret() -> String {
    encode(&random_bytes::<20>())
}

fn encode(bytes: &[u8; 20]) -> String {
    bytes
        .chunks(5)
        .flat_map(|chunk| {
            let bits = chunk
                .iter()
                .fold(0u64, |bits, byte| bits << 8 | u64::from(*byte));
            (0..8)
                .rev()
                .map(move |index| char::from(ALPHABET[(bits >> (index * 5) & 31) as usize]))
        })
        .collect()
}

fn decode(secret: &str) -> anyhow::Result<Vec<u8>> {
    let mut bytes = Vec::with_capacity(secret.len() * 5 / 8);
    let (mut bits, mut held) = (0u32, 0);
    for character in secret.bytes() {
        let value = ALPHABET
            .iter()
            .position(|known| *known == character)
            .context("the TOTP secret is not base32")?;
        bits = (bits << 5 | value as u32) & 0xffff;
        held += 5;
        if held >= 8 {
            held -= 8;
            bytes.push((bits >> held) as u8);
        }
    }
    ensure!(!bytes.is_empty(), "the TOTP secret is empty");
    Ok(bytes)
}

pub fn code(secret: &str, counter: i64) -> anyhow::Result<String> {
    let mut mac = <Hmac<Sha1> as Mac>::new_from_slice(&decode(secret)?)?;
    mac.update(&counter.to_be_bytes());
    let hash = mac.finalize().into_bytes();
    let offset = usize::from(hash[hash.len() - 1] & 15);
    let word = [
        hash[offset],
        hash[offset + 1],
        hash[offset + 2],
        hash[offset + 3],
    ];
    let number = (u32::from_be_bytes(word) & 0x7fff_ffff) % 1_000_000;
    Ok(format!("{number:06}"))
}

pub fn accepted(secret: &str, given: &str, last: i64, now: i64) -> anyhow::Result<Option<i64>> {
    if given.len() != 6 || !given.bytes().all(|byte| byte.is_ascii_digit()) {
        return Ok(None);
    }
    let current = now.div_euclid(STEP_SECONDS);
    for counter in current - 1..=current + 1 {
        let matches = code(secret, counter)?.as_bytes().ct_eq(given.as_bytes());
        if counter > last && bool::from(matches) {
            return Ok(Some(counter));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RFC_6238: &str = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

    #[test]
    fn follows_the_standard_vectors() {
        assert_eq!(code(RFC_6238, 1).unwrap(), "287082");
        assert_eq!(code(RFC_6238, 37_037_036).unwrap(), "081804");
        assert_eq!(encode(b"12345678901234567890"), RFC_6238);
    }

    #[test]
    fn a_code_works_once_and_only_near_its_time() {
        let given = code(RFC_6238, 100).unwrap();
        let check = |last, now| accepted(RFC_6238, &given, last, now).unwrap();
        for now in [2970, 3000, 3059] {
            assert_eq!(check(-1, now), Some(100), "{now}");
        }
        for now in [2969, 3060] {
            assert_eq!(check(-1, now), None, "{now}");
        }
        assert_eq!(check(100, 3000), None);
        for wrong in ["", "28708", "2870820", "28708a", "٢٨٧"] {
            assert_eq!(accepted(RFC_6238, wrong, -1, 3000).unwrap(), None);
        }
    }

    #[test]
    fn new_secrets_have_160_bits() {
        let secret = new_secret();
        assert_eq!((secret.len(), decode(&secret).unwrap().len()), (32, 20));
        assert!(decode("abc1").is_err());
    }
}

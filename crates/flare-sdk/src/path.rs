use crate::error::{Error, Result};

pub fn segment(value: &str) -> Result<String> {
    if matches!(value, "" | "." | "..") {
        return Err(Error::Configuration(format!("`{value}` is not an id")));
    }
    Ok(value
        .bytes()
        .map(|byte| match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'@' | b'+' => {
                char::from(byte).to_string()
            }
            other => format!("%{other:02X}"),
        })
        .collect())
}

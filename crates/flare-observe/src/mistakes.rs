pub const EMAIL: &str = r#"[^\s@<>"'`,;:()]+@[^\s@<>"'`,;:()]+"#;
pub const LINK: &str = r#"https?://[^\s"'`<>]+"#;
pub const UUID: &str = r"\y[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\y";
pub const LONG_ID: &str = r"\y(?=\w*\d)\w{16,}\y";
pub const NUMBER: &str = r"(?<!HTTP )\y\d+(?:[-.:,T]\d+)*";

const MAX_PATH: usize = 320;

#[derive(Debug, PartialEq, Eq)]
pub struct Path {
    pub address: String,
    pub parameters: Vec<(String, Option<String>)>,
}

pub fn split(line: &str) -> (String, &str) {
    let (verb, rest) = line.split_once(' ').unwrap_or((line, ""));
    (verb.to_ascii_uppercase(), rest.trim())
}

pub fn path(argument: &str, keyword: &str) -> Option<Path> {
    let prefix = argument.get(..keyword.len())?;
    if !prefix.eq_ignore_ascii_case(keyword) {
        return None;
    }
    let rest = argument[keyword.len()..].trim_start().strip_prefix('<')?;
    let (address, rest) = rest.split_at(closing_bracket(rest)?);
    let address = match address.strip_prefix('@') {
        Some(route) => route.split_once(':')?.1,
        None => address,
    };
    if !address.is_empty() && !valid(address) {
        return None;
    }
    let parameters = rest[1..]
        .split_whitespace()
        .map(|word| match word.split_once('=') {
            Some((name, value)) => (name.to_ascii_uppercase(), Some(value.to_owned())),
            None => (word.to_ascii_uppercase(), None),
        })
        .collect();
    Some(Path {
        address: address.to_owned(),
        parameters,
    })
}

fn closing_bracket(text: &str) -> Option<usize> {
    let (mut quoted, mut escaped) = (false, false);
    for (index, byte) in text.bytes().enumerate() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' if quoted => escaped = true,
            b'"' => quoted = !quoted,
            b'>' if !quoted => return Some(index),
            _ => {}
        }
    }
    None
}

fn valid(address: &str) -> bool {
    address.len() <= MAX_PATH
        && address
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && !matches!(byte, b'<' | b'>'))
        && address
            .rsplit_once('@')
            .is_some_and(|(local, domain)| !local.is_empty() && !domain.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_read_with_their_parameters() {
        let read = |text| path(text, "FROM:");
        let found = read("from: <A@Example.com> size=10 Body=8BITMIME smtputf8").unwrap();
        assert_eq!(found.address, "A@Example.com");
        assert_eq!(
            found.parameters,
            [
                ("SIZE".to_owned(), Some("10".to_owned())),
                ("BODY".to_owned(), Some("8BITMIME".to_owned())),
                ("SMTPUTF8".to_owned(), None),
            ]
        );
        assert_eq!(read("FROM:<>").unwrap().address, "");
        assert_eq!(
            read("FROM:<@relay.example,@b.example:a@example.com>")
                .unwrap()
                .address,
            "a@example.com"
        );
        assert_eq!(
            read(r#"FROM:<"a@b"@example.com>"#).unwrap().address,
            r#""a@b"@example.com"#
        );
        for text in [
            "",
            "FROM",
            "TO:<a@example.com>",
            "FROM:a@example.com",
            "FROM:<a@example.com",
            "FROM:<a b@example.com>",
            "FROM:<a>",
            "FROM:<@example.com>",
            "FROM:é<a@example.com>",
        ] {
            assert_eq!(read(text), None, "{text}");
        }
    }
}

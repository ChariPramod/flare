use flare_core::{ApiError, Result};
use sqlx::{Postgres, QueryBuilder};

const MAX_QUERY: usize = 256;
const MAX_WORDS: usize = 32;

#[derive(Clone, Debug, PartialEq)]
pub struct Words {
    exact: String,
    beginnings: String,
}

impl Words {
    pub fn parse(value: &str) -> Result<Option<Self>> {
        let value = value.replace('\0', "");
        let words: Vec<&str> = value.split_whitespace().collect();
        if value.chars().count() > MAX_QUERY || words.len() > MAX_WORDS {
            return Err(ApiError::validation(
                "The `query` can have at most 256 characters and 32 words.",
            ));
        }
        if words.is_empty() {
            return Ok(None);
        }
        let exact: Vec<String> = words
            .iter()
            .map(|word| match word {
                word if word.eq_ignore_ascii_case("or") => format!("\"{word}\""),
                word => (*word).to_owned(),
            })
            .collect();
        Ok(Some(Self {
            exact: exact.join(" "),
            beginnings: beginnings(&value),
        }))
    }

    pub fn push_match(&self, query: &mut QueryBuilder<Postgres>) {
        query.push(" and m.search @@ (websearch_to_tsquery('simple', ");
        query.push_bind(self.exact.clone());
        query.push(") || to_tsquery('simple', ");
        query.push_bind(self.beginnings.clone()).push("))");
    }

    pub fn push_rank(&self, query: &mut QueryBuilder<Postgres>) {
        query.push("ts_rank(m.search, websearch_to_tsquery('simple', ");
        query.push_bind(self.exact.clone());
        query.push(")) desc, ts_rank(m.search, to_tsquery('simple', ");
        query.push_bind(self.beginnings.clone()).push(")) desc, ");
    }
}

fn beginnings(value: &str) -> String {
    let parts: Vec<&str> = value.split('"').collect();
    let last = parts.len() - 1;
    let mut terms = Vec::new();
    let mut without = false;
    for (index, part) in parts.iter().enumerate() {
        let quoted = index % 2 == 1 && index < last;
        if quoted {
            terms.extend(term(part, without, true));
        } else {
            terms.extend(part.split_whitespace().filter_map(|word| {
                let without = word.starts_with('-');
                term(word, without, without)
            }));
        }
        without = !quoted && part.split(char::is_whitespace).next_back() == Some("-");
    }
    terms.join(" & ")
}

fn term(value: &str, without: bool, whole: bool) -> Option<String> {
    let pieces: Vec<&str> = value
        .split(|character: char| !character.is_alphanumeric())
        .filter(|piece| !piece.is_empty())
        .collect();
    if pieces.is_empty() {
        return None;
    }
    let ending = if whole { "" } else { ":*" };
    let joined = format!("{}{ending}", pieces.join(" <-> "));
    Some(if without {
        format!("!({joined})")
    } else {
        format!("({joined})")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_words_match_their_beginning() {
        for (query, expected) in [
            ("ord", "(ord:*)"),
            ("ord 10", "(ord:*) & (10:*)"),
            ("ada@exam", "(ada <-> exam:*)"),
            ("this or that", "(this:*) & (or:*) & (that:*)"),
            ("invoice -amount", "(invoice:*) & !(amount)"),
            ("\"sign in\" pass", "(sign <-> in) & (pass:*)"),
            ("bill -\"sign in\"", "(bill:*) & !(sign <-> in)"),
            ("say \"hel", "(say:*) & (hel:*)"),
            ("a:* | b & !c ' \\", "(a:*) & (b:*) & (c:*)"),
            ("- ' ;", ""),
        ] {
            assert_eq!(beginnings(query), expected, "{query}");
        }
    }

    #[test]
    fn long_and_empty_queries_are_handled() {
        assert_eq!(Words::parse("  ").unwrap(), None);
        assert!(Words::parse(&"a".repeat(257)).is_err());
        assert!(Words::parse(&"a ".repeat(33)).is_err());
        let words = Words::parse("this OR\0 that").unwrap().unwrap();
        assert_eq!(words.exact, "this \"OR\" that");
    }
}

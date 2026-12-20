use chrono::{
    DateTime, FixedOffset, NaiveDate, NaiveTime, Utc,
    format::{Item, StrftimeItems},
};
use minijinja::{
    AutoEscape, Environment, Error, ErrorKind, Output, State, UndefinedBehavior,
    filters::{self},
    tests,
    value::{Kwargs, Value as Dynamic, ValueKind},
};
use regex::{Captures, Regex};
use serde_json::{Map, Value};
use std::{
    fmt, io,
    sync::{
        Arc, LazyLock,
        atomic::{AtomicUsize, Ordering},
    },
};

pub const MAX_SOURCE: usize = 500_000;
const FUEL: u64 = 30_000;
const MAX_TAG: usize = 500;
const MAX_BRACKETS: usize = 20;
const MAX_DEPTH: usize = 50;
const MAX_VARIABLES: usize = 256 * 1024;
const MAX_OUTPUT: usize = 5 * 1024 * 1024;
const MAX_FILTERED: usize = 5 * 1024 * 1024;
const MAX_DATE_FORMAT: usize = 100;
const MAX_NUMBER: usize = 100;
const VALUE_COST: usize = 64;
const STATEMENTS: &[&str] = &["if", "elif", "else", "endif", "for", "endfor"];
const FILTERS: &[&str] = &[
    "abs",
    "capitalize",
    "currency",
    "date",
    "default",
    "fallback",
    "first",
    "join",
    "last",
    "length",
    "lower",
    "number",
    "plus",
    "round",
    "safe",
    "times",
    "title",
    "trim",
    "truncate",
    "upper",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TemplateError {
    pub message: String,
    pub line: Option<usize>,
}

impl TemplateError {
    fn at(line: usize, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            line: Some(line),
        }
    }

    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            line: None,
        }
    }
}

impl fmt::Display for TemplateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.line {
            Some(line) => write!(f, "line {line}: {}", self.message),
            None => f.write_str(&self.message),
        }
    }
}

impl std::error::Error for TemplateError {}

impl From<Error> for TemplateError {
    fn from(error: Error) -> Self {
        let detail = error.detail().unwrap_or("the value cannot be used here");
        let message = match error.kind() {
            ErrorKind::SyntaxError => format!("Syntax error: {detail}."),
            ErrorKind::OutOfFuel => {
                "The template does too much work. Shorten its lists or nested loops.".into()
            }
            ErrorKind::WriteFailure => "The rendered template is too large.".into(),
            _ => format!("{detail}."),
        };
        Self {
            message,
            line: error.line(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Html,
    Text,
}

static TRIPLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{\{\s*([A-Za-z][\w.]*)\s*(?:\|([^{}]*))?\}\}\}").expect("valid pattern")
});

fn prepare(source: &str) -> Result<String, TemplateError> {
    if source.len() > MAX_SOURCE {
        return Err(TemplateError::new(format!(
            "A template can have at most {MAX_SOURCE} bytes."
        )));
    }
    let source = translate(source);
    guard(&source)?;
    Ok(source)
}

fn translate(source: &str) -> String {
    TRIPLE
        .replace_all(source, |found: &Captures<'_>| {
            let name = &found[1];
            match found.get(2) {
                Some(fallback) => {
                    let fallback = Value::from(fallback.as_str().trim());
                    format!("{{{{ {name}|fallback({fallback}) }}}}")
                }
                None => format!("{{{{ {name} }}}}"),
            }
        })
        .into_owned()
}

fn without_strings(tag: &str) -> String {
    let mut quote = None;
    let mut escaped = false;
    tag.chars()
        .filter(|&c| {
            match quote {
                Some(_) if escaped => escaped = false,
                Some(_) if c == '\\' => escaped = true,
                Some(open) if c == open => quote = None,
                Some(_) => {}
                None if c == '"' || c == '\'' => quote = Some(c),
                None => return true,
            }
            false
        })
        .collect()
}

fn tag_end(rest: &str, close: &str) -> usize {
    let mut quote = None;
    let mut escaped = false;
    for (index, c) in rest.char_indices() {
        match quote {
            Some(_) if escaped => escaped = false,
            Some(_) if c == '\\' => escaped = true,
            Some(open) if c == open => quote = None,
            Some(_) => {}
            None if c == '"' || c == '\'' => quote = Some(c),
            None if rest[index..].starts_with(close) => return index,
            None => {}
        }
    }
    rest.len()
}

fn guard(source: &str) -> Result<(), TemplateError> {
    let mut blocks = Vec::new();
    let mut position = 0;
    while let Some(found) = source[position..].find('{') {
        let start = position + found;
        let (close, statement) = match source[start..].get(..2) {
            Some("{{") => ("}}", false),
            Some("{%") => ("%}", true),
            Some("{#") => {
                position = source[start + 2..]
                    .find("#}")
                    .map_or(source.len(), |end| start + end + 4);
                continue;
            }
            _ => {
                position = start + 1;
                continue;
            }
        };
        let body = &source[start + 2..];
        let end = tag_end(body, close);
        let code = without_strings(&body[..end]);
        check_tag(&code, statement.then_some(&mut blocks)).map_err(|message| {
            TemplateError::at(source[..start].matches('\n').count() + 1, message)
        })?;
        position = (start + 2 + end + close.len()).min(source.len());
    }
    Ok(())
}

fn identifier(code: &str) -> &str {
    let code = code.trim_start();
    let end = code
        .find(|c: char| !c.is_alphanumeric() && c != '_')
        .unwrap_or(code.len());
    &code[..end]
}

fn check_statement(code: &str, blocks: &mut Vec<usize>) -> Result<(), String> {
    let name = identifier(code.trim_start_matches(['-', '+']));
    if !STATEMENTS.contains(&name) {
        return Err(format!(
            "`{{% {name} %}}` is not available. Use `if` and `for` blocks."
        ));
    }
    match name {
        "if" | "for" => blocks.push(1),
        "elif" => {
            if let Some(branches) = blocks.last_mut() {
                *branches += 1;
            }
        }
        "endif" | "endfor" => {
            blocks.pop();
        }
        _ => {}
    }
    if blocks.iter().sum::<usize>() > MAX_DEPTH {
        return Err(format!(
            "Use at most {MAX_DEPTH} nested blocks and `elif` branches."
        ));
    }
    Ok(())
}

fn check_tag(code: &str, blocks: Option<&mut Vec<usize>>) -> Result<(), String> {
    if code.len() > MAX_TAG {
        return Err(format!(
            "This tag is too long or not closed. Use at most {MAX_TAG} characters outside quotes."
        ));
    }
    if code.matches(['(', '[']).count() > MAX_BRACKETS {
        return Err(format!("Use at most {MAX_BRACKETS} brackets in one tag."));
    }
    if code.contains(['{', '}']) {
        return Err("A tag cannot contain `{` or `}`. Close it with `}}` or `%}`.".into());
    }
    if let Some(blocks) = blocks {
        check_statement(code, blocks)?;
    }
    let expression = code
        .trim_start_matches(['-', '+'])
        .trim_end_matches(['-', '+']);
    for (operator, instead) in [
        ("~", "Put the values next to each other"),
        ("*", "Use the `times` filter: {{ price|times(quantity) }}"),
        ("+", "Use the `plus` filter: {{ total|plus(shipping) }}"),
        (":", "Use the `truncate` filter, or `loop.index` in a loop"),
    ] {
        if expression.contains(operator) {
            return Err(format!(
                "The `{operator}` operator is not available. {instead}."
            ));
        }
    }
    for filter in expression.split('|').skip(1) {
        let name = identifier(filter);
        if !name.is_empty() && !FILTERS.contains(&name) {
            return Err(format!(
                "Unknown filter `{name}`. Available filters: {}.",
                FILTERS.join(", ")
            ));
        }
    }
    Ok(())
}

#[derive(Clone)]
struct Budget(Arc<AtomicUsize>);

impl Budget {
    fn spend(&self, bytes: usize) -> Result<(), Error> {
        let cost = bytes + VALUE_COST;
        if self.0.fetch_add(cost, Ordering::Relaxed) + cost > MAX_FILTERED {
            return Err(Error::new(
                ErrorKind::InvalidOperation,
                "the template filters too much text",
            ));
        }
        Ok(())
    }

    fn text(&self, value: &Dynamic) -> Result<String, Error> {
        match value.kind() {
            ValueKind::Undefined | ValueKind::None => Ok(String::new()),
            ValueKind::String | ValueKind::Number | ValueKind::Bool => {
                let text = value.to_string();
                self.spend(text.len())?;
                Ok(text)
            }
            kind => Err(invalid(format!("this filter needs text, not a {kind}"))),
        }
    }
}

fn invalid(message: String) -> Error {
    Error::new(ErrorKind::InvalidOperation, message)
}

fn shortened(value: &Dynamic) -> String {
    value.to_string().chars().take(40).collect()
}

fn is_blank(value: &Dynamic) -> bool {
    value.is_undefined() || value.is_none() || value.as_str() == Some("")
}

fn add_text_filter(
    environment: &mut Environment<'_>,
    budget: &Budget,
    name: &'static str,
    convert: fn(&str) -> String,
) {
    let budget = budget.clone();
    environment.add_filter(name, move |value: Dynamic| {
        budget.text(&value).map(|text| convert(&text))
    });
}

fn capitalize(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first
            .to_uppercase()
            .chain(chars.flat_map(char::to_lowercase))
            .collect(),
        None => String::new(),
    }
}

fn title(text: &str) -> String {
    text.split_inclusive(char::is_whitespace)
        .map(capitalize)
        .collect()
}

fn number_of(value: &Dynamic) -> Result<f64, Error> {
    f64::try_from(value.clone())
        .ok()
        .or_else(|| {
            let text = value.as_str().filter(|text| text.len() <= MAX_NUMBER)?;
            text.trim().parse().ok()
        })
        .filter(|number| number.is_finite())
        .ok_or_else(|| invalid(format!("`{}` is not a number", shortened(value))))
}

fn arithmetic(environment: &mut Environment<'_>, name: &'static str, apply: fn(f64, f64) -> f64) {
    environment.add_filter(
        name,
        move |left: Dynamic, right: Dynamic| -> Result<Dynamic, Error> {
            let result = apply(number_of(&left)?, number_of(&right)?);
            Ok(if result.fract() == 0.0 && result.abs() < 9e15 {
                Dynamic::from(result as i64)
            } else {
                Dynamic::from(result)
            })
        },
    );
}

struct Separators {
    group: &'static str,
    decimal: &'static str,
    symbol_first: bool,
}

fn separators(options: &Kwargs) -> Result<Separators, Error> {
    let locale: Option<String> = options.get("locale")?;
    options.assert_all_used()?;
    let (group, decimal, symbol_first) = match locale.as_deref().unwrap_or("en") {
        "en" => (",", ".", true),
        "fr" => ("\u{202f}", ",", false),
        "de" | "es" | "it" | "pt" => (".", ",", false),
        other => {
            return Err(invalid(format!(
                "unknown locale `{other}`, use en, fr, de, es, it or pt"
            )));
        }
    };
    Ok(Separators {
        group,
        decimal,
        symbol_first,
    })
}

fn grouped(number: f64, decimals: usize, separators: &Separators) -> String {
    let plain = format!("{:.*}", decimals, number.abs());
    let (whole, fraction) = plain.split_once('.').unwrap_or((&plain, ""));
    let mut output = String::new();
    for (index, digit) in whole.char_indices() {
        if index > 0 && (whole.len() - index).is_multiple_of(3) {
            output.push_str(separators.group);
        }
        output.push(digit);
    }
    if !fraction.is_empty() {
        output.push_str(separators.decimal);
        output.push_str(fraction);
    }
    output
}

fn format_number(
    value: Dynamic,
    decimals: Option<usize>,
    options: Kwargs,
) -> Result<String, Error> {
    let separators = separators(&options)?;
    if is_blank(&value) {
        return Ok(String::new());
    }
    let number = number_of(&value)?;
    let decimals = decimals.unwrap_or(if number.fract() == 0.0 { 0 } else { 2 });
    let sign = if number < 0.0 { "-" } else { "" };
    Ok(format!(
        "{sign}{}",
        grouped(number, decimals.min(10), &separators)
    ))
}

fn format_currency(value: Dynamic, code: Option<String>, options: Kwargs) -> Result<String, Error> {
    let separators = separators(&options)?;
    if is_blank(&value) {
        return Ok(String::new());
    }
    let code = code.unwrap_or_else(|| "USD".into()).to_ascii_uppercase();
    let (symbol, decimals) = match code.as_str() {
        "USD" => ("$", 2),
        "EUR" => ("€", 2),
        "GBP" => ("£", 2),
        "INR" => ("₹", 2),
        "JPY" => ("¥", 0),
        "KRW" => ("₩", 0),
        "XOF" => ("F\u{202f}CFA", 0),
        "XAF" => ("FCFA", 0),
        code if code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_uppercase()) => (code, 2),
        other => {
            return Err(invalid(format!(
                "`{other:.20}` is not a currency code such as USD"
            )));
        }
    };
    let number = number_of(&value)?;
    let sign = if number < 0.0 { "-" } else { "" };
    let amount = grouped(number, decimals, &separators);
    let short = symbol.chars().count() == 1;
    Ok(match (separators.symbol_first, short) {
        (true, true) => format!("{sign}{symbol}{amount}"),
        (true, false) => format!("{sign}{symbol}\u{a0}{amount}"),
        (false, _) => format!("{sign}{amount}\u{a0}{symbol}"),
    })
}

fn read_date(value: &Dynamic) -> Option<DateTime<FixedOffset>> {
    if let Some(text) = value.as_str() {
        let text = text.trim();
        return DateTime::parse_from_rfc3339(text).ok().or_else(|| {
            NaiveDate::parse_from_str(text, "%Y-%m-%d")
                .ok()
                .map(|date| date.and_time(NaiveTime::MIN).and_utc().fixed_offset())
        });
    }
    let seconds = i64::try_from(value.clone()).ok()?;
    DateTime::<Utc>::from_timestamp(seconds, 0).map(|date| date.fixed_offset())
}

fn format_date(value: Dynamic, format: Option<String>) -> Result<String, Error> {
    if is_blank(&value) {
        return Ok(String::new());
    }
    let format = format.unwrap_or_else(|| "%B %-d, %Y".into());
    let items: Vec<Item<'_>> = StrftimeItems::new(&format).take(MAX_DATE_FORMAT).collect();
    if format.len() > MAX_DATE_FORMAT || items.iter().any(|item| matches!(item, Item::Error)) {
        return Err(invalid(format!(
            "`{format:.40}` is not a date format such as `%B %-d, %Y`"
        )));
    }
    let date = read_date(&value).ok_or_else(|| {
        invalid(format!(
            "`{}` is not a date such as 2026-12-31 or 2026-12-31T09:00:00Z",
            shortened(&value)
        ))
    })?;
    Ok(date.format_with_items(items.iter()).to_string())
}

fn add_filters(environment: &mut Environment<'_>) {
    let budget = Budget(Arc::default());
    add_text_filter(environment, &budget, "upper", str::to_uppercase);
    add_text_filter(environment, &budget, "lower", str::to_lowercase);
    add_text_filter(environment, &budget, "capitalize", capitalize);
    add_text_filter(environment, &budget, "title", title);
    add_text_filter(environment, &budget, "trim", |text| text.trim().to_owned());
    let safe = budget.clone();
    environment.add_filter("safe", move |value: Dynamic| {
        safe.text(&value).map(Dynamic::from_safe_string)
    });
    let truncate = budget.clone();
    environment.add_filter("truncate", move |value: Dynamic, length: usize| {
        let text = truncate.text(&value)?;
        Ok::<_, Error>(match text.char_indices().nth(length) {
            Some((end, _)) => format!("{}…", text[..end].trim_end()),
            None => text,
        })
    });
    environment.add_filter(
        "join",
        move |values: Dynamic, separator: Option<String>| -> Result<String, Error> {
            if values.is_undefined() || values.is_none() {
                return Ok(String::new());
            }
            let separator = separator.unwrap_or_default();
            let mut output = String::new();
            for (index, value) in values.try_iter()?.enumerate() {
                if index > 0 {
                    budget.spend(separator.len())?;
                    output.push_str(&separator);
                }
                output.push_str(&budget.text(&value)?);
            }
            Ok(output)
        },
    );
    let fallback = |value: Dynamic, other: Dynamic| if is_blank(&value) { other } else { value };
    environment.add_filter("fallback", fallback);
    environment.add_filter("default", fallback);
    environment.add_filter("length", filters::length);
    environment.add_filter("first", filters::first);
    environment.add_filter("last", filters::last);
    environment.add_filter("abs", filters::abs);
    environment.add_filter("round", filters::round);
    environment.add_filter("number", format_number);
    environment.add_filter("currency", format_currency);
    environment.add_filter("date", format_date);
    arithmetic(environment, "times", |left, right| left * right);
    arithmetic(environment, "plus", |left, right| left + right);
}

fn add_tests(environment: &mut Environment<'_>) {
    environment.add_test("defined", tests::is_defined);
    environment.add_test("undefined", tests::is_undefined);
    environment.add_test("none", tests::is_none);
    environment.add_test("odd", tests::is_odd);
    environment.add_test("even", tests::is_even);
    environment.add_test("divisibleby", tests::is_divisibleby);
    environment.add_test("number", tests::is_number);
    environment.add_test("string", tests::is_string);
}

fn write_value(
    output: &mut Output<'_>,
    state: &State<'_, '_>,
    value: &Dynamic,
) -> Result<(), Error> {
    match value.kind() {
        ValueKind::Undefined | ValueKind::None => return Ok(()),
        ValueKind::String | ValueKind::Number | ValueKind::Bool => {}
        ValueKind::Map => {
            return Err(invalid(
                "an object cannot be printed, use one of its fields".into(),
            ));
        }
        kind => {
            return Err(invalid(format!(
                "a {kind} cannot be printed, loop over it with {{% for item in items %}} or use the `join` filter"
            )));
        }
    }
    let number;
    let text = match value.as_str() {
        Some(text) => text,
        None => {
            number = value.to_string();
            &number
        }
    };
    if value.is_safe() || !matches!(state.auto_escape(), AutoEscape::Html) {
        return Ok(output.write_str(text)?);
    }
    let mut rest = text;
    while let Some(index) = rest.find(['&', '<', '>', '"', '\'']) {
        output.write_str(&rest[..index])?;
        output.write_str(match rest.as_bytes()[index] {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            _ => "&#39;",
        })?;
        rest = &rest[index + 1..];
    }
    Ok(output.write_str(rest)?)
}

fn environment(format: Format) -> Environment<'static> {
    let mut environment = Environment::empty();
    environment.set_fuel(Some(FUEL));
    environment.set_recursion_limit(50);
    environment.set_undefined_behavior(UndefinedBehavior::Chainable);
    environment.set_keep_trailing_newline(true);
    environment.set_auto_escape_callback(move |_| match format {
        Format::Html => AutoEscape::Html,
        Format::Text => AutoEscape::None,
    });
    environment.set_formatter(write_value);
    add_filters(&mut environment);
    add_tests(&mut environment);
    environment
}

struct Bounded(Vec<u8>);

impl io::Write for Bounded {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.0.len() + bytes.len() > MAX_OUTPUT {
            return Err(io::Error::other("output limit"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn weight(value: &Value) -> usize {
    VALUE_COST
        + match value {
            Value::String(text) => text.len(),
            Value::Array(items) => items.iter().map(weight).sum(),
            Value::Object(fields) => total_weight(fields),
            _ => 0,
        }
}

fn total_weight(fields: &Map<String, Value>) -> usize {
    fields
        .iter()
        .map(|(name, value)| name.len() + weight(value))
        .sum()
}

pub fn render(
    source: &str,
    variables: &Map<String, Value>,
    format: Format,
) -> Result<String, TemplateError> {
    if !source.contains('{') {
        return Ok(source.to_owned());
    }
    if total_weight(variables) > MAX_VARIABLES {
        return Err(TemplateError::new(format!(
            "Template variables can total at most {MAX_VARIABLES} bytes, counting {VALUE_COST} extra for each value."
        )));
    }
    let source = prepare(source)?;
    let environment = environment(format);
    let template = environment.template_from_str(&source)?;
    let mut output = Bounded(Vec::with_capacity(source.len()));
    template.render_captured_to(variables, &mut output)?;
    String::from_utf8(output.0).map_err(|_| TemplateError::new("The output is not valid text."))
}

pub fn variables(source: &str) -> Result<Vec<String>, TemplateError> {
    let source = prepare(source)?;
    let environment = environment(Format::Html);
    let template = environment.template_from_str(&source)?;
    let mut names: Vec<String> = template.undeclared_variables(true).into_iter().collect();
    names.sort();
    Ok(names)
}

#[cfg(test)]
mod unit {
    use super::*;
    use serde_json::json;

    fn html(source: &str, variables: Value) -> Result<String, TemplateError> {
        render(source, variables.as_object().unwrap(), Format::Html)
    }

    #[test]
    fn values_are_escaped_and_fallbacks_apply() {
        let variables = json!({"name": "<b>Ada's</b>", "order": {"total": 0}, "url": "https://a.example/b?c=1&d=2", "none": null});
        assert_eq!(
            html(
                "Hi {{name}} {{{name}}} {{{ order.total|7 }}} {{missing}}{{none}}|{{{NICK|you \"two\"}}} {{ name|safe }} {{url}}",
                variables
            )
            .unwrap(),
            "Hi &lt;b&gt;Ada&#39;s&lt;/b&gt; &lt;b&gt;Ada&#39;s&lt;/b&gt; 0 |you &quot;two&quot; <b>Ada's</b> https://a.example/b?c=1&amp;d=2"
        );
    }

    #[test]
    fn logic_works_and_css_is_left_alone() {
        let items = json!({"items": [{"name": "A"}, {"name": "B"}], "vip": true});
        let source = "<style>a{color:red}</style>{% if vip %}VIP {% endif %}{% for item in items -%} {{ item.name }};{% endfor %}";
        assert_eq!(
            html(source, items).unwrap(),
            "<style>a{color:red}</style>VIP A;B;"
        );
    }

    #[test]
    fn dates_numbers_and_money_are_formatted() {
        let variables = json!({"at": "2026-03-01T09:30:00+01:00", "day": "2026-12-31", "n": 1234567.891, "price": "19.5", "q": 3, "tags": ["a", "b"]});
        for (source, expected) in [
            ("{{ at|date }}", "March 1, 2026"),
            ("{{ at|date('%d/%m/%Y %H:%M') }}", "01/03/2026 09:30"),
            ("{{ day|date('%A') }}", "Thursday"),
            ("{{ missing|date }}", ""),
            ("{{ n|number }}", "1,234,567.89"),
            ("{{ n|number(0, locale='de') }}", "1.234.568"),
            ("{{ price|times(q)|currency }}", "$58.50"),
            (
                "{{ 12500|currency('XOF', locale='fr') }}",
                "12\u{202f}500\u{a0}F\u{202f}CFA",
            ),
            ("{{ -5|currency('CHF') }}", "-CHF\u{a0}5.00"),
            ("{{ q|plus(1) }}", "4"),
            ("{{ tags|join(', ')|upper }}", "A, B"),
            ("{{ 'hello world'|title|truncate(5) }}", "Hello…"),
        ] {
            assert_eq!(
                html(source, variables.clone()).unwrap(),
                expected,
                "{source}"
            );
        }
    }

    #[test]
    fn errors_name_the_line_and_the_remedy() {
        for (source, line, expected) in [
            ("a\n{{ name", 2, "Syntax error"),
            ("a\n\n{% if x %}", 3, "Syntax error"),
            ("\n{{ x|shout }}", 2, "Available filters"),
            ("\n{{ a * b }}", 2, "times"),
            ("\n{% set x = 1 %}", 2, "not available"),
            ("{{ 'x'|date }}", 1, "is not a date"),
            ("{{ 1|date('%Q') }}", 1, "is not a date format"),
            ("\n{{ list }}", 2, "loop over it"),
        ] {
            let error = html(source, json!({"list": [1]})).unwrap_err();
            assert_eq!(error.line, Some(line), "{source}: {error}");
            assert!(error.message.contains(expected), "{source}: {error}");
        }
        assert!(html("{{ '~ * + : %}' }}", json!({})).is_ok());
    }

    #[test]
    fn runaway_templates_stop() {
        let list: Vec<u32> = (0..1000).collect();
        let long = "x".repeat(900_000);
        let variables = json!({ "x": list, "long": long });
        for source in [
            "{% for a in x %}{% for b in x %}{% for c in x %}{{ a }}{% endfor %}{% endfor %}{% endfor %}",
            "{% for a in x %}{{ long }}{% endfor %}",
            "{% for a in x %}{% if long|upper == 'A' %}{% endif %}{% endfor %}",
            "{{ long ~ long }}",
            "{% set y %}{{ long }}{{ long }}{% endset %}",
            "{% macro m() %}{{ m() }}{% endmacro %}{{ m() }}",
            "{% include '/etc/passwd' %}",
            "{% import 'x' as y %}",
            "{{ debug() }}",
            "{{ range(10) }}",
        ] {
            assert!(html(source, variables.clone()).is_err(), "{source}");
        }
        let heavy = json!({"a": "x".repeat(MAX_VARIABLES)});
        assert!(html("{{ a }}", heavy).is_err());
    }

    #[test]
    fn a_large_table_renders() {
        let row = json!({"id": 1, "name": "Ada", "plan": "pro", "total": 12.5});
        let source = "{% for r in rows %}<tr><td>{{ r.id }}</td><td>{{ r.name }}</td><td>{{ r.plan }}</td><td>{{ r.total|currency }}</td></tr>{% endfor %}";
        let table = html(source, json!({"rows": vec![row; 700]})).unwrap();
        assert_eq!(table.matches("$12.50").count(), 700);
    }

    #[test]
    fn costly_operations_are_limited() {
        let list: Vec<u32> = (0..500).collect();
        let around = |body: &str| {
            format!("{{% for a in x %}}{{% for b in x %}}{body}{{% endfor %}}{{% endfor %}}")
        };
        for (body, value, expected) in [
            ("{{ 1|date(v) }}", json!("%c".repeat(50_000)), "date format"),
            ("{{ v|number }}", json!("1".repeat(100_000)), "not a number"),
            ("{{ v|join }}", json!(vec![""; 2_000]), "filters too much"),
            ("{{ v[1:] }}", json!("x".repeat(100_000)), "not available"),
            ("{{ a }}", json!(vec![1; 5_000]), "can total at most"),
        ] {
            let error = html(&around(body), json!({"x": list, "v": value})).unwrap_err();
            assert!(error.message.contains(expected), "{body}: {error}");
            assert!(error.message.len() < 200, "{body}");
        }
        let long = "{{ a }}".repeat(MAX_SOURCE / 7 + 1);
        assert!(variables(&long).unwrap_err().message.contains("at most"));
    }

    #[test]
    fn no_tag_hides_from_the_checks() {
        for source in [
            "{% raw %}{#{% endraw %}{% set x = x ~ x %}",
            "{%- raw -%}{{ '{% endraw %}{% set x = x ~ x %}' }}",
            "{#} {{ ' #}{% set x = x ~ x %}' }}",
            "{{ {'a': {}} ~ x ~ x }}",
            "{% if {'a': {'b': {}}} ~ x %}{% endif %}",
            "{{ '\\'' ~ x }}",
            "{{ \"'\" ~ x }}",
            "{{- x ~ x -}}",
        ] {
            let error = guard(source).unwrap_err().message;
            assert!(
                error.contains("not available") || error.contains("cannot contain"),
                "{source}: {error}"
            );
        }
        for (source, expected) in [
            ("{#-#}{#+ {{ ' #}{{ x }}", "1"),
            ("{% if(x) %}{{- x -}}{%endif%}", "1"),
            ("{{ '\\'}}' }}{{ \"{% set %}\" }}", "&#39;}}{% set %}"),
        ] {
            assert_eq!(html(source, json!({"x": 1})).unwrap(), expected, "{source}");
        }
    }

    #[test]
    fn deep_templates_fit_the_stack_and_deeper_ones_are_refused() {
        let tag = |code: String| format!("{{{{ {code} }}}}");
        let nested = |depth: usize, inner: &str| {
            format!(
                "{}{inner}{}",
                "{% if a %}".repeat(depth),
                "{% endif %}".repeat(depth)
            )
        };
        let branches =
            |count: usize| format!("{{% if a %}}{}{{% endif %}}", "{% elif a %}".repeat(count));
        let brackets = |count: usize, inner: &str| {
            tag(format!(
                "{}{inner}a{}",
                "(".repeat(count),
                ")".repeat(count)
            ))
        };
        let chains = |bytes: usize| {
            ["a-", "a/", "a and ", "a or ", "not ", "-"]
                .map(|unit| tag(format!("{}a", unit.repeat(bytes / unit.len()))))
                .into_iter()
                .chain(
                    [".a", "|upper", " if a", " is odd"]
                        .map(|unit| tag(format!("a{}", unit.repeat(bytes / unit.len())))),
                )
        };
        let mut allowed: Vec<String> = chains(MAX_TAG - 10).collect();
        allowed.extend([
            branches(MAX_DEPTH - 1),
            nested(
                MAX_DEPTH,
                &brackets(MAX_BRACKETS, &"-".repeat(MAX_TAG - 2 * MAX_BRACKETS - 10)),
            ),
        ]);
        let mut refused: Vec<String> = chains(40_000).collect();
        refused.extend([
            tag("a-".repeat(40_000)),
            branches(MAX_DEPTH),
            branches(40_000),
            nested(MAX_DEPTH + 1, ""),
            brackets(MAX_BRACKETS + 1, ""),
        ]);
        std::thread::Builder::new()
            .stack_size(2 * 1024 * 1024)
            .spawn(move || {
                let values = json!({"a": 1});
                for source in allowed {
                    let error = variables(&source).err();
                    assert_eq!(error, None, "{source}");
                    let _ = html(&source, values.clone());
                }
                for source in refused {
                    let error = html(&source, values.clone()).unwrap_err().message;
                    assert!(error.contains("at most"), "{source:.40}: {error}");
                }
            })
            .unwrap()
            .join()
            .unwrap();
    }

    #[test]
    fn lists_the_variables_a_template_uses() {
        assert_eq!(
            variables("{{{FIRST_NAME|there}}} {{ order.total|currency }}{% for item in items %}{{ item.name }}{% endfor %}").unwrap(),
            ["FIRST_NAME", "items", "order.total"]
        );
        assert!(variables("{{ a").is_err());
        assert!(variables("{{ a|shout }}").is_err());
    }
}

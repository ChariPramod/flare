use minijinja::{AutoEscape, Environment, UndefinedBehavior};
use regex::{Captures, Regex};
use serde_json::{Map, Value};
use std::{fmt, sync::LazyLock};

const FUEL: u64 = 200_000;
const MAX_OUTPUT: usize = 5 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TemplateError(pub String);

impl fmt::Display for TemplateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for TemplateError {}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Html,
    Text,
}

static TRIPLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\{\{\{\s*([A-Za-z][\w.]*)\s*(?:\|([^{}]*))?\}\}\}").expect("valid pattern")
});

fn translate(source: &str) -> String {
    TRIPLE
        .replace_all(source, |found: &Captures<'_>| {
            let name = &found[1];
            match found.get(2) {
                Some(fallback) => {
                    let fallback = Value::from(fallback.as_str().trim());
                    format!("{{{{ {name} or {fallback} }}}}")
                }
                None => format!("{{{{ {name} }}}}"),
            }
        })
        .into_owned()
}

pub fn render(
    source: &str,
    variables: &Map<String, Value>,
    format: Format,
) -> Result<String, TemplateError> {
    let mut environment = Environment::new();
    environment.set_fuel(Some(FUEL));
    environment.set_undefined_behavior(UndefinedBehavior::Chainable);
    environment.set_auto_escape_callback(move |_| match format {
        Format::Html => AutoEscape::Html,
        Format::Text => AutoEscape::None,
    });
    let output = environment
        .render_str(&translate(source), variables)
        .map_err(|error| TemplateError(error.to_string()))?;
    if output.len() > MAX_OUTPUT {
        return Err(TemplateError("The rendered template is too large.".into()));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn html(source: &str, variables: Value) -> Result<String, TemplateError> {
        render(source, variables.as_object().unwrap(), Format::Html)
    }

    #[test]
    fn values_are_escaped_and_fallbacks_apply() {
        let variables = json!({"name": "<b>Ada</b>", "order": {"total": 12}});
        assert_eq!(
            html(
                "Hi {{name}} {{{name}}} {{ order.total }} {{missing}}|{{{NICK|you \"two\"}}}",
                variables
            )
            .unwrap(),
            "Hi &lt;b&gt;Ada&lt;&#x2f;b&gt; &lt;b&gt;Ada&lt;&#x2f;b&gt; 12 |you &quot;two&quot;"
        );
    }

    #[test]
    fn logic_works_and_runaway_templates_stop() {
        let items = json!({"items": [{"name": "A"}, {"name": "B"}], "vip": true});
        let source =
            "{% if vip %}VIP {% endif %}{% for item in items %}{{ item.name }};{% endfor %}";
        assert_eq!(html(source, items).unwrap(), "VIP A;B;");
        let bomb = "{% for a in x %}{% for b in x %}{% for c in x %}{{ a }}{% endfor %}{% endfor %}{% endfor %}";
        let list: Vec<u32> = (0..1000).collect();
        assert!(html(bomb, json!({ "x": list })).is_err());
    }
}

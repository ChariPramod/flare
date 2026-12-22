use crate::{
    catalogue,
    output::{Output, listing, text},
};
use clap::Args;
use serde_json::{Value, json};

#[derive(Args)]
pub struct Operations {
    #[arg(help = "Words to look for, such as `cancel email`")]
    words: Vec<String>,
}

pub fn run(output: Output, arguments: Operations) {
    let usable = catalogue::all()
        .iter()
        .filter(|operation| operation.takes_key);
    let found = catalogue::search(usable, &arguments.words.join(" "));
    let described: Vec<Value> = found
        .iter()
        .map(|operation| {
            let mut described = operation.describe();
            described["changes_data"] = json!(!operation.reads);
            described
        })
        .collect();
    output.show(&json!({"data": described}), |found| {
        listing(
            found,
            "Nothing matches. Try fewer or simpler words.",
            &["OPERATION", "WHAT IT DOES", "QUERY"],
            |operation| {
                let query = operation["parameters"].as_array().into_iter().flatten();
                let names: Vec<String> = query
                    .filter(|parameter| parameter["in"] == "query")
                    .map(|parameter| text(&parameter["name"]))
                    .collect();
                vec![
                    text(&operation["id"]),
                    text(&operation["summary"]),
                    names.join(", "),
                ]
            },
        )
    });
}

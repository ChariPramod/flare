use crate::model::{Channel, Preferences, Workflow};
use serde::Serialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub const GLOBAL: &str = "global";

pub type Saved = BTreeMap<String, Preferences>;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Choice {
    pub enabled: bool,
    pub source: &'static str,
    pub why: String,
}

pub fn resolve(workflow: &Workflow, saved: &Saved, channel: Channel) -> Choice {
    let mut layers = vec![
        ("code default", Some(&workflow.defaults)),
        ("workflow preference", Some(&workflow.preferences)),
    ];
    if !workflow.critical {
        layers.push(("subscriber global", saved.get(GLOBAL)));
        layers.push(("subscriber workflow", saved.get(&workflow.workflow_id)));
    }
    let (source, enabled) = layers
        .into_iter()
        .rev()
        .find_map(|(source, layer)| Some((source, *layer?.get(&channel)?)))
        .unwrap_or(("system default", true));
    let ignored = if workflow.critical {
        "; critical workflow ignores subscriber preferences"
    } else {
        ""
    };
    Choice {
        enabled,
        source,
        why: format!("{source}{ignored}"),
    }
}

pub fn describe(workflows: &[Workflow], saved: &Saved) -> Value {
    let workflows: Vec<Value> = workflows
        .iter()
        .filter(|workflow| !workflow.critical)
        .map(|workflow| {
            let resolved: Map<String, Value> = Channel::ALL
                .into_iter()
                .map(|channel| {
                    let choice = resolve(workflow, saved, channel);
                    (channel.as_str().to_owned(), json!(choice))
                })
                .collect();
            json!({"workflowId": workflow.workflow_id, "name": workflow.name, "resolved": resolved})
        })
        .collect();
    json!({"global": saved.get(GLOBAL).cloned().unwrap_or_default(), "workflows": workflows})
}

pub fn summary(workflows: &[Workflow], saved: &Saved) -> Value {
    let enabled = |workflow: &Workflow| -> Map<String, Value> {
        Channel::ALL
            .into_iter()
            .filter(|channel| {
                workflow
                    .steps
                    .iter()
                    .any(|step| step.kind.channel() == Some(*channel))
            })
            .map(|channel| {
                let choice = resolve(workflow, saved, channel);
                (channel.as_str().to_owned(), json!(choice.enabled))
            })
            .collect()
    };
    let workflows: Vec<Value> = workflows
        .iter()
        .filter(|workflow| !workflow.critical && workflow.active)
        .map(|workflow| {
            json!({"workflow_id": workflow.workflow_id, "name": workflow.name, "channels": enabled(workflow)})
        })
        .collect();
    json!({
        "object": "inbox_preferences",
        "global": saved.get(GLOBAL).cloned().unwrap_or_default(),
        "workflows": workflows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workflow(critical: bool) -> Workflow {
        serde_json::from_value(
            json!({"workflowId": "welcome", "name": "Welcome", "steps": [], "critical": critical,
            "defaults": {"email": false}, "preferences": {"email": true}}),
        )
        .unwrap()
    }

    #[test]
    fn the_most_specific_layer_wins() {
        let saved: Saved =
            serde_json::from_value(json!({"global": {"email": false}, "welcome": {"email": true}}))
                .unwrap();
        let global: Saved = serde_json::from_value(json!({"global": {"email": false}})).unwrap();
        let email = |critical, saved: &Saved| resolve(&workflow(critical), saved, Channel::Email);
        assert_eq!(email(false, &saved).source, "subscriber workflow");
        assert!(!email(false, &global).enabled);
        let critical = email(true, &global);
        assert!(critical.enabled);
        assert_eq!(critical.source, "workflow preference");
        assert!(critical.why.contains("ignores subscriber"));
        let sms = resolve(&workflow(false), &saved, Channel::Sms);
        assert_eq!((sms.enabled, sms.source), (true, "system default"));
    }
}

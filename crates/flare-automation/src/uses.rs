use flare_delivery::related;
use serde::Deserialize;
use sqlx::{Postgres, QueryBuilder};
use uuid::Uuid;

#[derive(Default, Deserialize)]
pub struct Uses {
    template_id: Option<Uuid>,
    list_id: Option<Uuid>,
    topic_id: Option<Uuid>,
}

impl Uses {
    pub fn push(&self, query: &mut QueryBuilder<Postgres>) {
        for (condition, id) in [
            (related::AUTOMATIONS_OF_TEMPLATE, self.template_id),
            (related::AUTOMATIONS_OF_LIST, self.list_id),
            (related::AUTOMATIONS_OF_TOPIC, self.topic_id),
        ] {
            if let Some(id) = id {
                related::push(query, condition, id);
            }
        }
    }
}

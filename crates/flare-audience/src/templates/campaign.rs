use super::{hidden, usage::Uses};
use flare_core::{Result, db::Tx};
use uuid::Uuid;

pub async fn remove_unused(tx: &mut Tx, campaign: Uuid, template: Uuid) -> Result<()> {
    let left: Vec<(Uuid, String)> = sqlx::query_as(concat!(
        "select id, identifier from email_templates
         where (id = $2 or identifier = 'campaign-' || $1::text) and identifier ~ ",
        hidden!(),
        " and not exists(select 1 from broadcasts where 'campaign-' || broadcasts.id = identifier)
            and not exists(select 1 from messages where messages.template_id = email_templates.id)"
    ))
    .bind(campaign)
    .bind(template)
    .fetch_all(&mut **tx)
    .await?;
    for (id, identifier) in left {
        if !Uses::load(tx, id, &identifier).await?.is_empty() {
            continue;
        }
        for statement in [
            "delete from template_versions where template_id = $1",
            "delete from email_templates where id = $1",
        ] {
            sqlx::query(statement).bind(id).execute(&mut **tx).await?;
        }
    }
    Ok(())
}

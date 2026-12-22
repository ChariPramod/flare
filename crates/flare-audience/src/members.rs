use crate::{search::Search, segments::Segment};
use flare_core::{Result, db::Tx};
use sqlx::QueryBuilder;
use uuid::Uuid;

pub async fn count_members(tx: &mut Tx, segment: Uuid, limit: i64) -> Result<i64> {
    count(tx, &Search::in_segment(segment), limit).await
}

pub async fn count_opted_in(tx: &mut Tx, topic: Uuid, limit: i64) -> Result<i64> {
    count(tx, &Search::in_topic(topic), limit).await
}

async fn count(tx: &mut Tx, search: &Search, limit: i64) -> Result<i64> {
    let mut query = QueryBuilder::new("select count(*) from (select 1 from contacts where ");
    search.push(tx, &mut query).await?;
    query.push(" limit ").push_bind(limit).push(") found");
    Ok(query.build_query_scalar().fetch_one(&mut **tx).await?)
}

pub async fn segments_of(tx: &mut Tx, contact: Uuid) -> Result<Vec<(Uuid, String)>> {
    let segments: Vec<Segment> = sqlx::query_as(
        "select id, name, created_at, definition as filter from audience_segments
         order by created_at desc, id limit 100",
    )
    .fetch_all(&mut **tx)
    .await?;
    if segments.is_empty() {
        return Ok(Vec::new());
    }
    let mut query = QueryBuilder::new("select array[");
    for (index, segment) in segments.iter().enumerate() {
        query.push(if index == 0 {
            "coalesce("
        } else {
            ", coalesce("
        });
        segment.push(&mut query)?;
        query.push(", false)");
    }
    query
        .push("] from contacts where contacts.id = ")
        .push_bind(contact);
    let inside: Vec<bool> = query.build_query_scalar().fetch_one(&mut **tx).await?;
    Ok(segments
        .into_iter()
        .zip(inside)
        .filter(|(_, inside)| *inside)
        .map(|(segment, _)| (segment.id, segment.name))
        .collect())
}

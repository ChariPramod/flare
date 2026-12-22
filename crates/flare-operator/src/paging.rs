use flare_core::{
    ApiError, Result,
    page::{Cursor, Listing, Page},
};
use serde::Serialize;
use uuid::Uuid;

#[derive(Debug, Serialize)]
pub struct Counted<T> {
    #[serde(flatten)]
    pub listing: Listing<T>,
    pub total: usize,
}

fn position<T>(rows: &[T], id: Uuid, name: &str, id_of: impl Fn(&T) -> Uuid) -> Result<usize> {
    rows.iter().position(|row| id_of(row) == id).ok_or_else(|| {
        ApiError::validation(format!("The `{name}` organization is not in this list."))
            .hint("Read the first page again without a cursor.")
    })
}

pub fn window<T>(page: Page, mut rows: Vec<T>, id_of: impl Fn(&T) -> Uuid) -> Result<Counted<T>> {
    let total = rows.len();
    let limit = page.limit as usize;
    let (start, end, has_more) = match page.cursor {
        Cursor::Before(id) => {
            let end = position(&rows, id, "before", id_of)?;
            (end.saturating_sub(limit), end, end > limit)
        }
        Cursor::After(id) => {
            let start = position(&rows, id, "after", id_of)? + 1;
            (start, total.min(start + limit), total > start + limit)
        }
        Cursor::Start => (0, total.min(limit), total > limit),
    };
    rows.truncate(end);
    Ok(Counted {
        listing: Listing {
            object: "list",
            has_more,
            data: rows.split_off(start),
        },
        total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_moves_in_both_directions() {
        let rows: Vec<Uuid> = (0..5).map(Uuid::from_u128).collect();
        let read = |cursor| {
            let page = Page { limit: 2, cursor };
            let found = window(page, rows.clone(), |id| *id).unwrap();
            assert_eq!(found.total, 5);
            let data: Vec<u128> = found.listing.data.iter().map(Uuid::as_u128).collect();
            (data, found.listing.has_more)
        };
        assert_eq!(read(Cursor::Start), (vec![0, 1], true));
        assert_eq!(read(Cursor::After(rows[1])), (vec![2, 3], true));
        assert_eq!(read(Cursor::After(rows[2])), (vec![3, 4], false));
        assert_eq!(read(Cursor::After(rows[4])), (vec![], false));
        assert_eq!(read(Cursor::Before(rows[3])), (vec![1, 2], true));
        assert_eq!(read(Cursor::Before(rows[2])), (vec![0, 1], false));
        assert_eq!(read(Cursor::Before(rows[0])), (vec![], false));
        let page = Page {
            limit: 2,
            cursor: Cursor::After(Uuid::from_u128(9)),
        };
        assert!(window(page, rows.clone(), |id| *id).is_err());
    }
}

//! The shelves an app opens on: what to carry on with, what is new, what is
//! finished and what is wanted. Each is worked out for the signed-in person
//! from two things they sync: positions (`progress`) and what they say
//! about a book (`book_state`).

use std::collections::HashMap;

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::AuthUser,
    db,
    error::{ApiError, ApiResult},
    library::{works_by_ids, WorkOut},
    sync::{StateRow, STATE_COLUMNS},
    AppState,
};

const DEFAULT_SHELF: i64 = 12;
const MAX_SHELF: i64 = 200;

/// A position in one edition of a work.
#[derive(Serialize, Clone, Debug, sqlx::FromRow)]
pub struct Position {
    #[serde(skip)]
    pub work_id: String,
    pub edition_id: String,
    /// `epub`, `pdf` or `audio`.
    pub kind: String,
    pub percent: f64,
    pub finished: bool,
    pub updated_at: i64,
}

/// Where a book stands for one person.
#[derive(Debug, Clone, PartialEq)]
pub struct Standing {
    /// `want`, `reading`, `finished`, `dropped`, or `None`: untouched.
    pub status: Option<&'static str>,
    /// When it came to stand there: the time of the position or of the
    /// statement that decided it.
    pub at: i64,
}

/// The one rule for which shelf a book is on.
///
/// What the person said stands, except that reading moves a book forward:
/// a book they want becomes one they are reading once they open it, and a
/// book they are reading (or dropped, or want) becomes finished once they
/// reach the end. Nothing but their own word moves a book back: opening a
/// finished book again leaves it finished.
///
/// `said` is (status, updated_at, finished_at) from the state row;
/// `positions` are the person's positions in the work's editions.
pub fn standing(
    said: Option<(Option<&str>, i64, Option<i64>)>,
    positions: &[Position],
) -> Standing {
    // The newest position speaks for the work.
    let latest = positions.iter().max_by_key(|p| p.updated_at);
    let read = latest.map(|p| {
        let status = if p.finished {
            Some("finished")
        } else if p.percent > 0.0 {
            Some("reading")
        } else {
            None
        };
        (status, p.updated_at)
    });
    let Some((Some(status), said_at, finished_at)) = said else {
        // Nothing said (or a rating only): the reading decides.
        return match read {
            Some((status, at)) => Standing { status, at },
            None => Standing {
                status: None,
                at: 0,
            },
        };
    };
    let explicit = |status: &'static str| Standing {
        status: Some(status),
        at: if status == "finished" {
            finished_at.unwrap_or(said_at)
        } else {
            said_at
        },
    };
    match (status, read) {
        ("finished", _) => explicit("finished"),
        (_, Some((Some("finished"), at))) if at > said_at => Standing {
            status: Some("finished"),
            at,
        },
        ("reading", Some((_, at))) => Standing {
            status: Some("reading"),
            // Sorted by when it was last read, not when it was shelved.
            at: at.max(said_at),
        },
        ("reading", None) => explicit("reading"),
        ("want", Some((Some("reading"), at))) | ("dropped", Some((Some("reading"), at)))
            if at > said_at =>
        {
            Standing {
                status: Some("reading"),
                at,
            }
        }
        ("want", _) => explicit("want"),
        ("dropped", _) => explicit("dropped"),
        _ => Standing {
            status: None,
            at: 0,
        },
    }
}

/// The one rule for "next in series".
///
/// `books` are one series in reading order, each with where it stands for
/// the person and since when. The next book is the first one after the last
/// finished book that they have not started: untouched, or wanted. Dropped
/// books are passed over. If a later book is already being read there is
/// nothing to offer, because that book is on "continue". Returns the
/// book's place in `books` and when the book before it was finished.
pub fn next_in_series(books: &[Standing]) -> Option<(usize, i64)> {
    let last = books.iter().rposition(|b| b.status == Some("finished"))?;
    let finished_at = books[last].at;
    for (offset, book) in books[last + 1..].iter().enumerate() {
        match book.status {
            None | Some("want") => return Some((last + 1 + offset, finished_at)),
            Some("dropped") => continue,
            _ => return None,
        }
    }
    None
}

#[derive(Serialize)]
pub struct ShelfItem {
    pub work: WorkOut,
    /// Where the book stands: `want`, `reading`, `finished`, `dropped` or
    /// `null`.
    pub status: Option<&'static str>,
    /// 0.5 to 5, or `null`.
    pub rating: Option<f64>,
    /// When it came to stand there (last read, finished, or shelved); for
    /// `recently_added`, when it was added.
    pub at: i64,
    /// The person's positions in this work's editions, newest first. The
    /// first is the one to offer as "Continue".
    pub progress: Vec<Position>,
}

#[derive(Serialize)]
pub struct Shelf {
    pub items: Vec<ShelfItem>,
    /// How many the whole shelf holds.
    pub total: i64,
}

/// How many books the person has finished since a moment.
pub(crate) async fn finished_since(
    state: &AppState,
    user: &AuthUser,
    since: i64,
) -> sqlx::Result<i64> {
    let finished = Person::load(state, user).await?.standing_at("finished");
    Ok(finished.iter().filter(|(_, at)| *at >= since).count() as i64)
}

struct Person {
    positions: HashMap<String, Vec<Position>>,
    states: HashMap<String, StateRow>,
}

impl Person {
    async fn load(state: &AppState, user: &AuthUser) -> sqlx::Result<Self> {
        let rows: Vec<Position> = sqlx::query_as(
            "SELECT e.work_id, p.edition_id, e.kind, p.percent, p.finished, p.updated_at
             FROM progress p JOIN edition e ON e.id = p.edition_id
             WHERE p.user_id = ? AND e.missing_since IS NULL
             ORDER BY p.updated_at DESC",
        )
        .bind(&user.user_id)
        .fetch_all(&state.db)
        .await?;
        let mut positions: HashMap<String, Vec<Position>> = HashMap::new();
        for row in rows {
            positions.entry(row.work_id.clone()).or_default().push(row);
        }
        let rows: Vec<StateRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT {STATE_COLUMNS} FROM book_state WHERE user_id = ?"
        )))
        .bind(&user.user_id)
        .fetch_all(&state.db)
        .await?;
        let states = rows.into_iter().map(|r| (r.work_id.clone(), r)).collect();
        Ok(Self { positions, states })
    }

    fn standing(&self, work_id: &str) -> Standing {
        let said = self
            .states
            .get(work_id)
            .map(|s| (s.status.as_deref(), s.updated_at, s.finished_at));
        let none = Vec::new();
        standing(said, self.positions.get(work_id).unwrap_or(&none))
    }

    fn item(&self, work: WorkOut, at: Option<i64>) -> ShelfItem {
        let standing = self.standing(&work.id);
        ShelfItem {
            status: standing.status,
            rating: self
                .states
                .get(&work.id)
                .and_then(|s| s.rating)
                .map(|halves| halves as f64 / 2.0),
            at: at.unwrap_or(standing.at),
            progress: self.positions.get(&work.id).cloned().unwrap_or_default(),
            work,
        }
    }

    /// The works standing at `status`, most recent first.
    fn standing_at(&self, status: &str) -> Vec<(String, i64)> {
        let mut works: Vec<(String, i64)> = self
            .positions
            .keys()
            .chain(
                self.states
                    .keys()
                    .filter(|id| !self.positions.contains_key(*id)),
            )
            .filter_map(|id| {
                let s = self.standing(id);
                (s.status == Some(status)).then(|| (id.clone(), s.at))
            })
            .collect();
        works.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        works
    }
}

const SHELVES: [&str; 6] = [
    "continue",
    "next_in_series",
    "recently_added",
    "finished",
    "want",
    "dropped",
];

/// The next book of every series the person has finished a book of, the
/// most recently finished series first.
async fn series_shelf(
    state: &AppState,
    person: &Person,
    limit: i64,
    offset: i64,
) -> ApiResult<Shelf> {
    let finished: Vec<String> = person
        .standing_at("finished")
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    if finished.is_empty() {
        return Ok(Shelf {
            items: Vec::new(),
            total: 0,
        });
    }
    // Every book of the series those finished books belong to, in order.
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT w.id, LOWER(w.series) FROM work w
         WHERE w.series IS NOT NULL
           AND EXISTS (SELECT 1 FROM edition e
                       WHERE e.work_id = w.id AND e.missing_since IS NULL)
           AND LOWER(w.series) IN (
               SELECT LOWER(f.series) FROM work f
               WHERE f.series IS NOT NULL
                 AND f.id IN (SELECT value FROM json_each(?)))
         ORDER BY LOWER(w.series), w.series_index IS NULL, w.series_index, w.sort_title, w.id",
    )
    .bind(serde_json::to_string(&finished).unwrap_or_else(|_| "[]".into()))
    .fetch_all(&state.db)
    .await?;
    let mut next: Vec<(String, i64)> = Vec::new();
    for series in rows.chunk_by(|a, b| a.1 == b.1) {
        let standings: Vec<Standing> = series.iter().map(|(id, _)| person.standing(id)).collect();
        if let Some((place, at)) = next_in_series(&standings) {
            next.push((series[place].0.clone(), at));
        }
    }
    next.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let total = next.len() as i64;
    let page: Vec<(String, i64)> = next
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .collect();
    let at: HashMap<String, i64> = page.iter().cloned().collect();
    let ids: Vec<String> = page.into_iter().map(|p| p.0).collect();
    let items = works_by_ids(state, &ids)
        .await?
        .into_iter()
        .map(|w| {
            let at = at.get(&w.id).copied();
            person.item(w, at)
        })
        .collect();
    Ok(Shelf { items, total })
}

async fn shelf(
    state: &AppState,
    person: &Person,
    name: &str,
    limit: i64,
    offset: i64,
) -> ApiResult<Shelf> {
    if name == "next_in_series" {
        return series_shelf(state, person, limit, offset).await;
    }
    if name == "recently_added" {
        const PRESENT: &str =
            "EXISTS (SELECT 1 FROM edition e WHERE e.work_id = w.id AND e.missing_since IS NULL)";
        let (total,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*) FROM work w WHERE {PRESENT}"
        )))
        .fetch_one(&state.db)
        .await?;
        let rows: Vec<(String, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT w.id, w.created_at FROM work w WHERE {PRESENT}
             ORDER BY w.created_at DESC, w.id LIMIT ? OFFSET ?"
        )))
        .bind(limit)
        .bind(offset)
        .fetch_all(&state.db)
        .await?;
        let added: HashMap<String, i64> = rows.iter().cloned().collect();
        let ids: Vec<String> = rows.into_iter().map(|r| r.0).collect();
        let items = works_by_ids(state, &ids)
            .await?
            .into_iter()
            .map(|w| {
                let at = added.get(&w.id).copied();
                person.item(w, at)
            })
            .collect();
        return Ok(Shelf { items, total });
    }
    let status = match name {
        "continue" => "reading",
        "finished" | "want" | "dropped" => name,
        _ => return Err(ApiError::NotFound),
    };
    // A person has touched far fewer books than the library holds, so all
    // of theirs are loaded and the page is cut here. Works that have left
    // the library drop out when their details are fetched.
    let standing = person.standing_at(status);
    let ids: Vec<String> = standing.iter().map(|(id, _)| id.clone()).collect();
    let works = works_by_ids(state, &ids).await?;
    let total = works.len() as i64;
    let items = works
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|w| person.item(w, None))
        .collect();
    Ok(Shelf { items, total })
}

#[derive(Deserialize)]
struct ShelfQuery {
    limit: Option<i64>,
    #[serde(default)]
    offset: i64,
}

impl ShelfQuery {
    fn window(&self) -> (i64, i64) {
        (
            self.limit.unwrap_or(DEFAULT_SHELF).clamp(1, MAX_SHELF),
            self.offset.max(0),
        )
    }
}

#[derive(Serialize)]
struct HomeOut {
    /// Books being read or listened to, the most recently touched first.
    #[serde(rename = "continue")]
    continue_: Shelf,
    /// The next book of each series a book was finished in. For these,
    /// `at` is when the book before was finished.
    next_in_series: Shelf,
    recently_added: Shelf,
    finished: Shelf,
    want: Shelf,
    library_version: i64,
}

/// The first few of every shelf, in one answer.
async fn home(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<ShelfQuery>,
) -> ApiResult<Json<HomeOut>> {
    let (limit, _) = q.window();
    let person = Person::load(&state, &user).await?;
    Ok(Json(HomeOut {
        continue_: shelf(&state, &person, "continue", limit, 0).await?,
        next_in_series: shelf(&state, &person, "next_in_series", limit, 0).await?,
        recently_added: shelf(&state, &person, "recently_added", limit, 0).await?,
        finished: shelf(&state, &person, "finished", limit, 0).await?,
        want: shelf(&state, &person, "want", limit, 0).await?,
        library_version: db::meta_get_i64(&state.db, "library_version").await?,
    }))
}

/// One shelf, a page at a time.
async fn one_shelf(
    State(state): State<AppState>,
    user: AuthUser,
    Path(name): Path<String>,
    Query(q): Query<ShelfQuery>,
) -> ApiResult<Json<Shelf>> {
    if !SHELVES.contains(&name.as_str()) {
        return Err(ApiError::NotFound);
    }
    let (limit, offset) = q.window();
    let person = Person::load(&state, &user).await?;
    Ok(Json(shelf(&state, &person, &name, limit, offset).await?))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/home", get(home))
        .route("/shelves/{name}", get(one_shelf))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(percent: f64, finished: bool, updated_at: i64) -> Position {
        Position {
            work_id: "w".into(),
            edition_id: "e".into(),
            kind: "epub".into(),
            percent,
            finished,
            updated_at,
        }
    }

    fn status(
        said: Option<(Option<&str>, i64, Option<i64>)>,
        positions: &[Position],
    ) -> Option<&'static str> {
        standing(said, positions).status
    }

    #[test]
    fn reading_decides_when_nothing_was_said() {
        assert_eq!(status(None, &[]), None);
        assert_eq!(status(None, &[at(0.0, false, 10)]), None);
        assert_eq!(status(None, &[at(0.2, false, 10)]), Some("reading"));
        assert_eq!(status(None, &[at(1.0, true, 10)]), Some("finished"));
        // The newest position speaks: finished as an ebook, begun again as audio.
        assert_eq!(
            status(None, &[at(1.0, true, 10), at(0.1, false, 20)]),
            Some("reading")
        );
        // A rating alone says nothing about the shelf.
        assert_eq!(
            status(Some((None, 50, None)), &[at(0.2, false, 10)]),
            Some("reading")
        );
    }

    #[test]
    fn reading_moves_a_book_forward_only() {
        // Wanted, then opened.
        assert_eq!(status(Some((Some("want"), 10, None)), &[]), Some("want"));
        assert_eq!(
            status(Some((Some("want"), 10, None)), &[at(0.1, false, 20)]),
            Some("reading")
        );
        // Put back on the wish list after trying it.
        assert_eq!(
            status(Some((Some("want"), 30, None)), &[at(0.1, false, 20)]),
            Some("want")
        );
        // Read to the end.
        assert_eq!(
            status(Some((Some("reading"), 10, None)), &[at(1.0, true, 20)]),
            Some("finished")
        );
        assert_eq!(
            status(Some((Some("want"), 10, None)), &[at(1.0, true, 20)]),
            Some("finished")
        );
        // Marked as being read again after finishing: their word stands.
        assert_eq!(
            status(Some((Some("reading"), 30, None)), &[at(1.0, true, 20)]),
            Some("reading")
        );
        // Finished by their word; opening it again does not undo that.
        assert_eq!(
            status(Some((Some("finished"), 10, None)), &[at(0.3, false, 20)]),
            Some("finished")
        );
        // Dropped stays dropped until it is picked up again.
        assert_eq!(
            status(Some((Some("dropped"), 30, None)), &[at(0.3, false, 20)]),
            Some("dropped")
        );
        assert_eq!(
            status(Some((Some("dropped"), 10, None)), &[at(0.3, false, 20)]),
            Some("reading")
        );
    }

    #[test]
    fn the_time_is_when_it_came_to_stand_there() {
        assert_eq!(standing(Some((Some("finished"), 50, Some(40))), &[]).at, 40);
        assert_eq!(standing(Some((Some("finished"), 50, None)), &[]).at, 50);
        assert_eq!(
            standing(Some((Some("reading"), 10, None)), &[at(0.3, false, 99)]).at,
            99
        );
        assert_eq!(standing(None, &[at(1.0, true, 77)]).at, 77);
    }

    #[test]
    fn the_next_book_follows_the_last_finished_one() {
        let book = |status: Option<&'static str>, at: i64| Standing { status, at };
        let done = Some("finished");
        // Nothing finished: nothing to offer.
        assert_eq!(
            next_in_series(&[book(None, 0), book(Some("want"), 5)]),
            None
        );
        // The book after the one finished, with the time it was finished.
        assert_eq!(
            next_in_series(&[book(done, 10), book(None, 0), book(None, 0)]),
            Some((1, 10))
        );
        // Read out of order: carry on after the furthest finished book.
        assert_eq!(
            next_in_series(&[book(None, 0), book(done, 10), book(done, 20), book(None, 0)]),
            Some((3, 20))
        );
        // A wanted book is still to be read; a dropped one is passed over.
        assert_eq!(
            next_in_series(&[
                book(done, 10),
                book(Some("dropped"), 11),
                book(Some("want"), 3)
            ]),
            Some((2, 10))
        );
        // Already reading the next one: it is on "continue" instead.
        assert_eq!(
            next_in_series(&[book(done, 10), book(Some("reading"), 12), book(None, 0)]),
            None
        );
        // The whole series is read.
        assert_eq!(next_in_series(&[book(done, 10), book(done, 20)]), None);
    }
}

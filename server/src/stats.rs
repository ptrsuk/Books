//! Reading stats: how long was read and listened, by day and by book.
//!
//! The facts are the reading sessions the apps push through sync
//! (`sync::SessionIn`); everything here is a sum over them, worked out when
//! asked, so the figures on every device agree as soon as it has synced.

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    now_ms, stamp, AppState,
};

const DAY_MS: i64 = 86_400_000;
/// Days shown when no range is asked for.
const DEFAULT_DAYS: i64 = 30;

/// A calendar date as days since 1970-01-01, or `None` if it is not a date
/// written `2026-12-15`.
pub fn day_number(day: &str) -> Option<i64> {
    let bytes = day.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let digits = |range: std::ops::Range<usize>| -> Option<i64> {
        let part = &day[range];
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())
            .flatten()
    };
    let (year, month, date) = (digits(0..4)?, digits(5..7)?, digits(8..10)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&date) {
        return None;
    }
    // Howard Hinnant's days_from_civil.
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = (month + 9) % 12;
    let doy = (153 * mp + 2) / 5 + date - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let number = era * 146_097 + doe - 719_468;
    // 31 February has a number too, but not one that reads back the same.
    (day_name(number) == day).then_some(number)
}

/// The date of a day number, `2026-12-15`.
pub fn day_name(number: i64) -> String {
    stamp(number * DAY_MS, false)
}

#[derive(Serialize, Debug, Default, PartialEq)]
pub struct Streak {
    /// Days in a row with any reading or listening, up to today. A streak
    /// is still alive when today has nothing yet but yesterday had.
    pub current: i64,
    pub longest: i64,
    /// The last day with any reading or listening.
    pub last_day: Option<String>,
}

/// Streaks from the days with activity, in ascending order.
pub fn streak(days: &[i64], today: i64) -> Streak {
    let mut longest = 0;
    let mut run = 0;
    let mut previous: Option<i64> = None;
    for &day in days {
        run = match previous {
            Some(p) if day == p + 1 => run + 1,
            Some(p) if day == p => run,
            _ => 1,
        };
        longest = longest.max(run);
        previous = Some(day);
    }
    // `run` now belongs to the last active day.
    let current = match previous {
        // Later than today happens too: another device may already be
        // in tomorrow.
        Some(last) if last >= today - 1 => run,
        _ => 0,
    };
    Streak {
        current,
        longest,
        last_day: previous.map(day_name),
    }
}

#[derive(Deserialize)]
struct StatsQuery {
    /// First day, `2026-11-16`. Default: 30 days ending at `to`.
    from: Option<String>,
    /// Last day. Default: `today`.
    to: Option<String>,
    /// The reader's own date now, for streaks. Default: the date in UTC.
    today: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct DayOut {
    day: String,
    read_ms: i64,
    listen_ms: i64,
}

#[derive(Serialize, sqlx::FromRow)]
struct BookOut {
    /// `null` for books that have left the library.
    work_id: Option<String>,
    title: Option<String>,
    read_ms: i64,
    listen_ms: i64,
    /// When the last session in the range began.
    last_at: i64,
}

#[derive(Serialize, sqlx::FromRow, Default)]
struct Totals {
    read_ms: i64,
    listen_ms: i64,
    sessions: i64,
    /// Days with any reading or listening.
    days: i64,
}

#[derive(Serialize)]
struct StatsOut {
    from: String,
    to: String,
    total: Totals,
    /// Days with any reading or listening, oldest first; quiet days are
    /// left out.
    days: Vec<DayOut>,
    /// Books read or listened to in the range, the most time first.
    books: Vec<BookOut>,
    /// Over all time, not only the range.
    streak: Streak,
}

const SUMS: &str =
    "COALESCE(SUM(CASE WHEN s.kind = 'read' THEN s.duration_ms ELSE 0 END), 0) AS read_ms, \
     COALESCE(SUM(CASE WHEN s.kind = 'listen' THEN s.duration_ms ELSE 0 END), 0) AS listen_ms";

fn date_param(name: &str, value: Option<&str>) -> ApiResult<Option<i64>> {
    match value {
        None => Ok(None),
        Some(text) => day_number(text)
            .map(Some)
            .ok_or_else(|| ApiError::bad_request(format!("{name} must be a date like 2026-12-15"))),
    }
}

async fn stats(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<StatsQuery>,
) -> ApiResult<Json<StatsOut>> {
    let today = date_param("today", q.today.as_deref())?.unwrap_or(now_ms().div_euclid(DAY_MS));
    let to = date_param("to", q.to.as_deref())?.unwrap_or(today);
    let from = date_param("from", q.from.as_deref())?.unwrap_or(to - (DEFAULT_DAYS - 1));
    if from > to {
        return Err(ApiError::bad_request("from must not be after to"));
    }
    let (from, to) = (day_name(from), day_name(to));

    let days: Vec<DayOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT s.day, {SUMS} FROM reading_session s
         WHERE s.user_id = ?1 AND s.deleted = 0 AND s.day >= ?2 AND s.day <= ?3
         GROUP BY s.day HAVING SUM(s.duration_ms) > 0 ORDER BY s.day"
    )))
    .bind(&user.user_id)
    .bind(&from)
    .bind(&to)
    .fetch_all(&state.db)
    .await?;

    let books: Vec<BookOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT w.id AS work_id, w.title, {SUMS}, MAX(s.started_at) AS last_at
         FROM reading_session s
         LEFT JOIN edition e ON e.id = s.edition_id
         LEFT JOIN work w ON w.id = e.work_id
         WHERE s.user_id = ?1 AND s.deleted = 0 AND s.day >= ?2 AND s.day <= ?3
         GROUP BY w.id HAVING SUM(s.duration_ms) > 0
         ORDER BY SUM(s.duration_ms) DESC, last_at DESC"
    )))
    .bind(&user.user_id)
    .bind(&from)
    .bind(&to)
    .fetch_all(&state.db)
    .await?;

    let (sessions,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM reading_session
         WHERE user_id = ?1 AND deleted = 0 AND duration_ms > 0 AND day >= ?2 AND day <= ?3",
    )
    .bind(&user.user_id)
    .bind(&from)
    .bind(&to)
    .fetch_one(&state.db)
    .await?;
    let total = Totals {
        read_ms: days.iter().map(|d| d.read_ms).sum(),
        listen_ms: days.iter().map(|d| d.listen_ms).sum(),
        sessions,
        days: days.len() as i64,
    };

    let active: Vec<(String,)> = sqlx::query_as(
        "SELECT day FROM reading_session WHERE user_id = ? AND deleted = 0
         GROUP BY day HAVING SUM(duration_ms) > 0 ORDER BY day",
    )
    .bind(&user.user_id)
    .fetch_all(&state.db)
    .await?;
    let active: Vec<i64> = active.iter().filter_map(|(d,)| day_number(d)).collect();

    Ok(Json(StatsOut {
        from,
        to,
        total,
        days,
        books,
        streak: streak(&active, today),
    }))
}

#[derive(Serialize, sqlx::FromRow)]
struct EditionTime {
    edition_id: String,
    /// `epub`, `pdf` or `audio`.
    kind: String,
    read_ms: i64,
    listen_ms: i64,
}

#[derive(Serialize)]
struct WorkStats {
    work_id: String,
    read_ms: i64,
    listen_ms: i64,
    sessions: i64,
    /// When the first and the last session began; `null` when there is none.
    first_at: Option<i64>,
    last_at: Option<i64>,
    /// Days with time on this book, oldest first.
    days: Vec<DayOut>,
    editions: Vec<EditionTime>,
}

/// All the time spent on one book, over all its editions.
async fn work_stats(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<Json<WorkStats>> {
    let known: Option<(String,)> = sqlx::query_as("SELECT id FROM work WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?;
    if known.is_none() {
        return Err(ApiError::NotFound);
    }
    const OF_WORK: &str = "FROM reading_session s JOIN edition e ON e.id = s.edition_id
         WHERE s.user_id = ?1 AND s.deleted = 0 AND s.duration_ms > 0 AND e.work_id = ?2";
    let days: Vec<DayOut> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT s.day, {SUMS} {OF_WORK} GROUP BY s.day ORDER BY s.day"
    )))
    .bind(&user.user_id)
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    let editions: Vec<EditionTime> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT e.id AS edition_id, e.kind, {SUMS} {OF_WORK} GROUP BY e.id ORDER BY e.kind, e.id"
    )))
    .bind(&user.user_id)
    .bind(&id)
    .fetch_all(&state.db)
    .await?;
    let (sessions, first_at, last_at): (i64, Option<i64>, Option<i64>) =
        sqlx::query_as(sqlx::AssertSqlSafe(format!(
            "SELECT COUNT(*), MIN(s.started_at), MAX(s.started_at) {OF_WORK}"
        )))
        .bind(&user.user_id)
        .bind(&id)
        .fetch_one(&state.db)
        .await?;
    Ok(Json(WorkStats {
        work_id: id,
        read_ms: days.iter().map(|d| d.read_ms).sum(),
        listen_ms: days.iter().map(|d| d.listen_ms).sum(),
        sessions,
        first_at,
        last_at,
        days,
        editions,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/stats", get(stats))
        .route("/works/{id}/stats", get(work_stats))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_and_day_numbers_agree() {
        assert_eq!(day_number("1970-01-01"), Some(0));
        assert_eq!(day_number("2026-12-15"), Some(20_802));
        assert_eq!(day_name(20_802), "2026-12-15");
        assert_eq!(day_number("2024-02-29"), Some(19_782));
        for number in [-800, -1, 0, 58, 59, 60, 365, 11_016, 19_782, 20_802, 47_482] {
            assert_eq!(day_number(&day_name(number)), Some(number));
        }
        for wrong in [
            "",
            "2026-12-1",
            "2026-13-01",
            "2026-02-30",
            "2025-02-29",
            "2026-00-10",
            "2026-01-00",
            "2026/12/15",
            "20261215--",
            "2026-12-15T",
            "٢٠٢٦-١٢-١٥",
            "+026-12-15",
        ] {
            assert_eq!(day_number(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn streaks_count_days_in_a_row() {
        let none = streak(&[], 100);
        assert_eq!(none, Streak::default());
        // Read today and the two days before; a longer run earlier.
        let s = streak(&[80, 81, 82, 83, 84, 90, 98, 99, 100], 100);
        assert_eq!((s.current, s.longest), (3, 5));
        assert_eq!(s.last_day, Some(day_name(100)));
        // Nothing yet today: yesterday's streak is still alive.
        assert_eq!(streak(&[98, 99], 100).current, 2);
        // A day missed: it is over.
        let s = streak(&[97, 98], 100);
        assert_eq!((s.current, s.longest), (0, 2));
        // A device already in tomorrow does not end the streak.
        assert_eq!(streak(&[99, 100, 101], 100).current, 3);
    }
}

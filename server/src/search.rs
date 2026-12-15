//! Search over the whole library: title, authors, series, narrators and
//! description. The index is an FTS5 table that triggers keep in step with
//! the library (migration 0014), so a search is one indexed lookup however
//! many books there are.

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::AuthUser,
    db,
    error::{ApiError, ApiResult},
    library::{works_by_ids, WorkOut},
    AppState,
};

const DEFAULT_LIMIT: i64 = 30;
const MAX_LIMIT: i64 = 200;
const MAX_TERMS: usize = 12;
const MAX_TERM_CHARS: usize = 48;

/// The columns of the index, in order, as the API names them.
const FIELDS: [&str; 5] = ["title", "authors", "series", "narrators", "description"];

/// What a person typed, as an FTS5 query: every word must be there, and
/// each may be the beginning of a longer word, so "mob dic" finds
/// "Moby-Dick" while it is still being typed. `None` when there is nothing
/// to look for. Only letters and digits survive, so nothing typed can be
/// read as query syntax.
pub fn match_query(typed: &str) -> Option<String> {
    let terms: Vec<String> = typed
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .take(MAX_TERMS)
        .map(|t| {
            let term: String = t.chars().take(MAX_TERM_CHARS).collect();
            format!("\"{}\"*", term.to_lowercase())
        })
        .collect();
    (!terms.is_empty()).then(|| terms.join(" "))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
    /// Only works that have an edition of this kind.
    kind: Option<String>,
    limit: Option<i64>,
    #[serde(default)]
    offset: i64,
}

#[derive(Serialize)]
struct Hit {
    work: WorkOut,
    /// Which of `title`, `authors`, `series`, `narrators`, `description`
    /// hold the words.
    matched: Vec<&'static str>,
    /// When the description matched: the passage, for showing under the
    /// title.
    #[serde(skip_serializing_if = "Option::is_none")]
    snippet: Option<String>,
}

#[derive(Serialize)]
struct SearchOut {
    results: Vec<Hit>,
    total: i64,
    library_version: i64,
}

#[derive(sqlx::FromRow)]
struct HitRow {
    work_id: String,
    marks: String,
    snippet: Option<String>,
}

async fn search(
    State(state): State<AppState>,
    _user: AuthUser,
    Query(q): Query<SearchQuery>,
) -> ApiResult<Json<SearchOut>> {
    if let Some(kind) = &q.kind {
        if !["epub", "pdf", "audio"].contains(&kind.as_str()) {
            return Err(ApiError::bad_request("kind must be epub, pdf or audio"));
        }
    }
    let library_version = db::meta_get_i64(&state.db, "library_version").await?;
    let Some(query) = q.q.as_deref().and_then(match_query) else {
        return Ok(Json(SearchOut {
            results: Vec::new(),
            total: 0,
            library_version,
        }));
    };
    const FROM: &str = "FROM work_search JOIN search_row r ON r.id = work_search.rowid
         WHERE work_search MATCH ?1
           AND EXISTS (SELECT 1 FROM edition e WHERE e.work_id = r.work_id
                       AND e.missing_since IS NULL AND (?2 IS NULL OR e.kind = ?2))";
    let (total,): (i64,) = sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) {FROM}")))
        .bind(&query)
        .bind(&q.kind)
        .fetch_one(&state.db)
        .await?;
    // A match in the title counts for most, one in the description least.
    // `marks` says which columns matched: each is 1 where highlighting
    // changed the text.
    let rows: Vec<HitRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT r.work_id,
                (highlight(work_search, 0, char(1), '') IS NOT title)
             || (highlight(work_search, 1, char(1), '') IS NOT authors)
             || (highlight(work_search, 2, char(1), '') IS NOT series)
             || (highlight(work_search, 3, char(1), '') IS NOT narrators)
             || (highlight(work_search, 4, char(1), '') IS NOT description) AS marks,
                snippet(work_search, 4, '', '', '…', 24) AS snippet
         {FROM}
         ORDER BY bm25(work_search, 10.0, 6.0, 4.0, 3.0, 1.0), r.work_id
         LIMIT ?3 OFFSET ?4"
    )))
    .bind(&query)
    .bind(&q.kind)
    .bind(q.limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT))
    .bind(q.offset.max(0))
    .fetch_all(&state.db)
    .await?;

    let ids: Vec<String> = rows.iter().map(|r| r.work_id.clone()).collect();
    let works = works_by_ids(&state, &ids).await?;
    let mut rows = rows.into_iter();
    let mut results = Vec::with_capacity(works.len());
    for work in works {
        // Both lists are in the same order; a row whose work has just
        // vanished is passed over.
        let Some(row) = rows.by_ref().find(|r| r.work_id == work.id) else {
            break;
        };
        let matched: Vec<&'static str> = FIELDS
            .iter()
            .zip(row.marks.chars())
            .filter_map(|(field, mark)| (mark == '1').then_some(*field))
            .collect();
        let snippet = row
            .snippet
            .filter(|_| matched.contains(&"description"))
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "));
        results.push(Hit {
            work,
            matched,
            snippet,
        });
    }
    Ok(Json(SearchOut {
        results,
        total,
        library_version,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/search", get(search))
}

#[cfg(test)]
mod tests {
    use super::match_query;

    #[test]
    fn typed_text_becomes_a_safe_query() {
        assert_eq!(
            match_query("Moby-Dick").as_deref(),
            Some("\"moby\"* \"dick\"*")
        );
        assert_eq!(
            match_query("  le guin ").as_deref(),
            Some("\"le\"* \"guin\"*")
        );
        assert_eq!(
            match_query("\"x\" OR NEAR( * ^ :").as_deref(),
            Some("\"x\"* \"or\"* \"near\"*")
        );
        assert_eq!(
            match_query("Émile Zola 1885").as_deref(),
            Some("\"émile\"* \"zola\"* \"1885\"*")
        );
        assert_eq!(match_query(" -- "), None);
        assert_eq!(match_query(""), None);
        assert_eq!(
            match_query(&"a ".repeat(100)).unwrap().matches('*').count(),
            12
        );
    }
}

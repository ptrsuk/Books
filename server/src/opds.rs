//! An optional OPDS 1.2 catalogue under `/opds`, so e-readers and reading
//! apps that speak OPDS (KOReader, Thorium, Moon+ Reader, Marvin and others)
//! can browse the library and download ebooks. Off unless
//! `OPDS_ENABLED=true`.
//!
//! OPDS clients sign in with HTTP Basic, so every request carries the user's
//! name and password; serve this over HTTPS outside a home network. The
//! catalogue is read-only and lists EPUB and PDF editions; audiobooks are
//! left to the apps.

use axum::{
    extract::{FromRequestParts, Path, Query, Request, State},
    http::{header, request::Parts, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde::Deserialize;

use crate::{auth, comics, covers, error::ApiError, library, AppState};

const PAGE: i64 = 50;
const NAVIGATION: &str = "application/atom+xml;profile=opds-catalog;kind=navigation";
const ACQUISITION: &str = "application/atom+xml;profile=opds-catalog;kind=acquisition";
/// Works that have an ebook on disk; only those can be offered here.
const HAS_EBOOK: &str = "EXISTS (SELECT 1 FROM edition e WHERE e.work_id = w.id
                                 AND e.missing_since IS NULL AND e.kind IN ('epub', 'pdf'))";

// --------------------------------------------------------------------- auth

/// A caller who sent a valid user name and password. Anyone else gets a
/// `401` that makes the client ask for them.
struct OpdsUser;

impl FromRequestParts<AppState> for OpdsUser {
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Response> {
        match auth::basic_user(parts, state).await {
            Ok(_) => Ok(Self),
            Err(ApiError::Unauthorized | ApiError::BadCredentials) => Err((
                StatusCode::UNAUTHORIZED,
                [(
                    header::WWW_AUTHENTICATE,
                    HeaderValue::from_static("Basic realm=\"Earmark\", charset=\"UTF-8\""),
                )],
                "Sign in with your Earmark user name and password.",
            )
                .into_response()),
            Err(other) => Err(other.into_response()),
        }
    }
}

// ---------------------------------------------------------------------- XML

fn esc(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Not allowed in XML 1.0 at all, even escaped.
            c if c.is_control() && !matches!(c, '\n' | '\t' | '\r') => {}
            c => out.push(c),
        }
    }
    out
}

fn query(pairs: &[(&str, &str)]) -> String {
    url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(pairs)
        .finish()
}

/// Milliseconds since the epoch as an Atom date (`2026-12-15T07:30:00Z`).
pub fn atom_date(ms: i64) -> String {
    let seconds = ms.div_euclid(1000);
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Days to a calendar date (Howard Hinnant's civil_from_days).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    )
}

struct Feed {
    base: String,
    kind: &'static str,
    id: String,
    title: String,
    /// This feed's own address below the catalogue root, with its query.
    path: String,
    updated: i64,
    links: String,
    entries: String,
}

impl Feed {
    fn new(state: &AppState, kind: &'static str, title: &str, path: &str) -> Self {
        Self {
            base: format!("{}/opds", state.config.base_path),
            kind,
            id: format!("urn:books:opds:{path}"),
            title: title.to_string(),
            path: path.to_string(),
            updated: crate::now_ms(),
            links: String::new(),
            entries: String::new(),
        }
    }

    fn link(&mut self, rel: &str, path: &str, kind: &str) {
        self.links.push_str(&format!(
            "  <link rel=\"{rel}\" href=\"{}{}\" type=\"{kind}\"/>\n",
            esc(&self.base),
            esc(path)
        ));
    }

    /// An entry that leads to another feed.
    fn navigation(&mut self, title: &str, summary: &str, path: &str, kind: &str) {
        self.entries.push_str(&format!(
            "  <entry>\n    <title>{}</title>\n    <id>urn:books:opds:{}</id>\n    \
             <updated>{}</updated>\n    <content type=\"text\">{}</content>\n    \
             <link rel=\"subsection\" href=\"{}{}\" type=\"{kind}\"/>\n  </entry>\n",
            esc(title),
            esc(path),
            atom_date(self.updated),
            esc(summary),
            esc(&self.base),
            esc(path),
        ));
    }

    fn finish(mut self) -> Response {
        let own = self.path.clone();
        self.link("self", &own, self.kind);
        self.link("start", "", NAVIGATION);
        self.link(
            "search",
            "/opensearch.xml",
            "application/opensearchdescription+xml",
        );
        let body = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
             <feed xmlns=\"http://www.w3.org/2005/Atom\" xmlns:dc=\"http://purl.org/dc/terms/\" \
             xmlns:opds=\"http://opds-spec.org/2010/catalog\">\n  \
             <id>{}</id>\n  <title>{}</title>\n  <updated>{}</updated>\n  \
             <author><name>Earmark</name></author>\n{}{}</feed>\n",
            esc(&self.id),
            esc(&self.title),
            atom_date(self.updated),
            self.links,
            self.entries
        );
        (
            [
                (header::CONTENT_TYPE, self.kind),
                (header::CACHE_CONTROL, "private, no-cache"),
            ],
            body,
        )
            .into_response()
    }
}

// ------------------------------------------------------------------- titles

#[derive(sqlx::FromRow)]
struct WorkRow {
    id: String,
    title: String,
    authors: String,
    series: Option<String>,
    series_index: Option<f64>,
    description: Option<String>,
    language: Option<String>,
    updated_at: i64,
}

#[derive(sqlx::FromRow)]
struct EditionRow {
    id: String,
    work_id: String,
    kind: String,
    size: i64,
    has_cover: bool,
    publisher: Option<String>,
    published: Option<String>,
}

pub(crate) fn file_name(title: &str, kind: &str) -> String {
    let safe: String = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '.' | ',' | '\'') {
                c
            } else {
                ' '
            }
        })
        .collect();
    let safe = safe.split_whitespace().collect::<Vec<_>>().join(" ");
    let safe: String = safe.chars().take(80).collect();
    let safe = if safe.trim().is_empty() {
        "book"
    } else {
        safe.trim()
    };
    format!("{safe}.{kind}")
}

fn kind_mime(kind: &str) -> &'static str {
    match kind {
        "epub" => "application/epub+zip",
        _ => "application/pdf",
    }
}

#[derive(Deserialize, Default)]
struct PageQuery {
    #[serde(default)]
    page: i64,
    name: Option<String>,
    q: Option<String>,
}

/// An acquisition feed of the works matching `filter`, one page of them.
/// `filter` and `order` are fixed text chosen by the caller, never input;
/// `bind` is the one value a filter may refer to as `?1`.
#[allow(clippy::too_many_arguments)]
async fn titles(
    state: &AppState,
    title: &str,
    path: &str,
    extra_query: &[(&str, &str)],
    filter: &str,
    order: &str,
    bind: Option<&str>,
    page: i64,
) -> Result<Response, ApiError> {
    let page = page.clamp(0, 1_000_000);
    let works: Vec<WorkRow> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT w.id, w.title, w.authors, w.series, w.series_index, w.description, w.language,
                w.updated_at
         FROM work w WHERE {HAS_EBOOK} AND ({filter}) ORDER BY {order} LIMIT ?2 OFFSET ?3"
    )))
    .bind(bind)
    .bind(PAGE + 1)
    .bind(page * PAGE)
    .fetch_all(&state.db)
    .await?;
    let more = works.len() as i64 > PAGE;
    let works = &works[..works.len().min(PAGE as usize)];

    let ids = serde_json::to_string(&works.iter().map(|w| &w.id).collect::<Vec<_>>())
        .unwrap_or_else(|_| "[]".into());
    let editions: Vec<EditionRow> = sqlx::query_as(
        "SELECT id, work_id, kind, COALESCE(made_size, size) AS size, has_cover, publisher, published FROM edition
         WHERE work_id IN (SELECT value FROM json_each(?)) AND missing_since IS NULL
           AND kind IN ('epub', 'pdf')
         ORDER BY CASE kind WHEN 'epub' THEN 0 ELSE 1 END, added_at, id",
    )
    .bind(ids)
    .fetch_all(&state.db)
    .await?;

    let page_path = |number: i64| {
        let number = number.to_string();
        let mut pairs = extra_query.to_vec();
        if number != "0" {
            pairs.push(("page", &number));
        }
        if pairs.is_empty() {
            path.to_string()
        } else {
            format!("{path}?{}", query(&pairs))
        }
    };
    let mut feed = Feed::new(state, ACQUISITION, title, &page_path(page));
    if page > 0 {
        feed.link("previous", &page_path(page - 1), ACQUISITION);
    }
    if more {
        feed.link("next", &page_path(page + 1), ACQUISITION);
    }
    let base = feed.base.clone();
    for work in works {
        let mine: Vec<&EditionRow> = editions.iter().filter(|e| e.work_id == work.id).collect();
        let authors: Vec<String> = serde_json::from_str(&work.authors).unwrap_or_default();
        let mut entry = format!(
            "  <entry>\n    <title>{}</title>\n    <id>urn:uuid:{}</id>\n    <updated>{}</updated>\n",
            esc(&work.title),
            esc(&work.id),
            atom_date(work.updated_at)
        );
        for author in &authors {
            entry.push_str(&format!(
                "    <author><name>{}</name></author>\n",
                esc(author)
            ));
        }
        if let Some(language) = &work.language {
            entry.push_str(&format!(
                "    <dc:language>{}</dc:language>\n",
                esc(language)
            ));
        }
        if let Some(edition) = mine.first() {
            if let Some(publisher) = &edition.publisher {
                entry.push_str(&format!(
                    "    <dc:publisher>{}</dc:publisher>\n",
                    esc(publisher)
                ));
            }
            if let Some(published) = &edition.published {
                entry.push_str(&format!("    <dc:issued>{}</dc:issued>\n", esc(published)));
            }
        }
        let mut summary = String::new();
        if let Some(series) = &work.series {
            summary.push_str(series);
            if let Some(index) = work.series_index {
                summary.push_str(&format!(" #{index}"));
            }
            summary.push_str(". ");
            entry.push_str(&format!(
                "    <category term=\"{}\" label=\"{}\"/>\n",
                esc(series),
                esc(series)
            ));
        }
        summary.push_str(work.description.as_deref().unwrap_or_default());
        if !summary.trim().is_empty() {
            entry.push_str(&format!(
                "    <summary type=\"text\">{}</summary>\n",
                esc(summary.trim())
            ));
        }
        if let Some(cover) = mine.iter().find(|e| e.has_cover) {
            entry.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/image\" href=\"{0}/cover/{1}\" type=\"image/jpeg\"/>\n    \
                 <link rel=\"http://opds-spec.org/image/thumbnail\" href=\"{0}/cover/{1}?size=thumb\" type=\"image/jpeg\"/>\n",
                esc(&base),
                esc(&cover.id)
            ));
        }
        for edition in &mine {
            let name = file_name(&work.title, &edition.kind);
            let name: String = url::form_urlencoded::byte_serialize(name.as_bytes())
                .collect::<String>()
                .replace('+', "%20");
            entry.push_str(&format!(
                "    <link rel=\"http://opds-spec.org/acquisition\" href=\"{}/download/{}/{}\" \
                 type=\"{}\" length=\"{}\"/>\n",
                esc(&base),
                esc(&edition.id),
                name,
                kind_mime(&edition.kind),
                edition.size
            ));
        }
        entry.push_str("  </entry>\n");
        feed.entries.push_str(&entry);
    }
    Ok(feed.finish())
}

// ----------------------------------------------------------------- handlers

async fn root(State(state): State<AppState>, _user: OpdsUser) -> Response {
    let mut feed = Feed::new(&state, NAVIGATION, "Earmark", "");
    feed.navigation(
        "Recently added",
        "The newest titles first",
        "/recent",
        ACQUISITION,
    );
    feed.navigation("All titles", "Everything, by title", "/all", ACQUISITION);
    feed.navigation("Authors", "Browse by author", "/authors", NAVIGATION);
    feed.navigation("Series", "Browse by series", "/series", NAVIGATION);
    feed.finish()
}

async fn recent(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    titles(
        &state,
        "Recently added",
        "/recent",
        &[],
        "1",
        "w.created_at DESC, w.id",
        None,
        q.page,
    )
    .await
}

async fn all(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    titles(
        &state,
        "All titles",
        "/all",
        &[],
        "1",
        "w.sort_title, w.id",
        None,
        q.page,
    )
    .await
}

/// A navigation feed of names (authors or series) with their title counts.
async fn names(
    state: &AppState,
    title: &str,
    path: &str,
    leads_to: &str,
    sql: &str,
    page: i64,
) -> Result<Response, ApiError> {
    let page = page.clamp(0, 1_000_000);
    let rows: Vec<(String, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(sql.to_string()))
        .bind(PAGE + 1)
        .bind(page * PAGE)
        .fetch_all(&state.db)
        .await?;
    let page_path = |number: i64| match number {
        0 => path.to_string(),
        n => format!("{path}?page={n}"),
    };
    let mut feed = Feed::new(state, NAVIGATION, title, &page_path(page));
    if page > 0 {
        feed.link("previous", &page_path(page - 1), NAVIGATION);
    }
    if rows.len() as i64 > PAGE {
        feed.link("next", &page_path(page + 1), NAVIGATION);
    }
    for (name, count) in rows.iter().take(PAGE as usize) {
        let summary = if *count == 1 {
            "1 title".to_string()
        } else {
            format!("{count} titles")
        };
        feed.navigation(
            name,
            &summary,
            &format!("{leads_to}?{}", query(&[("name", name)])),
            ACQUISITION,
        );
    }
    Ok(feed.finish())
}

async fn authors(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let sql = format!(
        "SELECT a.value, COUNT(*) FROM work w, json_each(w.authors) a WHERE {HAS_EBOOK}
         GROUP BY a.value COLLATE NOCASE ORDER BY a.value COLLATE NOCASE LIMIT ?1 OFFSET ?2"
    );
    names(&state, "Authors", "/authors", "/author", &sql, q.page).await
}

async fn series(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let sql = format!(
        "SELECT w.series, COUNT(*) FROM work w WHERE w.series IS NOT NULL AND {HAS_EBOOK}
         GROUP BY w.series COLLATE NOCASE ORDER BY w.series COLLATE NOCASE LIMIT ?1 OFFSET ?2"
    );
    names(&state, "Series", "/series", "/series/titles", &sql, q.page).await
}

async fn author(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let name = q.name.unwrap_or_default();
    titles(
        &state,
        &name,
        "/author",
        &[("name", &name)],
        "EXISTS (SELECT 1 FROM json_each(w.authors) a WHERE a.value = ?1 COLLATE NOCASE)",
        "w.sort_title, w.id",
        Some(&name),
        q.page,
    )
    .await
}

async fn series_titles(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let name = q.name.unwrap_or_default();
    titles(
        &state,
        &name,
        "/series/titles",
        &[("name", &name)],
        "w.series = ?1 COLLATE NOCASE",
        "w.series_index IS NULL, w.series_index, w.sort_title, w.id",
        Some(&name),
        q.page,
    )
    .await
}

async fn search(
    State(state): State<AppState>,
    _user: OpdsUser,
    Query(q): Query<PageQuery>,
) -> Result<Response, ApiError> {
    let words = q.q.unwrap_or_default();
    let words = words.trim();
    let pattern = format!(
        "%{}%",
        words
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    titles(
        &state,
        &format!("Search: {words}"),
        "/search",
        &[("q", words)],
        "w.title LIKE ?1 ESCAPE '\\' OR w.authors LIKE ?1 ESCAPE '\\' OR w.series LIKE ?1 ESCAPE '\\'",
        "w.sort_title, w.id",
        Some(&pattern),
        q.page,
    )
    .await
}

/// Public, like the sign-in page: it only says where the search is.
async fn opensearch(State(state): State<AppState>) -> Response {
    let body = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
         <OpenSearchDescription xmlns=\"http://a9.com/-/spec/opensearch/1.1/\">\n  \
         <ShortName>Earmark</ShortName>\n  <Description>Search the library</Description>\n  \
         <InputEncoding>UTF-8</InputEncoding>\n  <OutputEncoding>UTF-8</OutputEncoding>\n  \
         <Url type=\"{}\" template=\"{}/opds/search?q={{searchTerms}}\"/>\n\
         </OpenSearchDescription>\n",
        esc(ACQUISITION),
        esc(&state.config.base_path)
    );
    (
        [(
            header::CONTENT_TYPE,
            "application/opensearchdescription+xml",
        )],
        body,
    )
        .into_response()
}

async fn download(
    State(state): State<AppState>,
    _user: OpdsUser,
    Path((id, _name)): Path<(String, String)>,
    request: Request,
) -> Result<Response, ApiError> {
    let (path, kind, title, hash): (String, String, String, String) = sqlx::query_as(
        "SELECT e.path, e.kind, w.title, e.file_hash FROM edition e JOIN work w ON w.id = e.work_id
         WHERE e.id = ? AND e.kind IN ('epub', 'pdf') AND e.missing_since IS NULL",
    )
    .bind(&id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)?;
    let file = comics::file_of(&state, path, hash).await?;
    let mut response = library::serve_file(&file, kind_mime(&kind), request).await?;
    // Readers name the saved file from this; keep it to plain characters.
    let name: String = file_name(&title, &kind)
        .chars()
        .map(|c| if c.is_ascii() && c != '"' { c } else { '_' })
        .collect();
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")) {
        response
            .headers_mut()
            .insert(header::CONTENT_DISPOSITION, value);
    }
    Ok(response)
}

#[derive(Deserialize)]
struct CoverQuery {
    size: Option<String>,
}

async fn cover(
    State(state): State<AppState>,
    _user: OpdsUser,
    Path(id): Path<String>,
    Query(q): Query<CoverQuery>,
    request: Request,
) -> Result<Response, ApiError> {
    // Only ids that name a real edition with a cover reach the file system.
    let known: Option<(String,)> =
        sqlx::query_as("SELECT id FROM edition WHERE id = ? AND has_cover = 1")
            .bind(&id)
            .fetch_optional(&state.db)
            .await?;
    let (id,) = known.ok_or(ApiError::NotFound)?;
    let thumb = q.size.as_deref() == Some("thumb");
    let path = covers::cover_path(&state.config.covers_dir(), &id, thumb);
    let mut response = library::serve_file(&path, "image/jpeg", request).await?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=86400"),
    );
    Ok(response)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/", get(root))
        .route("/recent", get(recent))
        .route("/all", get(all))
        .route("/authors", get(authors))
        .route("/author", get(author))
        .route("/series", get(series))
        .route("/series/titles", get(series_titles))
        .route("/search", get(search))
        .route("/opensearch.xml", get(opensearch))
        .route("/download/{id}/{name}", get(download))
        .route("/cover/{id}", get(cover))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates() {
        assert_eq!(atom_date(0), "1970-01-01T00:00:00Z");
        assert_eq!(atom_date(951_782_400_000), "2000-02-29T00:00:00Z");
        assert_eq!(atom_date(1_797_319_448_696), "2026-12-15T07:24:08Z");
        assert_eq!(atom_date(-1000), "1969-12-31T23:59:59Z");
    }

    #[test]
    fn escaping_and_names() {
        assert_eq!(
            esc("Tom & <Jerry> \"x\" \u{1}"),
            "Tom &amp; &lt;Jerry&gt; &quot;x&quot; "
        );
        assert_eq!(
            file_name("Moby-Dick; or, The Whale?", "epub"),
            "Moby-Dick or, The Whale.epub"
        );
        assert_eq!(file_name("///", "pdf"), "book.pdf");
    }
}

//! Tidying a library by hand, in any order, while files come and go.
//!
//! Joining, splitting, moving and renaming books, choosing covers, and scans
//! in between are each tested where they are written. Here they are done at
//! random, one after another, and after every step the library must still
//! be whole: nothing answers with a server error, every book belongs to
//! exactly one work, no work is empty, search knows every work by its
//! current name, and what people filed (shelves, collections) points at
//! works that exist.
//!
//! The steps come from a seed, so a failure names the seed and the step and
//! can be run again: `EDIT_SEED`, `EDIT_ROUNDS`, `EDIT_STEPS`.

mod common;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use books_server::now_ms;
use common::{copy_fixture, write_epub, TestServer, FIXTURES};
use serde_json::json;

fn setting(name: &str, default: u64) -> u64 {
    match std::env::var(name) {
        Ok(v) => v.parse().unwrap_or_else(|_| panic!("{name} is a number")),
        Err(_) => default,
    }
}

/// SplitMix64: the same seed gives the same steps on every machine.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> Option<&'a T> {
        if items.is_empty() {
            None
        } else {
            Some(&items[self.below(items.len())])
        }
    }
}

const TITLES: &[&str] = &[
    "Emma",
    "Persuasion",
    "Middlemarch",
    "The Moonstone",
    "Emma: A Novel",
    "North and South",
];
const AUTHORS: &[&str] = &["Jane Austen", "George Eliot", "Wilkie Collins"];
const SERIES: &[&str] = &["Classics", "Summer Reading"];

struct Library {
    server: TestServer,
    admin: String,
    /// Where each file is kept while it is "taken away".
    shelf: PathBuf,
    files: Vec<PathBuf>,
}

impl Library {
    async fn new() -> Self {
        let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
        let admin = server.setup_admin().await;
        let root = server.library();
        let mut files = Vec::new();
        for (i, title) in TITLES.iter().enumerate() {
            let author = AUTHORS[i % AUTHORS.len()];
            let book = root.join(format!("{author}/{title}/{title}.epub"));
            write_epub(&book, title, author);
            files.push(book);
        }
        // Audiobooks beside two of the ebooks, and two on their own.
        for (author, folder, name) in [
            (AUTHORS[0], "Emma", "Emma.m4b"),
            (AUTHORS[1], "Middlemarch", "Middlemarch.m4b"),
            (AUTHORS[2], "The Woman in White", "book.m4b"),
        ] {
            let audio = root.join(format!("{author}/{folder}/{name}"));
            copy_fixture("book.m4b", &audio);
            files.push(audio);
        }
        let paper = root.join("Loose Paper.pdf");
        copy_fixture("paper.pdf", &paper);
        files.push(paper);
        let shelf = server.dir.path().join("taken-away");
        fs::create_dir_all(&shelf).unwrap();
        server.scan().await;
        Self {
            server,
            admin,
            shelf,
            files,
        }
    }

    async fn ids(&self, sql: &str) -> Vec<String> {
        sqlx::query_as::<_, (String,)>(sqlx::AssertSqlSafe(sql.to_string()))
            .fetch_all(&self.server.state.db)
            .await
            .unwrap()
            .into_iter()
            .map(|(id,)| id)
            .collect()
    }

    async fn works(&self) -> Vec<String> {
        self.ids("SELECT id FROM work ORDER BY id").await
    }

    async fn editions(&self) -> Vec<String> {
        self.ids("SELECT id FROM edition ORDER BY id").await
    }

    /// Which work each book is in.
    async fn grouping(&self) -> Vec<(String, String)> {
        sqlx::query_as("SELECT id, work_id FROM edition ORDER BY id")
            .fetch_all(&self.server.state.db)
            .await
            .unwrap()
    }

    /// One step, described so a failure can say what was done.
    async fn step(&self, rng: &mut Rng) -> (String, StatusCode) {
        let works = self.works().await;
        let editions = self.editions().await;
        let admin = Some(self.admin.as_str());
        let s = &self.server;
        let now = now_ms();
        let (what, reply) = match rng.below(13) {
            0 | 1 => {
                let (Some(keep), Some(gone)) = (rng.pick(&works), rng.pick(&works)) else {
                    return ("nothing to join".into(), StatusCode::OK);
                };
                (
                    format!("join {gone} into {keep}"),
                    s.post(
                        &format!("/api/works/{keep}/merge"),
                        admin,
                        json!({ "work_ids": [gone] }),
                    )
                    .await,
                )
            }
            2 | 3 => {
                let Some(edition) = rng.pick(&editions) else {
                    return ("nothing to split".into(), StatusCode::OK);
                };
                (
                    format!("split {edition} out"),
                    s.call(
                        Method::PUT,
                        &format!("/api/editions/{edition}/work"),
                        admin,
                        Some(json!({ "work_id": null })),
                    )
                    .await,
                )
            }
            4 => {
                let (Some(edition), Some(work)) = (rng.pick(&editions), rng.pick(&works)) else {
                    return ("nothing to move".into(), StatusCode::OK);
                };
                (
                    format!("move {edition} to {work}"),
                    s.call(
                        Method::PUT,
                        &format!("/api/editions/{edition}/work"),
                        admin,
                        Some(json!({ "work_id": work })),
                    )
                    .await,
                )
            }
            5 => {
                let Some(edition) = rng.pick(&editions) else {
                    return ("nothing to unpin".into(), StatusCode::OK);
                };
                (
                    format!("unpin {edition}"),
                    s.call(
                        Method::DELETE,
                        &format!("/api/editions/{edition}/work"),
                        admin,
                        None,
                    )
                    .await,
                )
            }
            6 => {
                let Some(work) = rng.pick(&works) else {
                    return ("nothing to rename".into(), StatusCode::OK);
                };
                let body = match rng.below(4) {
                    0 => json!({ "title": rng.pick(TITLES).unwrap() }),
                    1 => json!({ "authors": [rng.pick(AUTHORS).unwrap()] }),
                    2 => {
                        json!({ "series": rng.pick(SERIES).unwrap(), "series_index": rng.below(4) })
                    }
                    _ => json!({ "series": null, "description": "Told again." }),
                };
                (
                    format!("correct {work} with {body}"),
                    s.call(
                        Method::PATCH,
                        &format!("/api/works/{work}"),
                        admin,
                        Some(body),
                    )
                    .await,
                )
            }
            7 => {
                let Some(work) = rng.pick(&works) else {
                    return ("nothing to cover".into(), StatusCode::OK);
                };
                if rng.below(3) == 0 {
                    (
                        format!("take the chosen cover off {work}"),
                        s.call(
                            Method::DELETE,
                            &format!("/api/works/{work}/cover"),
                            admin,
                            None,
                        )
                        .await,
                    )
                } else {
                    let picture = fs::read(format!("{FIXTURES}/cover.png")).unwrap();
                    let request = Request::builder()
                        .method(Method::PUT)
                        .uri(format!("/api/works/{work}/cover"))
                        .header(header::AUTHORIZATION, format!("Bearer {}", self.admin))
                        .header(header::CONTENT_TYPE, "image/png")
                        .body(Body::from(picture))
                        .unwrap();
                    (format!("choose a cover for {work}"), s.send(request).await)
                }
            }
            8 => {
                // A file is taken away, or one taken away earlier comes back.
                let file = rng.pick(&self.files).unwrap();
                let kept = self.shelf.join(format!(
                    "{:x}",
                    file.to_string_lossy()
                        .bytes()
                        .fold(0u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64))
                ));
                let what = if file.exists() {
                    fs::rename(file, &kept).unwrap();
                    format!("take away {}", file.display())
                } else {
                    fs::rename(&kept, file).unwrap();
                    format!("bring back {}", file.display())
                };
                s.scan().await;
                return (what, StatusCode::OK);
            }
            9 => {
                let forced = rng.below(2) == 0;
                books_server::scanner::scan(&s.state, forced).await.unwrap();
                return (format!("scan (forced: {forced})"), StatusCode::OK);
            }
            10 => {
                let Some(work) = rng.pick(&works) else {
                    return ("nothing to shelve".into(), StatusCode::OK);
                };
                let status = *rng
                    .pick(&["want", "reading", "finished", "dropped"])
                    .unwrap();
                (
                    format!("shelve {work} as {status}"),
                    s.post(
                        "/api/sync/push",
                        admin,
                        json!({ "states": [{ "work_id": work, "status": status, "rating": 4.5, "updated_at": now }] }),
                    )
                    .await,
                )
            }
            11 => {
                let held: BTreeSet<&String> = (0..3).filter_map(|_| rng.pick(&works)).collect();
                let id = format!("00000000-0000-4000-8000-00000000000{}", rng.below(3));
                (
                    format!("collection {id} holds {held:?}"),
                    s.post(
                        "/api/sync/push",
                        admin,
                        json!({ "collections": [{ "id": id, "name": "Favourites", "work_ids": held,
                                                  "created_at": now, "updated_at": now }] }),
                    )
                    .await,
                )
            }
            _ => {
                let Some(edition) = rng.pick(&editions) else {
                    return ("nothing to read".into(), StatusCode::OK);
                };
                (
                    format!("read some of {edition}"),
                    s.post(
                        "/api/sync/push",
                        admin,
                        json!({ "progress": [{ "edition_id": edition, "locator": {}, "percent": 0.4, "updated_at": now }] }),
                    )
                    .await,
                )
            }
        };
        (what, reply.status)
    }

    /// Everything that must hold after any step; the first thing that does
    /// not is returned.
    async fn broken(&self) -> Option<String> {
        let db = &self.server.state.db;
        let works: BTreeSet<String> = self.works().await.into_iter().collect();

        let adrift = self
            .ids("SELECT id FROM edition WHERE work_id NOT IN (SELECT id FROM work)")
            .await;
        if !adrift.is_empty() {
            return Some(format!("editions without a work: {adrift:?}"));
        }
        let empty = self
            .ids("SELECT id FROM work WHERE NOT EXISTS (SELECT 1 FROM edition e WHERE e.work_id = work.id)")
            .await;
        if !empty.is_empty() {
            return Some(format!("works with no book in them: {empty:?}"));
        }
        let wrong_cover = self
            .ids(
                "SELECT w.id FROM work w WHERE w.cover_edition_id IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM edition e WHERE e.id = w.cover_edition_id AND e.work_id = w.id
                       AND e.has_cover = 1 AND e.missing_since IS NULL)",
            )
            .await;
        if !wrong_cover.is_empty() {
            return Some(format!(
                "works whose cover is not one of their own: {wrong_cover:?}"
            ));
        }

        // Search knows every work, once, by its current title.
        let indexed: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT r.work_id, s.title FROM search_row r LEFT JOIN work_search s ON s.rowid = r.id",
        )
        .fetch_all(db)
        .await
        .unwrap();
        let titles: BTreeMap<String, String> =
            sqlx::query_as::<_, (String, String)>("SELECT id, title FROM work")
                .fetch_all(db)
                .await
                .unwrap()
                .into_iter()
                .collect();
        let known: BTreeSet<String> = indexed.iter().map(|(id, _)| id.clone()).collect();
        if known != works {
            return Some(format!(
                "search is out of step: it lacks {:?} and still has {:?}",
                works.difference(&known).collect::<Vec<_>>(),
                known.difference(&works).collect::<Vec<_>>()
            ));
        }
        for (id, title) in &indexed {
            if title.as_deref() != titles.get(id).map(String::as_str) {
                return Some(format!(
                    "search has {id} as {title:?}, the work is {:?}",
                    titles.get(id)
                ));
            }
        }
        let (entries,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM work_search")
            .fetch_one(db)
            .await
            .unwrap();
        if entries as usize != works.len() {
            return Some(format!(
                "search holds {entries} entries for {} works",
                works.len()
            ));
        }

        // What people filed points at works that exist.
        let collections: Vec<(String, String)> =
            sqlx::query_as("SELECT id, work_ids FROM collection WHERE deleted = 0")
                .fetch_all(db)
                .await
                .unwrap();
        for (id, held) in collections {
            let held: Vec<String> = serde_json::from_str(&held).unwrap_or_default();
            let lost: Vec<&String> = held.iter().filter(|w| !works.contains(*w)).collect();
            if !lost.is_empty() {
                return Some(format!(
                    "collection {id} holds works that are gone: {lost:?}"
                ));
            }
            let once: BTreeSet<&String> = held.iter().collect();
            if once.len() != held.len() {
                return Some(format!("collection {id} holds a work twice: {held:?}"));
            }
        }

        // And everything a reader opens still answers.
        let list = self.server.get("/api/works", &self.admin).await;
        if list.status != StatusCode::OK {
            return Some(format!("the library list answers {}", list.status));
        }
        let listed = list.json();
        let mut seen = BTreeSet::new();
        for work in listed["works"].as_array().unwrap() {
            let editions = work["editions"].as_array().unwrap();
            if editions.is_empty() {
                return Some(format!("{} is listed with no editions", work["id"]));
            }
            for edition in editions {
                if !seen.insert(edition["id"].as_str().unwrap().to_string()) {
                    return Some(format!("{} is listed under two works", edition["id"]));
                }
            }
        }
        let mut pages = vec![
            "/api/home".to_string(),
            "/api/search?q=emma".to_string(),
            "/api/series".to_string(),
            "/api/authors".to_string(),
            "/api/sync/pull?since=0".to_string(),
            "/api/library/problems".to_string(),
            "/api/shelves/next_in_series".to_string(),
            "/api/stats".to_string(),
        ];
        for series in SERIES {
            pages.push(format!("/api/series/{}", series.replace(' ', "%20")));
        }
        for work in &works {
            pages.push(format!("/api/works/{work}"));
            pages.push(format!("/api/works/{work}/cover"));
        }
        for page in pages {
            let reply = self.server.get(&page, &self.admin).await;
            if reply.status.is_server_error() {
                return Some(format!(
                    "{page} answers {}: {}",
                    reply.status,
                    String::from_utf8_lossy(&reply.bytes)
                ));
            }
        }
        None
    }
}

#[tokio::test]
async fn the_library_stays_whole_however_it_is_tidied() {
    let first = setting("EDIT_SEED", 0xb00c_5eed);
    let rounds = setting("EDIT_ROUNDS", 6);
    let steps = setting("EDIT_STEPS", 60);
    let mut failures = Vec::new();
    for round in 0..rounds {
        let seed = first.wrapping_add(round);
        let mut rng = Rng(seed);
        let library = Library::new().await;
        assert_eq!(library.broken().await, None, "before any step");
        let mut done: Vec<String> = Vec::new();
        for step in 0..steps {
            // Now and then a full scan is under way while the step is made.
            let (what, status) = if rng.below(4) == 0 {
                let (step, scanned) = tokio::join!(
                    library.step(&mut rng),
                    books_server::scanner::scan(&library.server.state, true)
                );
                scanned.unwrap();
                (format!("{} (during a scan)", step.0), step.1)
            } else {
                library.step(&mut rng).await
            };
            done.push(what);
            let wrong = if status.is_server_error() {
                Some(format!("the server answered {status}"))
            } else {
                library.broken().await
            };
            if let Some(wrong) = wrong {
                let from = done.len().saturating_sub(6);
                failures.push(format!(
                    "EDIT_SEED={seed} step {step}: {wrong}\n  last steps:\n    {}",
                    done[from..].join("\n    ")
                ));
                break;
            }
        }
        // Scanning settles: once everything has been read again, reading
        // it all once more regroups nothing and finds nothing new.
        books_server::scanner::scan(&library.server.state, true)
            .await
            .unwrap();
        let grouping = library.grouping().await;
        let again = books_server::scanner::scan(&library.server.state, true)
            .await
            .unwrap();
        if library.grouping().await != grouping || again.added + again.relinked + again.paired > 0 {
            failures.push(format!(
                "EDIT_SEED={seed}: a second full scan changed the library again: {again:?}"
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {rounds} rounds went wrong:\n{}",
        failures.len(),
        failures.join("\n")
    );
}

/// The plain case behind the fixes the random test led to: a book that is
/// alone in its work is split out, which replaces the work.
#[tokio::test]
async fn a_book_split_out_keeps_its_shelf_rating_and_collections() {
    let library = Library::new().await;
    let (s, admin) = (&library.server, library.admin.as_str());
    let paper: (String, String) =
        sqlx::query_as("SELECT id, work_id FROM edition WHERE kind = 'pdf'")
            .fetch_one(&s.state.db)
            .await
            .unwrap();
    let now = now_ms();
    let collection = "00000000-0000-4000-8000-0000000000aa";
    let pushed = s
        .post(
            "/api/sync/push",
            Some(admin),
            json!({
                "states": [{ "work_id": paper.1, "status": "finished", "rating": 4.5, "updated_at": now }],
                "collections": [{ "id": collection, "name": "Papers", "work_ids": [paper.1],
                                  "created_at": now, "updated_at": now }],
            }),
        )
        .await;
    assert_eq!(pushed.status, StatusCode::OK);
    let seq = pushed.json()["seq"].as_i64().unwrap();

    let split = s
        .call(
            Method::PUT,
            &format!("/api/editions/{}/work", paper.0),
            Some(admin),
            Some(json!({ "work_id": null })),
        )
        .await;
    assert_eq!(split.status, StatusCode::OK, "{:?}", split.json());
    let new_work = split.json()["id"].as_str().unwrap().to_string();
    assert_ne!(new_work, paper.1);

    // A device that pulls is told where both went.
    let pulled = s
        .get(&format!("/api/sync/pull?since={seq}"), admin)
        .await
        .json();
    assert_eq!(pulled["states"][0]["work_id"], new_work, "{pulled}");
    assert_eq!(pulled["states"][0]["status"], "finished");
    assert_eq!(pulled["states"][0]["rating"], 4.5);
    assert_eq!(pulled["collections"][0]["work_ids"], json!([new_work]));
    let shelf = s.get("/api/shelves/finished", admin).await.json();
    assert!(shelf.to_string().contains(&new_work), "{shelf}");
}

//! Library scanner: walks the library folders, reads metadata and covers,
//! and keeps the `work` / `edition` index in step with what is on disk.

pub mod chapters;
pub mod extract;
pub mod naming;
pub mod sidecar;

use futures_util::StreamExt;
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::{Path, PathBuf},
    time::{Duration, Instant, UNIX_EPOCH},
};

use anyhow::Context;
use serde::Serialize;
use sqlx::{Sqlite, Transaction};
use walkdir::WalkDir;

use crate::{comics, convert, covers, db, new_id, now_ms, AppState, Event};
use extract::{Cover, Extracted};

const AUDIO_EXTENSIONS: &[&str] = &[
    "m4b", "m4a", "mp3", "flac", "opus", "ogg", "oga", "aac", "wav",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Epub,
    Pdf,
    Audio,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Epub => "epub",
            Kind::Pdf => "pdf",
            Kind::Audio => "audio",
        }
    }
}

/// Newest modification time of the sidecar files in `dir`, so that editing
/// one triggers a re-read of the book.
fn sidecar_mtime(dir: &Path) -> i64 {
    ["metadata.json", "metadata.opf", "desc.txt", "reader.txt"]
        .iter()
        .map(|name| stat(&dir.join(name)).1)
        .max()
        .unwrap_or(0)
}

/// An upload that never finished (the server was stopped, or the connection
/// was cut in a way that left no chance to clean up) leaves its partial file
/// behind. Nothing reads those; remove them once they are a day old, so that
/// an upload still under way is never touched.
fn remove_abandoned_upload(path: &Path, name: &str) {
    use crate::upload::{PARTIAL_PREFIX, PARTIAL_SUFFIX};
    const ABANDONED_AFTER: Duration = Duration::from_secs(24 * 3600);
    if !(name.starts_with(PARTIAL_PREFIX) && name.ends_with(PARTIAL_SUFFIX)) {
        return;
    }
    let old = std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|at| at.elapsed().ok())
        .is_some_and(|age| age > ABANDONED_AFTER);
    if old && path.is_file() {
        match std::fs::remove_file(path) {
            Ok(()) => tracing::info!("removed an unfinished upload: {}", path.display()),
            Err(e) => tracing::warn!("unfinished upload {}: {e}", path.display()),
        }
    }
}

/// Something on disk that should be an edition.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub kind: Kind,
    pub root: PathBuf,
    /// The file, or the folder of a multi-file audiobook.
    pub path: PathBuf,
    /// Audio files in playing order (one entry for a single-file audiobook).
    pub tracks: Vec<PathBuf>,
    pub is_folder: bool,
    pub size: i64,
    pub mtime: i64,
    /// The folder whose sidecar metadata files describe this book, when the
    /// book has a folder to itself.
    pub sidecar_dir: Option<PathBuf>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ScanSummary {
    pub found: usize,
    pub added: usize,
    pub updated: usize,
    pub relinked: usize,
    pub unchanged: usize,
    pub missing: usize,
    /// Audiobooks joined to their ebook by title and author after the scan.
    pub paired: usize,
    pub errors: usize,
    pub duration_ms: u64,
}

impl ScanSummary {
    fn changed(&self) -> bool {
        self.added + self.updated + self.relinked + self.missing + self.paired > 0
    }
}

// ---------------------------------------------------------------- discovery

fn is_hidden(name: &str) -> bool {
    // Dot files plus the junk folders NAS systems leave around.
    name.starts_with('.') || name.starts_with('@') || name.starts_with('#') || name == "lost+found"
}

/// "CD 1", "Disc2", "Part 03": a sub-folder that is a piece of its parent book.
fn is_disc_folder(name: &str) -> bool {
    let lower = name.to_lowercase();
    ["cd", "disc", "disk", "part"].iter().any(|prefix| {
        lower.strip_prefix(prefix).is_some_and(|rest| {
            let rest = rest.trim_start_matches([' ', '_', '-', '.']);
            !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit())
        })
    })
}

fn extension(path: &Path) -> Option<String> {
    path.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
}

fn stat(path: &Path) -> (i64, i64) {
    match std::fs::metadata(path) {
        Ok(m) => {
            let mtime = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            (m.len() as i64, mtime)
        }
        Err(_) => (0, 0),
    }
}

/// Find every book under one library folder.
///
/// EPUB, PDF and comic (CBZ) files are one edition each, and so are books in
/// the formats of `convert` unless a better file of the same book lies beside
/// them. For audio: an `.m4b` is always
/// one audiobook; other audio files that share a folder (including its
/// "CD 1"-style sub-folders) form one multi-file audiobook, unless they sit
/// loose in the library root or beside other books' folders, in which case
/// each file is its own audiobook.
pub fn discover(root: &Path) -> Vec<Candidate> {
    let mut out = Vec::new();
    // Folder -> loose (non-m4b) audio files directly inside it.
    let mut audio_by_dir: BTreeMap<PathBuf, Vec<PathBuf>> = BTreeMap::new();
    let mut dirs_with_book_subfolders: HashSet<PathBuf> = HashSet::new();
    let mut foreign: Vec<(convert::Format, Candidate)> = Vec::new();

    let walker = WalkDir::new(root)
        .follow_links(true)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            if e.depth() > 0 && is_hidden(&name) {
                remove_abandoned_upload(e.path(), &name);
                return false;
            }
            true
        });
    for entry in walker {
        // A folder the server may not open (another owner, no permission
        // for its user) holds books nobody will see: say so, since the
        // scan otherwise looks complete.
        let entry = match entry {
            Ok(entry) => entry,
            Err(e) => {
                tracing::warn!("the library scan could not look inside a folder: {e}");
                continue;
            }
        };
        let path = entry.path();
        if !entry.file_type().is_file() {
            continue;
        }
        let Some(ext) = extension(path) else { continue };
        let single = |kind| {
            let (size, mtime) = stat(path);
            Candidate {
                kind,
                root: root.to_path_buf(),
                path: path.to_path_buf(),
                tracks: if kind == Kind::Audio {
                    vec![path.to_path_buf()]
                } else {
                    vec![]
                },
                is_folder: false,
                size,
                mtime,
                sidecar_dir: None,
            }
        };
        if let Some(format) = convert::format_of(path) {
            foreign.push((format, single(Kind::Epub)));
            continue;
        }
        match ext.as_str() {
            "epub" => out.push(single(Kind::Epub)),
            // A comic is handed out as a PDF, so it is one to everyone else.
            "pdf" | "cbz" => out.push(single(Kind::Pdf)),
            "m4b" => out.push(single(Kind::Audio)),
            e if AUDIO_EXTENSIONS.contains(&e) => {
                let dir = path.parent().unwrap_or(root).to_path_buf();
                audio_by_dir
                    .entry(dir)
                    .or_default()
                    .push(path.to_path_buf());
            }
            _ => {}
        }
    }

    add_foreign(root, foreign, &audio_by_dir, &mut out);

    // Fold "CD 1"-style folders into their parent.
    let mut books: BTreeMap<PathBuf, Vec<PathBuf>> = BTreeMap::new();
    for (dir, files) in audio_by_dir {
        let name = dir
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        let target = match dir.parent() {
            Some(parent) if dir != root && is_disc_folder(&name) => parent.to_path_buf(),
            _ => dir,
        };
        books.entry(target).or_default().extend(files);
    }
    // A folder that contains other audiobooks' folders is a shelf (an author
    // or the root), not a book: files directly in it stand alone.
    for dir in books.keys() {
        let mut ancestor = dir.parent();
        while let Some(a) = ancestor {
            if !a.starts_with(root) {
                break;
            }
            dirs_with_book_subfolders.insert(a.to_path_buf());
            ancestor = a.parent();
        }
    }
    for (dir, mut files) in books {
        extract::order_tracks(&mut files);
        let standalone = dir == root || dirs_with_book_subfolders.contains(&dir);
        if standalone || files.len() == 1 {
            for file in files {
                let (size, mtime) = stat(&file);
                out.push(Candidate {
                    kind: Kind::Audio,
                    root: root.to_path_buf(),
                    path: file.clone(),
                    tracks: vec![file],
                    is_folder: false,
                    size,
                    mtime,
                    sidecar_dir: None,
                });
            }
        } else {
            let stats: Vec<(i64, i64)> = files.iter().map(|f| stat(f)).collect();
            out.push(Candidate {
                kind: Kind::Audio,
                root: root.to_path_buf(),
                path: dir,
                size: stats.iter().map(|s| s.0).sum(),
                mtime: stats.iter().map(|s| s.1).max().unwrap_or(0),
                tracks: files,
                is_folder: true,
                sidecar_dir: None,
            });
        }
    }
    // Sidecar files describe one book, so they only apply where a folder
    // holds a single book of each kind (an EPUB and its audiobook may share).
    let mut per_dir: HashMap<(PathBuf, Kind), usize> = HashMap::new();
    let home = |c: &Candidate| -> Option<PathBuf> {
        if c.is_folder {
            Some(c.path.clone())
        } else {
            c.path
                .parent()
                .filter(|p| *p != root)
                .map(Path::to_path_buf)
        }
    };
    for c in &out {
        if let Some(dir) = home(c) {
            *per_dir.entry((dir, c.kind)).or_default() += 1;
        }
    }
    for c in &mut out {
        c.sidecar_dir = home(c).filter(|dir| per_dir.get(&(dir.clone(), c.kind)) == Some(&1));
        if let Some(dir) = &c.sidecar_dir {
            c.mtime = c.mtime.max(sidecar_mtime(dir));
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// A text file smaller than this is a note, not a book.
const SMALLEST_TEXT: i64 = 20 * 1024;

/// Adds the books in other formats. Programs that manage books often keep one
/// in several formats side by side: one of them is enough, the EPUB if there
/// is one. Text files are books only where nothing says they belong to another.
fn add_foreign(
    root: &Path,
    mut foreign: Vec<(convert::Format, Candidate)>,
    audio_by_dir: &BTreeMap<PathBuf, Vec<PathBuf>>,
    out: &mut Vec<Candidate>,
) {
    let place = |path: &Path| {
        (
            path.parent().unwrap_or(root).to_path_buf(),
            convert::stem(path).to_lowercase(),
        )
    };
    // "mobi" after "azw3", which holds more.
    foreign.sort_by_key(|(format, c)| (*format, extension(&c.path), c.path.clone()));
    let mut taken: HashSet<(PathBuf, String)> = out
        .iter()
        .filter(|c| c.kind == Kind::Epub)
        .map(|c| place(&c.path))
        .collect();
    let mut with_books: HashSet<PathBuf> = audio_by_dir.keys().cloned().collect();
    with_books.extend(
        out.iter()
            .chain(
                foreign
                    .iter()
                    .filter(|f| f.0 != convert::Format::Text)
                    .map(|f| &f.1),
            )
            .filter_map(|c| c.path.parent().map(Path::to_path_buf)),
    );
    with_books.remove(root);
    for (format, candidate) in foreign {
        let (dir, name) = place(&candidate.path);
        if format == convert::Format::Text {
            let about = [
                "readme",
                "license",
                "licence",
                "copying",
                "changelog",
                "desc",
                "reader",
            ]
            .contains(&name.as_str());
            // A folder of the same name is how an upload arrives: somebody
            // chose that file as a book, however short it is.
            let chosen = dir
                .file_name()
                .is_some_and(|folder| folder.to_string_lossy().to_lowercase() == name);
            let short = candidate.size < SMALLEST_TEXT && !(chosen && candidate.size > 0);
            if about || short || with_books.contains(&dir) {
                continue;
            }
        }
        if taken.insert((dir, name)) {
            out.push(candidate);
        }
    }
}

// ----------------------------------------------------------------- applying

struct Prepared {
    candidate: Candidate,
    hash: String,
    title: String,
    authors: Vec<String>,
    meta: Extracted,
    /// Already scaled and encoded, so storing it is only a file write.
    cover: Option<covers::Rendered>,
    /// Why the book cannot be used, if it cannot: see migration 0010.
    problem: Option<&'static str>,
    /// The shop's copy protection is what is wrong with it.
    locked: bool,
}

/// Reads a book in another format by way of the EPUB it is made into.
fn extract_foreign(path: &Path, converted: &Path) -> anyhow::Result<Extracted> {
    let made = convert::made(converted, path, &extract::quick_hash(path)?)?;
    let mut out = extract::extract_epub(&made)?;
    out.made_size = Some(std::fs::metadata(&made)?.len() as i64);
    // An EPUB has to say something here even when nothing is known.
    out.title = out.title.filter(|t| t != "Untitled");
    out.language = out.language.filter(|l| l != "und");
    out.identifier = out
        .identifier
        .filter(|i| out.title.as_ref() != Some(i) && i != "Untitled");
    Ok(out)
}

/// Blocking: read one candidate's metadata and fingerprint.
fn prepare(
    mut candidate: Candidate,
    pdfium: Option<PathBuf>,
    converted: &Path,
) -> anyhow::Result<Prepared> {
    let meta = match candidate.kind {
        Kind::Epub if convert::is_foreign(&candidate.path) => {
            extract_foreign(&candidate.path, converted)
        }
        Kind::Epub => extract::extract_epub(&candidate.path),
        Kind::Pdf if comics::is_comic(&candidate.path) => comics::extract(&candidate.path),
        Kind::Pdf => extract::extract_pdf(&candidate.path, pdfium.as_deref()),
        Kind::Audio => extract::extract_audio(&candidate.tracks, candidate.is_folder),
    };
    // A file we cannot parse is still listed, under its file name, and
    // marked so that apps do not offer to open it.
    let mut problem = None;
    let mut locked = false;
    let mut meta = meta.unwrap_or_else(|e| {
        tracing::warn!("{e:#}");
        problem = Some("unreadable");
        locked = e.downcast_ref::<convert::Locked>().is_some();
        Extracted {
            mime: match candidate.kind {
                Kind::Epub => Some("application/epub+zip".into()),
                Kind::Pdf => Some("application/pdf".into()),
                Kind::Audio => candidate.tracks.first().map(|t| extract::audio_mime(t)),
            },
            ..Default::default()
        }
    });
    if candidate.kind == Kind::Audio && problem.is_none() {
        let silent = meta.tracks.iter().filter(|t| t.duration_ms <= 0).count();
        if silent == meta.tracks.len() {
            problem = Some("unreadable");
        } else if silent > 0 {
            problem = Some("damaged");
        }
    }
    if let Some(dir) = &candidate.sidecar_dir {
        sidecar::apply(dir, &mut meta);
    }
    meta.description = meta
        .description
        .as_deref()
        .map(naming::strip_html)
        .filter(|d| !d.is_empty());
    for people in [&mut meta.authors, &mut meta.narrators] {
        for person in people.iter_mut() {
            *person = naming::normalise_person(person);
        }
        people.dedup();
    }
    let hash = match candidate.kind {
        Kind::Audio => extract::quick_hash_many(&candidate.tracks),
        _ => extract::quick_hash(&candidate.path),
    };
    let hash = match hash {
        Ok(hash) => hash,
        // A file that is there but may not be opened (another owner, no
        // permission for the server's user) is listed as a problem, where
        // an administrator will see it, rather than only in the log.
        Err(e) if candidate.path.exists() => {
            tracing::warn!("{e:#}");
            problem = Some("unreadable");
            // No modification time matches this, so every scan tries the
            // file again and takes it up once it can be read.
            candidate.mtime = -1;
            use sha2::{Digest, Sha256};
            let mut hasher = Sha256::new();
            hasher.update(b"unreadable\0");
            hasher.update(candidate.path.to_string_lossy().as_bytes());
            hex::encode(hasher.finalize())
        }
        Err(e) => return Err(e),
    };
    let (path_title, path_author) =
        naming::from_path(&candidate.root, &candidate.path, candidate.is_folder);
    // Comics lie in a folder of their series, which is not who wrote them.
    let path_author = path_author.filter(|author| {
        !comics::is_comic(&candidate.path)
            || !meta
                .series
                .as_deref()
                .is_some_and(|series| series.eq_ignore_ascii_case(author))
    });
    let title = naming::clean_title(&meta.title.clone().unwrap_or(path_title));
    let authors = if meta.authors.is_empty() {
        path_author.into_iter().collect()
    } else {
        meta.authors.clone()
    };
    let cover = meta.cover.take().and_then(|cover| {
        let rendered = match &cover {
            Cover::Encoded(bytes) => covers::render_bytes(bytes),
            Cover::Decoded(image) => covers::render(image),
        };
        rendered
            .inspect_err(|e| tracing::warn!("cover of {}: {e:#}", candidate.path.display()))
            .ok()
    });
    Ok(Prepared {
        candidate,
        hash,
        title,
        authors,
        meta,
        cover,
        problem,
        locked,
    })
}

enum Outcome {
    Added,
    Updated,
    Relinked,
}

/// An ebook and its audiobook often carry different titles ("Moby-Dick" and
/// "Moby Dick, or The Whale"). When this book has a folder to itself among
/// books of its kind, and the only other book there is of another kind with
/// a title that begins the same way, they are one work.
async fn same_folder_work(
    tx: &mut Transaction<'_, Sqlite>,
    p: &Prepared,
    edition_id: &str,
) -> sqlx::Result<Option<(String, bool)>> {
    let Some(home) = &p.candidate.sidecar_dir else {
        return Ok(None);
    };
    let home_text = home.to_string_lossy().into_owned();
    type Neighbour = (String, String, bool, String, String);
    let neighbours: Vec<Neighbour> = sqlx::query_as(
        "SELECT e.path, w.id, w.locked, w.title, w.authors
         FROM edition e JOIN work w ON w.id = e.work_id
         WHERE e.id != ?1 AND e.kind != ?2 AND e.missing_since IS NULL
           AND (e.path = ?3 OR (e.path > ?4 AND e.path < ?5))",
    )
    .bind(edition_id)
    .bind(p.candidate.kind.as_str())
    .bind(&home_text)
    // The folder itself, or anything under it: a range the index on `path`
    // answers, where a prefix test would read every edition for every book.
    .bind(format!("{home_text}{}", std::path::MAIN_SEPARATOR))
    .bind(format!(
        "{home_text}{}",
        char::from(std::path::MAIN_SEPARATOR as u8 + 1)
    ))
    .fetch_all(&mut **tx)
    .await?;
    let mut found: Option<(String, bool)> = None;
    for (path, work_id, locked, title, authors) in neighbours {
        // Directly in this folder (a file), or the folder itself (an
        // audiobook made of several files); not something further down.
        let path = Path::new(&path);
        if path != home.as_path() && path.parent() != Some(home.as_path()) {
            continue;
        }
        let authors: Vec<String> = serde_json::from_str(&authors).unwrap_or_default();
        if !naming::same_book(&p.title, &p.authors, &title, &authors) {
            continue;
        }
        match &found {
            Some((id, _)) if *id != work_id => return Ok(None), // more than one fits: leave it
            _ => found = Some((work_id, locked)),
        }
    }
    Ok(found)
}

/// Whether somebody said that this edition and one of another work's are
/// different books.
async fn told_apart(
    tx: &mut Transaction<'_, Sqlite>,
    edition_id: &str,
    work_id: &str,
) -> sqlx::Result<bool> {
    let (apart,): (bool,) = sqlx::query_as(
        "SELECT EXISTS (
            SELECT 1 FROM not_a_pair n JOIN edition e
                ON (n.ebook_edition_id = ?1 AND e.id = n.audio_edition_id)
                OR (n.audio_edition_id = ?1 AND e.id = n.ebook_edition_id)
            WHERE e.work_id = ?2)",
    )
    .bind(edition_id)
    .bind(work_id)
    .fetch_one(&mut **tx)
    .await?;
    Ok(apart)
}

async fn find_or_create_work(
    tx: &mut Transaction<'_, Sqlite>,
    p: &Prepared,
    edition_id: &str,
    now: i64,
) -> sqlx::Result<String> {
    let key = naming::match_key(&p.title, &p.authors);
    let authors = serde_json::to_string(&p.authors).unwrap_or_else(|_| "[]".into());
    let existing: Option<(String, bool)> =
        sqlx::query_as("SELECT id, locked FROM work WHERE match_key = ?")
            .bind(&key)
            .fetch_optional(&mut **tx)
            .await?;
    let existing = match existing {
        Some(found) => Some(found),
        None => same_folder_work(tx, p, edition_id).await?,
    };
    let existing = match existing {
        Some((id, _)) if told_apart(tx, edition_id, &id).await? => {
            // Somebody said it is not that book: it stays where it is.
            sqlx::query_as(
                "SELECT w.id, w.locked FROM work w JOIN edition e ON e.work_id = w.id
                 WHERE e.id = ?",
            )
            .bind(edition_id)
            .fetch_optional(&mut **tx)
            .await?
        }
        other => other,
    };
    let Some((work_id, locked)) = existing else {
        let id = new_id();
        sqlx::query(
            "INSERT INTO work (id, title, sort_title, authors, series, series_index, description,
                               language, match_key, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&id)
        .bind(&p.title)
        .bind(naming::sort_title(&p.title))
        .bind(&authors)
        .bind(&p.meta.series)
        .bind(p.meta.series_index)
        .bind(&p.meta.description)
        .bind(&p.meta.language)
        .bind(&key)
        .bind(now)
        .bind(now)
        .execute(&mut **tx)
        .await?;
        return Ok(id);
    };
    if locked {
        // Someone corrected this work by hand; leave it exactly as it is.
        return Ok(work_id);
    }
    let (others,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM edition WHERE work_id = ? AND id != ?")
            .bind(&work_id)
            .bind(edition_id)
            .fetch_one(&mut **tx)
            .await?;
    if others == 0 {
        // This edition is the work's only source: take its metadata whole.
        sqlx::query(
            // A description found by a lookup stays until the file brings its own.
            // Numbered throughout: sqlx counts bare `?` apart from numbered ones.
            "UPDATE work SET title = ?1, sort_title = ?2, authors = ?3, series = ?4,
                             series_index = ?5,
                             description = CASE WHEN ?6 IS NULL AND lookup_key IS NOT NULL
                                                THEN description ELSE ?6 END,
                             language = ?7, updated_at = ?8 WHERE id = ?9",
        )
        .bind(&p.title)
        .bind(naming::sort_title(&p.title))
        .bind(&authors)
        .bind(&p.meta.series)
        .bind(p.meta.series_index)
        .bind(&p.meta.description)
        .bind(&p.meta.language)
        .bind(now)
        .bind(&work_id)
        .execute(&mut **tx)
        .await?;
    } else {
        // Shared with other editions: only fill in what is still blank.
        sqlx::query(
            "UPDATE work SET series = COALESCE(series, ?), series_index = COALESCE(series_index, ?),
                             description = COALESCE(description, ?), language = COALESCE(language, ?),
                             updated_at = ? WHERE id = ?",
        )
        .bind(&p.meta.series)
        .bind(p.meta.series_index)
        .bind(&p.meta.description)
        .bind(&p.meta.language)
        .bind(now)
        .bind(&work_id)
        .execute(&mut **tx)
        .await?;
    }
    Ok(work_id)
}

async fn apply(
    state: &AppState,
    p: Prepared,
    existing_id: Option<String>,
) -> anyhow::Result<Outcome> {
    let now = now_ms();
    let path = p.candidate.path.to_string_lossy().into_owned();
    let kind = p.candidate.kind.as_str();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;

    // A new path whose content matches an edition that is no longer on disk
    // is that edition, moved: keep its id so progress follows the file.
    let mut outcome = Outcome::Updated;
    let edition_id = match existing_id {
        Some(id) => id,
        None => {
            let same_content: Vec<(String, String)> = sqlx::query_as(
                "SELECT id, path FROM edition WHERE file_hash = ? AND kind = ? AND path != ?",
            )
            .bind(&p.hash)
            .bind(kind)
            .bind(&path)
            .fetch_all(&mut *tx)
            .await?;
            match same_content
                .into_iter()
                .find(|(_, old)| !Path::new(old).exists())
            {
                Some((id, _)) => {
                    outcome = Outcome::Relinked;
                    id
                }
                None => {
                    outcome = Outcome::Added;
                    new_id()
                }
            }
        }
    };

    // A cover someone chose by hand stays, whatever the file holds.
    let kept: Option<(bool, bool)> =
        sqlx::query_as("SELECT cover_from_lookup, cover_custom FROM edition WHERE id = ?")
            .bind(&edition_id)
            .fetch_optional(&mut *tx)
            .await?;
    let custom = kept.is_some_and(|(_, custom)| custom);
    let has_cover = custom
        || match &p.cover {
            Some(cover) => {
                let stored = covers::store(&state.config.covers_dir(), &edition_id, cover);
                if let Err(e) = &stored {
                    tracing::warn!("cover of {path}: {e:#}");
                }
                stored.is_ok()
            }
            None => false,
        };
    // A file with no cover of its own keeps one that a lookup found for it.
    let looked_up = !has_cover && kept.is_some_and(|(looked_up, _)| looked_up);
    if !has_cover && !looked_up {
        covers::remove(&state.config.covers_dir(), &edition_id);
    }
    let has_cover = has_cover || looked_up;

    // An edition that was moved to a work by hand stays with that work.
    let pinned: Option<(String,)> =
        sqlx::query_as("SELECT work_id FROM edition WHERE id = ? AND work_locked = 1")
            .bind(&edition_id)
            .fetch_optional(&mut *tx)
            .await?;
    let work_id = match pinned {
        Some((work_id,)) => work_id,
        None => find_or_create_work(&mut tx, &p, &edition_id, now).await?,
    };
    let before: Option<(String,)> = sqlx::query_as("SELECT work_id FROM edition WHERE id = ?")
        .bind(&edition_id)
        .fetch_optional(&mut *tx)
        .await?;
    let narrators = serde_json::to_string(&p.meta.narrators).unwrap_or_else(|_| "[]".into());
    sqlx::query(
        "INSERT INTO edition (id, work_id, kind, path, file_hash, size, mtime, mime, duration_ms,
                              narrators, publisher, published, identifier, has_cover, added_at,
                              updated_at, cover_from_lookup, problem, pages, made_size,
                              locked, missing_since)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT (id) DO UPDATE SET
            work_id = excluded.work_id, path = excluded.path, file_hash = excluded.file_hash,
            size = excluded.size, mtime = excluded.mtime, mime = excluded.mime,
            duration_ms = excluded.duration_ms, narrators = excluded.narrators,
            publisher = excluded.publisher, published = excluded.published,
            identifier = excluded.identifier, has_cover = excluded.has_cover,
            updated_at = excluded.updated_at, missing_since = NULL,
            kosync_digest = CASE WHEN edition.file_hash = excluded.file_hash
                                 THEN edition.kosync_digest END,
            cover_from_lookup = excluded.cover_from_lookup, problem = excluded.problem,
            pages = excluded.pages, made_size = excluded.made_size, locked = excluded.locked",
    )
    .bind(&edition_id)
    .bind(&work_id)
    .bind(kind)
    .bind(&path)
    .bind(&p.hash)
    .bind(p.candidate.size)
    .bind(p.candidate.mtime)
    .bind(&p.meta.mime)
    .bind(p.meta.duration_ms)
    .bind(narrators)
    .bind(&p.meta.publisher)
    .bind(&p.meta.published)
    .bind(&p.meta.identifier)
    .bind(has_cover)
    .bind(now)
    .bind(now)
    .bind(looked_up)
    .bind(p.problem)
    .bind(p.meta.pages)
    .bind(p.meta.made_size)
    .bind(p.locked)
    .execute(&mut *tx)
    .await?;
    // A file whose details changed can belong to another work now. If it
    // was the old work's only book, what people filed under that work
    // (shelves, ratings, collections) follows the book.
    if let Some((before,)) = before.filter(|(before,)| *before != work_id) {
        let (left,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM edition WHERE work_id = ?")
            .bind(&before)
            .fetch_one(&mut *tx)
            .await?;
        if left == 0 {
            absorb(&mut tx, &work_id, &before, now, false).await?;
        }
    }
    // The picture may have changed with the file, so apps should ask again;
    // not when someone chose the work's cover, which no file changes.
    sqlx::query(
        "UPDATE work SET cover_version = ? WHERE id = ? AND NOT EXISTS
            (SELECT 1 FROM edition e WHERE e.work_id = work.id AND e.cover_custom = 1)",
    )
    .bind(now)
    .bind(&work_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query("DELETE FROM audio_track WHERE edition_id = ?")
        .bind(&edition_id)
        .execute(&mut *tx)
        .await?;
    for (idx, track) in p.meta.tracks.iter().enumerate() {
        sqlx::query(
            "INSERT INTO audio_track (edition_id, idx, path, title, size, duration_ms, mime, hash)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(&edition_id)
        .bind(idx as i64)
        .bind(track.path.to_string_lossy().as_ref())
        .bind(&track.title)
        .bind(track.size)
        .bind(track.duration_ms)
        .bind(&track.mime)
        .bind(&track.hash)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM chapter WHERE edition_id = ?")
        .bind(&edition_id)
        .execute(&mut *tx)
        .await?;
    for (idx, chapter) in p.meta.chapters.iter().enumerate() {
        sqlx::query(
            "INSERT INTO chapter (edition_id, idx, title, level, start_ms, href)
             VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(&edition_id)
        .bind(idx as i64)
        .bind(&chapter.title)
        .bind(chapter.level)
        .bind(chapter.start_ms)
        .bind(&chapter.href)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(outcome)
}

/// One work as the pairing pass sees it.
struct PairWork {
    id: String,
    editions: Vec<String>,
    /// Corrected or filed by hand: counted, never changed.
    fixed: bool,
    subtitle: String,
    authors: Vec<String>,
    has_epub: bool,
    has_pdf: bool,
    has_audio: bool,
}

/// Two forms of one book that a scan joins.
#[derive(Clone, Copy, PartialEq)]
enum Forms {
    /// An EPUB and a PDF.
    Books,
    /// A book and its audiobook.
    BookAndAudio,
}

impl PairWork {
    fn has_ebook(&self) -> bool {
        self.has_epub || self.has_pdf
    }

    /// Whether this one takes the other in: it has the first form and lacks the second.
    fn keeps(&self, forms: Forms) -> bool {
        match forms {
            Forms::Books => self.has_epub && !self.has_pdf,
            Forms::BookAndAudio => self.has_ebook() && !self.has_audio,
        }
    }

    fn joins(&self, forms: Forms) -> bool {
        match forms {
            Forms::Books => self.has_pdf && !self.has_epub,
            Forms::BookAndAudio => self.has_audio && !self.has_ebook(),
        }
    }

    /// Whether this one bears on a question about two such forms at all.
    fn matters(&self, forms: Forms) -> bool {
        forms == Forms::BookAndAudio || self.has_ebook()
    }

    fn same_author(&self, other: &PairWork) -> bool {
        self.authors
            .iter()
            .any(|a| other.authors.iter().any(|b| naming::same_person(a, b)))
    }

    fn subtitles_agree(&self, other: &PairWork) -> bool {
        let (a, b) = (&self.subtitle, &other.subtitle);
        a.is_empty() || b.is_empty() || a.starts_with(b.as_str()) || b.starts_with(a.as_str())
    }
}

/// An ebook and its audiobook that sit in different folders under slightly
/// different titles ("Moby-Dick" and "Moby Dick; or, The Whale", by "Herman
/// Melville" and "Melville, Herman") are still one book. After a scan, join
/// such a pair into one work when nothing about it is in doubt:
///
/// - the main titles are the same once subtitles, bracketed notes, case and
///   punctuation are set aside, and the subtitles do not disagree;
/// - both name an author, and one of each is the same person;
/// - one work has only ebooks and the other only audiobooks;
/// - no third work by that author shares the main title (the volumes of a
///   series often do, and then nobody can tell which the audiobook is);
/// - neither has been corrected or filed by hand;
/// - nobody has said that the two are different books.
///
/// The audiobook moves into the ebook's work. An EPUB and a PDF of the same
/// book are joined by the same rules, before that. Returns how many were
/// joined.
pub async fn pair_across_library(state: &AppState) -> sqlx::Result<usize> {
    let books = pair_forms(state, Forms::Books).await?;
    Ok(books + pair_forms(state, Forms::BookAndAudio).await?)
}

async fn pair_forms(state: &AppState, forms: Forms) -> sqlx::Result<usize> {
    type Row = (String, bool, String, String, i64, i64, i64, i64, String);
    let refused = crate::pairs::refused(&state.db).await?;
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT w.id, w.locked, w.title, w.authors,
                SUM(e.kind = 'epub'), SUM(e.kind = 'pdf'), SUM(e.kind = 'audio'),
                SUM(e.work_locked), json_group_array(e.id)
         FROM work w JOIN edition e ON e.work_id = w.id
         WHERE e.missing_since IS NULL
         GROUP BY w.id",
    )
    .fetch_all(&state.db)
    .await?;
    let mut by_title: HashMap<String, Vec<PairWork>> = HashMap::new();
    for (id, locked, title, authors, epubs, pdfs, audio, filed, editions) in rows {
        let (main, subtitle) = naming::title_parts(&title);
        // Very short titles ("It", "Us") collide too easily.
        if main.chars().count() < 3 {
            continue;
        }
        by_title.entry(main).or_default().push(PairWork {
            id,
            editions: serde_json::from_str(&editions).unwrap_or_default(),
            fixed: locked || filed > 0,
            subtitle,
            authors: serde_json::from_str(&authors).unwrap_or_default(),
            has_epub: epubs > 0,
            has_pdf: pdfs > 0,
            has_audio: audio > 0,
        });
    }

    let mut pairs: Vec<(String, String)> = Vec::new();
    for works in by_title.values() {
        if works.len() < 2 {
            continue;
        }
        for ebook in works.iter().filter(|w| w.keeps(forms)) {
            // Everything else under this title by the same author.
            let kin: Vec<&PairWork> = works
                .iter()
                .filter(|w| w.id != ebook.id && w.matters(forms) && w.same_author(ebook))
                .collect();
            let [audio] = kin[..] else { continue };
            if audio.joins(forms)
                && !audio.fixed
                && !ebook.fixed
                && ebook.subtitles_agree(audio)
                && !ebook.editions.iter().any(|e| {
                    audio
                        .editions
                        .iter()
                        .any(|a| refused.contains(&(e.clone(), a.clone())))
                })
            {
                pairs.push((ebook.id.clone(), audio.id.clone()));
            }
        }
    }
    if pairs.is_empty() {
        return Ok(0);
    }
    // The same order every time, whatever order the map gave them in.
    pairs.sort();

    let now = now_ms();
    let mut tx = state.db.begin_with("BEGIN IMMEDIATE").await?;
    for (keep, gone) in &pairs {
        absorb(&mut tx, keep, gone, now, false).await?;
    }
    tx.commit().await?;
    Ok(pairs.len())
}

/// What a book's own file says about it.
pub struct OwnDetails {
    pub title: String,
    pub authors: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub description: Option<String>,
    pub language: Option<String>,
}

/// Read one edition's file again, as a scan would, for the details a work
/// made from it alone should carry. `None` when the file is no longer where
/// the library has it.
pub async fn own_details(
    state: &AppState,
    edition_path: &str,
) -> anyhow::Result<Option<OwnDetails>> {
    let roots = state.config.library_dirs.clone();
    let pdfium = state.config.pdfium_lib_path.clone();
    let converted = state.config.converted_dir();
    let wanted = PathBuf::from(edition_path);
    tokio::task::spawn_blocking(move || {
        for root in roots {
            if !wanted.starts_with(&root) {
                continue;
            }
            // Found the way a scan finds it, so that folder audiobooks,
            // sidecar files and names taken from folders all come out the same.
            let Some(candidate) = discover(&root).into_iter().find(|c| c.path == wanted) else {
                continue;
            };
            let p = prepare(candidate, pdfium, &converted)?;
            return Ok(Some(OwnDetails {
                title: p.title,
                authors: p.authors,
                series: p.meta.series,
                series_index: p.meta.series_index,
                description: p.meta.description,
                language: p.meta.language,
            }));
        }
        Ok(None)
    })
    .await?
}

/// Fold the work `gone` into the work `keep`: its editions move over, its
/// details fill any gaps, and what people said about it (collections,
/// shelves, ratings) follows unless they have already said something about
/// `keep`. With `pin`, the editions stay there through later scans.
pub(crate) async fn absorb(
    tx: &mut sqlx::SqliteConnection,
    keep: &str,
    gone: &str,
    now: i64,
    pin: bool,
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE edition SET work_id = ?, updated_at = ?, work_locked = MAX(work_locked, ?)
         WHERE work_id = ?",
    )
    .bind(keep)
    .bind(now)
    .bind(pin)
    .bind(gone)
    .execute(&mut *tx)
    .await?;
    // The ebook's details stand; the audiobook's fill any gaps.
    sqlx::query(
        "UPDATE work SET
            series = COALESCE(series, (SELECT series FROM work WHERE id = ?1)),
            series_index = COALESCE(series_index, (SELECT series_index FROM work WHERE id = ?1)),
            description = COALESCE(description, (SELECT description FROM work WHERE id = ?1)),
            language = COALESCE(language, (SELECT language FROM work WHERE id = ?1)),
            updated_at = ?2
         WHERE id = ?3",
    )
    .bind(gone)
    .bind(now)
    .bind(keep)
    .execute(&mut *tx)
    .await?;
    // Collections that held the audiobook now hold the joined work.
    let holding: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, user_id, work_ids FROM collection WHERE deleted = 0 AND instr(work_ids, ?) > 0",
    )
    .bind(gone)
    .fetch_all(&mut *tx)
    .await?;
    for (collection_id, user_id, work_ids) in holding {
        let ids: Vec<String> = serde_json::from_str(&work_ids).unwrap_or_default();
        let mut joined: Vec<String> = Vec::with_capacity(ids.len());
        for id in ids {
            let id = if id == gone { keep.to_string() } else { id };
            if !joined.contains(&id) {
                joined.push(id);
            }
        }
        sqlx::query(
            "UPDATE collection SET work_ids = ?, updated_at = MAX(updated_at, ?),
                                   server_updated_at = ?, device_id = NULL
             WHERE id = ?",
        )
        .bind(serde_json::to_string(&joined).unwrap_or_else(|_| "[]".into()))
        .bind(now)
        .bind(now)
        .bind(&collection_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO change_log (user_id, entity, entity_id, op, device_id, created_at)
             VALUES (?, 'collection', ?, 'upsert', NULL, ?)",
        )
        .bind(&user_id)
        .bind(&collection_id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    // What people said about the work that goes away moves to the one
    // that stays, unless they have already said something about that.
    let movers: Vec<(String,)> = sqlx::query_as(
        "SELECT user_id FROM book_state WHERE work_id = ?1
         AND user_id NOT IN (SELECT user_id FROM book_state WHERE work_id = ?2)",
    )
    .bind(gone)
    .bind(keep)
    .fetch_all(&mut *tx)
    .await?;
    for (user_id,) in movers {
        sqlx::query(
            "UPDATE book_state SET work_id = ?1, server_updated_at = ?2
             WHERE work_id = ?3 AND user_id = ?4",
        )
        .bind(keep)
        .bind(now)
        .bind(gone)
        .bind(&user_id)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "INSERT INTO change_log (user_id, entity, entity_id, op, device_id, created_at)
             VALUES (?, 'state', ?, 'upsert', NULL, ?)",
        )
        .bind(&user_id)
        .bind(keep)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    }
    sqlx::query("DELETE FROM work WHERE id = ?")
        .bind(gone)
        .execute(&mut *tx)
        .await?;
    Ok(())
}

/// After a scan: drop works left without editions and pick each work's cover.
pub async fn tidy(state: &AppState) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM work WHERE NOT EXISTS (SELECT 1 FROM edition e WHERE e.work_id = work.id)",
    )
    .execute(&state.db)
    .await?;
    // Prefer a book cover to the (usually square) audiobook one.
    sqlx::query(
        "UPDATE work SET cover_edition_id = (
            SELECT e.id FROM edition e
            WHERE e.work_id = work.id AND e.has_cover = 1 AND e.missing_since IS NULL
            ORDER BY CASE e.kind WHEN 'epub' THEN 0 WHEN 'pdf' THEN 1 ELSE 2 END, e.added_at, e.id
            LIMIT 1)",
    )
    .execute(&state.db)
    .await?;
    Ok(())
}

/// Scan every library folder once. With `force`, unchanged files are re-read too.
pub async fn scan(state: &AppState, force: bool) -> anyhow::Result<ScanSummary> {
    let started = Instant::now();
    let mut summary = ScanSummary::default();

    type Known = (String, String, i64, i64, Option<i64>);
    let known: Vec<Known> =
        sqlx::query_as("SELECT id, path, size, mtime, missing_since FROM edition")
            .fetch_all(&state.db)
            .await?;
    let mut by_path: HashMap<String, Known> =
        known.iter().cloned().map(|k| (k.1.clone(), k)).collect();
    let mut seen: HashSet<String> = HashSet::new();
    let mut unreadable_roots: Vec<PathBuf> = Vec::new();

    for root in &state.config.library_dirs {
        let root_for_walk = root.clone();
        let candidates = tokio::task::spawn_blocking(move || {
            std::fs::read_dir(&root_for_walk).map(|_| discover(&root_for_walk))
        })
        .await?;
        let candidates = match candidates {
            Ok(c) => c,
            Err(e) => {
                tracing::warn!("library folder {} is not readable: {e}", root.display());
                unreadable_roots.push(root.clone());
                continue;
            }
        };
        // An empty folder that used to hold books is almost certainly an
        // unmounted share, not a deleted library: leave the index alone.
        if candidates.is_empty() && known.iter().any(|k| Path::new(&k.1).starts_with(root)) {
            tracing::warn!(
                "library folder {} is empty but had books before; keeping its index",
                root.display()
            );
            unreadable_roots.push(root.clone());
            continue;
        }
        summary.found += candidates.len();

        // Sort out what needs reading at all; an unchanged file costs nothing.
        let mut to_read = Vec::new();
        for candidate in candidates {
            let path = candidate.path.to_string_lossy().into_owned();
            let existing = by_path.remove(&path);
            if let Some((id, _, size, mtime, missing)) = &existing {
                seen.insert(id.clone());
                if !force && *size == candidate.size && *mtime == candidate.mtime {
                    if missing.is_some() {
                        sqlx::query("UPDATE edition SET missing_since = NULL WHERE id = ?")
                            .bind(id)
                            .execute(&state.db)
                            .await?;
                        summary.updated += 1;
                    } else {
                        summary.unchanged += 1;
                    }
                    continue;
                }
            }
            to_read.push((path, candidate, existing.map(|e| e.0)));
        }

        // Reading metadata and covers is the slow part, so several files are
        // read at once; results are stored one by one, in the same order.
        let workers = std::thread::available_parallelism().map_or(2, |n| n.get().min(8));
        let pdfium = state.config.pdfium_lib_path.clone();
        let converted = state.config.converted_dir();
        let mut prepared = futures_util::stream::iter(to_read)
            .map(|(path, candidate, existing)| {
                let (pdfium, converted) = (pdfium.clone(), converted.clone());
                async move {
                    let result =
                        tokio::task::spawn_blocking(move || prepare(candidate, pdfium, &converted))
                            .await
                            .map_err(anyhow::Error::from)
                            .and_then(|r| r);
                    (path, existing, result)
                }
            })
            .buffered(workers);
        while let Some((path, existing, prepared)) = prepared.next().await {
            let result = match prepared {
                Ok(p) => apply(state, p, existing).await,
                Err(e) => Err(e),
            };
            match result {
                Ok(Outcome::Added) => summary.added += 1,
                Ok(Outcome::Updated) => summary.updated += 1,
                Ok(Outcome::Relinked) => summary.relinked += 1,
                Err(e) => {
                    summary.errors += 1;
                    tracing::warn!("scanning {path}: {e:#}");
                }
            }
        }
    }

    // Whatever is left in `by_path` was not found on disk this time.
    let now = now_ms();
    for (id, path, _, _, missing) in by_path.into_values() {
        if missing.is_some() || seen.contains(&id) {
            continue;
        }
        if unreadable_roots
            .iter()
            .any(|r| Path::new(&path).starts_with(r))
        {
            continue;
        }
        // Relinked editions have a new path by now; only flag rows still
        // pointing at the vanished one.
        let done = sqlx::query(
            "UPDATE edition SET missing_since = ? WHERE id = ? AND path = ? AND missing_since IS NULL",
        )
        .bind(now)
        .bind(&id)
        .bind(&path)
        .execute(&state.db)
        .await?;
        summary.missing += done.rows_affected() as usize;
    }

    if state.config.pair_formats {
        summary.paired = pair_across_library(state).await?;
    }
    tidy(state).await?;
    comics::tidy(state).await?;
    convert::tidy(state).await?;
    if state.config.kosync_enabled {
        crate::kosync::fill_digests(state).await?;
    }
    if summary.changed() {
        let version = db::bump_library_version(&state.db).await?;
        let _ = state.events.send(Event::Library { version });
    }
    if state.config.metadata_lookup {
        state.lookup.trigger.notify_one();
    }
    summary.duration_ms = started.elapsed().as_millis() as u64;
    Ok(summary)
}

/// Run a scan and record its outcome in the shared status. Returns `false`
/// if a scan was already running.
pub async fn run_scan(state: &AppState, force: bool) -> bool {
    {
        let mut status = state.scan_status.lock().unwrap();
        if status.running {
            return false;
        }
        status.running = true;
        status.last_started_at = Some(now_ms());
    }
    let result = scan(state, force).await;
    let mut status = state.scan_status.lock().unwrap();
    status.running = false;
    status.last_finished_at = Some(now_ms());
    match result {
        Ok(summary) => {
            tracing::info!(?summary, "library scan finished");
            if summary.found == 0 {
                tracing::warn!(
                    "no books were found in {:?}: check that the library path points at the \
                     folder that holds your EPUB, PDF and audiobook files, and that the \
                     server's user may read it",
                    state.config.library_dirs
                );
            }
            status.last_error = None;
            status.last_summary = Some(summary);
        }
        Err(e) => {
            tracing::error!("library scan failed: {e:#}");
            status.last_error = Some(format!("{e:#}"));
        }
    }
    true
}

/// Background task: scan at start-up, then whenever triggered (by the file
/// watcher or the API) or when the periodic interval passes.
pub async fn background_loop(state: AppState) {
    let interval = match state.config.scan_interval_hours {
        0 => None,
        hours => Some(Duration::from_secs(hours * 3600)),
    };
    loop {
        run_scan(&state, false).await;
        match interval {
            Some(d) => {
                let _ = tokio::time::timeout(d, state.scan_trigger.notified()).await;
            }
            None => state.scan_trigger.notified().await,
        }
    }
}

/// Watch the library folders and trigger a scan once changes settle.
/// Returns the watcher, which must be kept alive. Network shares often do
/// not deliver change events; the periodic scan covers those.
pub fn watch(state: AppState) -> anyhow::Result<notify::RecommendedWatcher> {
    use notify::{EventKind, RecursiveMode, Watcher};

    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
        if let Ok(event) = event {
            if !matches!(event.kind, EventKind::Access(_)) {
                let _ = tx.send(());
            }
        }
    })
    .context("creating file watcher")?;
    for dir in &state.config.library_dirs {
        if let Err(e) = watcher.watch(dir, RecursiveMode::Recursive) {
            tracing::warn!("cannot watch {}: {e}", dir.display());
        }
    }
    tokio::spawn(async move {
        const QUIET: Duration = Duration::from_secs(10);
        while rx.recv().await.is_some() {
            // Wait until nothing has changed for a while (a copy in progress
            // produces a stream of events).
            while let Ok(Some(())) = tokio::time::timeout(QUIET, rx.recv()).await {}
            state.scan_trigger.notify_one();
        }
    });
    Ok(watcher)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(root: &Path, rel: &str) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    #[test]
    fn disc_folders() {
        assert!(is_disc_folder("CD 1"));
        assert!(is_disc_folder("disc02"));
        assert!(is_disc_folder("Part_3"));
        assert!(!is_disc_folder("Partners"));
        assert!(!is_disc_folder("CD"));
    }

    #[test]
    fn discovery_groups_audio_sensibly() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(root, "loose.epub");
        touch(root, "loose one.mp3");
        touch(root, "loose two.mp3");
        touch(root, "Author/Book/book.epub");
        touch(root, "Author/Book/book.pdf");
        touch(root, "Author/Book/notes.txt");
        touch(root, "Author/Audio Book/02.mp3");
        touch(root, "Author/Audio Book/01.mp3");
        touch(root, "Author/Audio Book/10.mp3");
        touch(root, "Author/Audio Book/cover.jpg");
        touch(root, "Author/Discs/CD 1/01.mp3");
        touch(root, "Author/Discs/CD 2/01.mp3");
        touch(root, "Author/standalone.mp3");
        touch(root, "Author/Single/whole.m4b");
        touch(root, "Author/Two/part1.m4b");
        touch(root, "Author/Two/part2.m4b");
        touch(root, ".hidden/secret.epub");
        touch(root, "@eaDir/thumb.pdf");

        let found = discover(root);
        let describe = |c: &Candidate| {
            let rel = c
                .path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            format!("{}:{}:{}", c.kind.as_str(), rel, c.tracks.len())
        };
        let mut got: Vec<String> = found.iter().map(describe).collect();
        got.sort();
        let mut want = vec![
            "epub:loose.epub:0",
            "audio:loose one.mp3:1",
            "audio:loose two.mp3:1",
            "epub:Author/Book/book.epub:0",
            "pdf:Author/Book/book.pdf:0",
            "audio:Author/Audio Book:3",
            "audio:Author/Discs:2",
            "audio:Author/standalone.mp3:1",
            "audio:Author/Single/whole.m4b:1",
            "audio:Author/Two/part1.m4b:1",
            "audio:Author/Two/part2.m4b:1",
        ];
        want.sort();
        assert_eq!(got, want);

        let book = found
            .iter()
            .find(|c| c.path.ends_with("Audio Book"))
            .unwrap();
        let names: Vec<_> = book
            .tracks
            .iter()
            .map(|t| t.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["01.mp3", "02.mp3", "10.mp3"]);
        assert!(book.is_folder);
        assert_eq!(book.size, 3);
    }
}

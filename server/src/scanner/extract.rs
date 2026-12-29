//! Reading metadata, covers and chapters out of book and audio files.
//! Everything here is blocking and lenient: a broken file yields whatever
//! could be read rather than an error wherever possible.

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
};

use anyhow::Context;
use lofty::{
    file::{AudioFile, TaggedFileExt},
    tag::{Accessor, ItemKey, Tag},
};
use sha2::{Digest, Sha256};

use super::naming::natural_cmp;

#[derive(Debug, Default, Clone)]
pub struct ChapterInfo {
    pub title: String,
    pub level: i64,
    pub start_ms: Option<i64>,
    pub href: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TrackInfo {
    pub path: PathBuf,
    pub title: Option<String>,
    pub size: i64,
    pub duration_ms: i64,
    pub mime: String,
    /// Fingerprint of this file, `None` if it could not be read.
    pub hash: Option<String>,
}

/// Cover art before normalisation.
pub enum Cover {
    Encoded(Vec<u8>),
    Decoded(image::DynamicImage),
}

#[derive(Default)]
pub struct Extracted {
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub narrators: Vec<String>,
    pub series: Option<String>,
    pub series_index: Option<f64>,
    pub description: Option<String>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    pub published: Option<String>,
    pub identifier: Option<String>,
    pub duration_ms: Option<i64>,
    /// Pages of a PDF.
    pub pages: Option<i64>,
    /// Size of the PDF or EPUB that a file of another kind is handed out as.
    pub made_size: Option<i64>,
    pub mime: Option<String>,
    pub cover: Option<Cover>,
    pub chapters: Vec<ChapterInfo>,
    pub tracks: Vec<TrackInfo>,
}

fn clean(s: impl AsRef<str>) -> Option<String> {
    let t = s.as_ref().trim().trim_matches('\0').trim();
    (!t.is_empty()).then(|| t.to_string())
}

/// Split "A; B & C" style multi-person fields.
fn split_people(s: &str) -> Vec<String> {
    s.split([';', '/', '&'])
        .flat_map(|p| p.split(" and "))
        .filter_map(clean)
        .collect()
}

pub fn audio_mime(path: &Path) -> String {
    match path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .as_deref()
    {
        Some("m4b") | Some("m4a") | Some("mp4") => "audio/mp4",
        Some("mp3") => "audio/mpeg",
        Some("flac") => "audio/flac",
        Some("opus") | Some("ogg") | Some("oga") => "audio/ogg",
        Some("aac") => "audio/aac",
        Some("wav") => "audio/wav",
        _ => "application/octet-stream",
    }
    .to_string()
}

// ------------------------------------------------------------------ hashing

const HASH_CHUNK: u64 = 64 * 1024;

/// A quick fingerprint: size plus the first and last 64 KiB. Reading whole
/// multi-gigabyte audiobooks off a NAS on every scan would be far too slow.
pub fn quick_hash(path: &Path) -> anyhow::Result<String> {
    let mut file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let size = file.metadata()?.len();
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());
    let mut buf = vec![0u8; HASH_CHUNK as usize];
    let n = read_up_to(&mut file, &mut buf)?;
    hasher.update(&buf[..n]);
    if size > HASH_CHUNK * 2 {
        file.seek(SeekFrom::End(-(HASH_CHUNK as i64)))?;
        let n = read_up_to(&mut file, &mut buf)?;
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn read_up_to(file: &mut File, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut total = 0;
    while total < buf.len() {
        match file.read(&mut buf[total..])? {
            0 => break,
            n => total += n,
        }
    }
    Ok(total)
}

/// Fingerprint of a multi-file audiobook: independent of the folder's name
/// and location, so a moved or renamed folder is still recognised.
pub fn quick_hash_many(paths: &[PathBuf]) -> anyhow::Result<String> {
    if let [single] = paths {
        return quick_hash(single);
    }
    let mut hasher = Sha256::new();
    for p in paths {
        hasher.update(quick_hash(p)?.as_bytes());
    }
    Ok(hex::encode(hasher.finalize()))
}

// --------------------------------------------------------------------- EPUB

pub fn extract_epub(path: &Path) -> anyhow::Result<Extracted> {
    let mut doc = epub::doc::EpubDoc::new(path)
        .map_err(|e| anyhow::anyhow!("reading EPUB {}: {e}", path.display()))?;
    // A package that lists nothing to read opens as a blank book.
    anyhow::ensure!(
        !doc.spine.is_empty(),
        "reading EPUB {}: it has no chapters",
        path.display()
    );
    let value =
        |doc: &epub::doc::EpubDoc<_>, key: &str| doc.mdata(key).and_then(|m| clean(&m.value));

    let mut out = Extracted {
        title: value(&doc, "title"),
        description: value(&doc, "description"),
        language: value(&doc, "language"),
        publisher: value(&doc, "publisher"),
        published: value(&doc, "date"),
        mime: Some("application/epub+zip".into()),
        ..Default::default()
    };

    for item in doc.metadata.iter().filter(|m| m.property == "creator") {
        // Keep authors; skip creators explicitly marked as something else
        // (illustrator, translator...).
        let role = item
            .refinement("role")
            .map(|r| r.value.to_ascii_lowercase());
        if role.as_deref().is_none_or(|r| r == "aut") {
            out.authors.extend(clean(&item.value));
        }
    }
    if out.authors.is_empty() {
        out.authors = doc
            .metadata
            .iter()
            .filter(|m| m.property == "creator")
            .filter_map(|m| clean(&m.value))
            .collect();
    }

    // Series: Calibre's convention first, then EPUB 3 collections.
    if let Some(series) = value(&doc, "calibre:series") {
        out.series = Some(series);
        out.series_index = value(&doc, "calibre:series_index").and_then(|v| v.parse().ok());
    } else if let Some(collection) = doc.mdata("belongs-to-collection") {
        out.series = clean(&collection.value);
        out.series_index = collection
            .refinement("group-position")
            .and_then(|r| r.value.trim().parse().ok());
    }

    let identifiers: Vec<String> = doc
        .metadata
        .iter()
        .filter(|m| m.property == "identifier")
        .filter_map(|m| clean(&m.value))
        .collect();
    out.identifier = identifiers
        .iter()
        .find(|i| i.to_ascii_lowercase().contains("isbn"))
        .or(identifiers.first())
        .cloned();

    fn walk(points: &[epub::doc::NavPoint], level: i64, out: &mut Vec<ChapterInfo>) {
        for p in points {
            out.push(ChapterInfo {
                title: p.label.trim().to_string(),
                level,
                start_ms: None,
                href: Some(p.content.to_string_lossy().replace('\\', "/")),
            });
            walk(&p.children, level + 1, out);
        }
    }
    walk(&doc.toc, 0, &mut out.chapters);
    if out.chapters.is_empty() {
        // An EPUB 3 need not have the older kind of contents.
        let lines = crate::epubnav::contents(path).unwrap_or_else(|e| {
            tracing::debug!("the contents of {} were not read: {e:#}", path.display());
            Vec::new()
        });
        out.chapters = lines
            .into_iter()
            .map(|(title, level, href)| ChapterInfo {
                title,
                level,
                start_ms: None,
                href: Some(href),
            })
            .collect();
    }

    out.cover = doc.get_cover().map(|(bytes, _mime)| Cover::Encoded(bytes));
    Ok(out)
}

// -------------------------------------------------------------------- audio

struct AudioFileInfo {
    duration_ms: i64,
    title: Option<String>,
    album: Option<String>,
    artist: Option<String>,
    album_artist: Option<String>,
    composer: Option<String>,
    comment: Option<String>,
    publisher: Option<String>,
    date: Option<String>,
    language: Option<String>,
    series: Option<String>,
    series_index: Option<f64>,
    picture: Option<Vec<u8>>,
}

fn read_audio_file(path: &Path) -> anyhow::Result<AudioFileInfo> {
    let tagged = lofty::read_from_path(path)
        .map_err(|e| anyhow::anyhow!("reading audio {}: {e}", path.display()))?;
    let duration_ms = tagged.properties().duration().as_millis() as i64;
    let tag: Option<&Tag> = tagged.primary_tag().or_else(|| tagged.first_tag());
    let text = |key: ItemKey| tag.and_then(|t| t.get_string(key)).and_then(clean);
    Ok(AudioFileInfo {
        duration_ms,
        title: tag.and_then(|t| t.title()).and_then(clean),
        album: tag.and_then(|t| t.album()).and_then(clean),
        artist: tag.and_then(|t| t.artist()).and_then(clean),
        album_artist: text(ItemKey::AlbumArtist),
        composer: text(ItemKey::Composer),
        comment: text(ItemKey::Description)
            .or_else(|| tag.and_then(|t| t.comment()).and_then(clean)),
        publisher: text(ItemKey::Publisher).or_else(|| text(ItemKey::Label)),
        date: text(ItemKey::RecordingDate).or_else(|| text(ItemKey::Year)),
        language: text(ItemKey::Language),
        series: text(ItemKey::Movement).or_else(|| text(ItemKey::ContentGroup)),
        series_index: text(ItemKey::MovementNumber).and_then(|v| v.parse().ok()),
        picture: tag
            .and_then(|t| t.pictures().first())
            .map(|p| p.data().to_vec()),
    })
}

fn ffprobe_available() -> bool {
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(|| {
        Command::new("ffprobe")
            .arg("-version")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    })
}

/// Embedded chapter markers via ffprobe, when it is installed: the fallback
/// for containers `chapters.rs` does not parse (Ogg, FLAC...). Returns
/// nothing rather than failing.
fn ffprobe_chapters(path: &Path) -> Vec<ChapterInfo> {
    if !ffprobe_available() {
        return vec![];
    }
    let Ok(output) = Command::new("ffprobe")
        .args(["-v", "quiet", "-print_format", "json", "-show_chapters"])
        .arg(path)
        .output()
    else {
        return vec![];
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
        return vec![];
    };
    json["chapters"]
        .as_array()
        .map(|chapters| {
            chapters
                .iter()
                .enumerate()
                .filter_map(|(i, c)| {
                    let start: f64 = c["start_time"].as_str()?.parse().ok()?;
                    Some(ChapterInfo {
                        title: c["tags"]["title"]
                            .as_str()
                            .and_then(clean)
                            .unwrap_or_else(|| format!("Chapter {}", i + 1)),
                        level: 0,
                        start_ms: Some((start * 1000.0).round() as i64),
                        href: None,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn sidecar_cover(dir: &Path) -> Option<Vec<u8>> {
    let mut candidates: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            let ext = p
                .extension()
                .map(|e| e.to_string_lossy().to_ascii_lowercase());
            matches!(ext.as_deref(), Some("jpg" | "jpeg" | "png" | "webp"))
        })
        .collect();
    // Prefer the conventional names, then anything else.
    candidates.sort_by_key(|p| {
        let stem = p
            .file_stem()
            .map(|s| s.to_string_lossy().to_ascii_lowercase());
        match stem.as_deref() {
            Some("cover") => 0,
            Some("folder") => 1,
            _ => 2,
        }
    });
    candidates.first().and_then(|p| std::fs::read(p).ok())
}

/// Read an audiobook made of one or more files (already in playing order).
pub fn extract_audio(files: &[PathBuf], is_folder: bool) -> anyhow::Result<Extracted> {
    let mut out = Extracted::default();
    let mut first: Option<AudioFileInfo> = None;
    let mut total_ms = 0i64;
    let mut last_error = None;

    for path in files {
        let size = std::fs::metadata(path).map(|m| m.len() as i64).unwrap_or(0);
        let info = match read_audio_file(path) {
            Ok(info) => Some(info),
            Err(e) => {
                last_error = Some(e);
                None
            }
        };
        let duration_ms = info.as_ref().map(|i| i.duration_ms).unwrap_or(0);
        let title = info.as_ref().and_then(|i| i.title.clone());
        if files.len() > 1 {
            out.chapters.push(ChapterInfo {
                title: title.clone().unwrap_or_else(|| {
                    path.file_stem()
                        .map(|s| s.to_string_lossy().into_owned())
                        .unwrap_or_default()
                }),
                level: 0,
                start_ms: Some(total_ms),
                href: None,
            });
        }
        out.tracks.push(TrackInfo {
            path: path.clone(),
            title,
            size,
            duration_ms,
            mime: audio_mime(path),
            hash: quick_hash(path).ok(),
        });
        total_ms += duration_ms;
        if first.is_none() {
            first = info;
        }
    }

    let Some(info) = first else {
        return Err(last_error.unwrap_or_else(|| anyhow::anyhow!("no readable audio files")));
    };
    out.duration_ms = Some(total_ms);
    out.mime = files.first().map(|p| audio_mime(p));

    // Audiobook tagging convention: album = book, artist = author,
    // composer = narrator. A single untagged-album file falls back to its title.
    out.title = info
        .album
        .clone()
        .or_else(|| if is_folder { None } else { info.title.clone() });
    let author = info.album_artist.clone().or(info.artist.clone());
    out.authors = author.as_deref().map(split_people).unwrap_or_default();
    out.narrators = info
        .composer
        .as_deref()
        .map(split_people)
        .unwrap_or_default();
    out.description = info.comment;
    out.publisher = info.publisher;
    out.published = info.date;
    out.language = info.language;
    out.series = info.series;
    out.series_index = info.series_index;

    if files.len() == 1 {
        // Read chapter markers ourselves; fall back to ffprobe, where it is
        // installed, for formats we do not parse.
        out.chapters = super::chapters::read(&files[0])
            .into_iter()
            .enumerate()
            .map(|(i, (start_ms, title))| ChapterInfo {
                title: clean(&title).unwrap_or_else(|| format!("Chapter {}", i + 1)),
                level: 0,
                start_ms: Some(start_ms),
                href: None,
            })
            .collect();
        if out.chapters.is_empty() {
            out.chapters = ffprobe_chapters(&files[0]);
        }
    }
    out.cover = info
        .picture
        .or_else(|| {
            files
                .first()
                .and_then(|f| f.parent())
                .and_then(sidecar_cover)
        })
        .map(Cover::Encoded);
    Ok(out)
}

/// Put the files of a multi-file audiobook in playing order.
pub fn order_tracks(files: &mut [PathBuf]) {
    files.sort_by(|a, b| natural_cmp(&a.to_string_lossy(), &b.to_string_lossy()));
}

// ---------------------------------------------------------------------- PDF

#[cfg(feature = "pdf")]
mod pdf {
    use super::*;
    use pdfium_render::prelude::*;
    use std::sync::Mutex;

    /// Bind to PDFium once. `None` when the library is not installed.
    fn pdfium(lib_path: Option<&Path>) -> Option<&'static Mutex<Pdfium>> {
        static PDFIUM: OnceLock<Option<Mutex<Pdfium>>> = OnceLock::new();
        PDFIUM
            .get_or_init(|| {
                let bindings = match lib_path {
                    Some(p) => Pdfium::bind_to_library(p),
                    None => {
                        Pdfium::bind_to_library(Pdfium::pdfium_platform_library_name_at_path("./"))
                            .or_else(|_| Pdfium::bind_to_system_library())
                    }
                };
                match bindings {
                    Ok(b) => Some(Mutex::new(Pdfium::new(b))),
                    Err(e) => {
                        tracing::warn!(
                            "PDFium is not available ({e}); PDFs will be listed without covers. \
                             Set PDFIUM_LIB_PATH to the library to enable them."
                        );
                        None
                    }
                }
            })
            .as_ref()
    }

    /// `Ok(false)` when PDFium is not installed and nothing was read.
    pub fn extract(
        path: &Path,
        lib_path: Option<&Path>,
        out: &mut Extracted,
    ) -> anyhow::Result<bool> {
        let Some(lock) = pdfium(lib_path) else {
            return Ok(false);
        };
        let pdfium = lock.lock().unwrap_or_else(|e| e.into_inner());
        let doc = pdfium
            .load_pdf_from_file(path, None)
            .map_err(|e| anyhow::anyhow!("reading PDF {}: {e}", path.display()))?;

        let meta = doc.metadata();
        let tag = |t| meta.get(t).and_then(|v| clean(v.value()));
        out.title = tag(PdfDocumentMetadataTagType::Title);
        out.authors = tag(PdfDocumentMetadataTagType::Author)
            .map(|a| split_people(&a))
            .unwrap_or_default();
        out.description = tag(PdfDocumentMetadataTagType::Subject);
        out.pages = Some(doc.pages().len() as i64);

        for bookmark in doc.bookmarks().iter() {
            let Some(title) = bookmark.title().and_then(clean) else {
                continue;
            };
            let mut level = 0;
            let mut parent = bookmark.parent();
            while let Some(p) = parent {
                level += 1;
                parent = p.parent();
            }
            let page = bookmark.destination().and_then(|d| d.page_index().ok());
            out.chapters.push(ChapterInfo {
                title,
                level,
                start_ms: None,
                href: page.map(|p| format!("#page={}", p as u32 + 1)),
            });
        }

        if let Ok(page) = doc.pages().first() {
            let config = PdfRenderConfig::new()
                .set_target_width(1200)
                .set_maximum_height(1800);
            if let Ok(image) = page.render_with_config(&config).and_then(|b| b.as_image()) {
                out.cover = Some(Cover::Decoded(image));
            }
        }
        Ok(true)
    }

    /// The words of every page, in order. `None` when PDFium is not installed.
    pub fn text(path: &Path, lib_path: Option<&Path>) -> anyhow::Result<Option<Vec<String>>> {
        let Some(lock) = pdfium(lib_path) else {
            return Ok(None);
        };
        const AT_ONCE: usize = 50;
        let mut out = Vec::new();
        loop {
            // Let go of now and then: a long book must not hold up covers and scans.
            let pdfium = lock.lock().unwrap_or_else(|e| e.into_inner());
            let doc = pdfium
                .load_pdf_from_file(path, None)
                .map_err(|e| anyhow::anyhow!("reading PDF {}: {e}", path.display()))?;
            let before = out.len();
            for page in doc.pages().iter().skip(before).take(AT_ONCE) {
                out.push(page.text().map(|t| t.all()).unwrap_or_default());
            }
            if out.len() - before < AT_ONCE {
                return Ok(Some(out));
            }
        }
    }
}

/// The words of every page of a PDF, in order; pages that are pictures have none.
pub fn pdf_text(path: &Path, pdfium_lib_path: Option<&Path>) -> anyhow::Result<Vec<String>> {
    #[cfg(feature = "pdf")]
    if let Some(pages) = pdf::text(path, pdfium_lib_path)? {
        return Ok(pages);
    }
    let _ = pdfium_lib_path;
    // Less exact about the spaces between words, and only for a machine without PDFium.
    let doc = lopdf::Document::load(path)?;
    let numbers: Vec<u32> = doc.get_pages().keys().copied().collect();
    Ok(numbers
        .into_iter()
        .map(|n| doc.extract_text(&[n]).unwrap_or_default())
        .collect())
}

/// Title, author and page count without PDFium, for machines that do not
/// have it (a development Mac, a build without the `pdf` feature). No cover
/// and no table of contents. Failing here does not make the file a bad PDF:
/// this reader is the less forgiving of the two.
fn extract_pdf_plainly(path: &Path, out: &mut Extracted) {
    match lopdf::Document::load_metadata(path) {
        Ok(meta) => {
            out.title = meta.title.as_deref().and_then(clean);
            out.authors = meta
                .author
                .as_deref()
                .and_then(clean)
                .map(|a| split_people(&a))
                .unwrap_or_default();
            out.description = meta.subject.as_deref().and_then(clean);
            out.pages = Some(i64::from(meta.page_count)).filter(|n| *n > 0);
        }
        Err(e) => tracing::warn!("reading PDF {} without PDFium: {e}", path.display()),
    }
}

pub fn extract_pdf(path: &Path, pdfium_lib_path: Option<&Path>) -> anyhow::Result<Extracted> {
    let mut out = Extracted {
        mime: Some("application/pdf".into()),
        ..Default::default()
    };
    // Checked without PDFium, so that a file that is not a PDF at all is
    // found on every platform.
    let mut head = [0u8; 1024];
    let read = File::open(path)
        .and_then(|mut f| read_up_to(&mut f, &mut head))
        .map_err(|e| anyhow::anyhow!("reading PDF {}: {e}", path.display()))?;
    anyhow::ensure!(
        head[..read].windows(5).any(|w| w == b"%PDF-"),
        "reading PDF {}: not a PDF file",
        path.display()
    );
    // A whole PDF ends with an end-of-file mark; a download that was cut
    // short does not.
    let mut tail = [0u8; 4096];
    let read = File::open(path)
        .and_then(|mut f| {
            let size = f.metadata()?.len();
            f.seek(SeekFrom::Start(size.saturating_sub(tail.len() as u64)))?;
            read_up_to(&mut f, &mut tail)
        })
        .map_err(|e| anyhow::anyhow!("reading PDF {}: {e}", path.display()))?;
    anyhow::ensure!(
        tail[..read].windows(5).any(|w| w == b"%%EOF"),
        "reading PDF {}: the file is cut short",
        path.display()
    );
    #[cfg(feature = "pdf")]
    let done = pdf::extract(path, pdfium_lib_path, &mut out)?;
    #[cfg(not(feature = "pdf"))]
    let done = {
        let _ = pdfium_lib_path;
        false
    };
    if !done {
        extract_pdf_plainly(path, &mut out);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn people() {
        assert_eq!(
            split_people("A B; C D & E F and G"),
            ["A B", "C D", "E F", "G"]
        );
        assert_eq!(split_people("Sanderson, Brandon"), ["Sanderson, Brandon"]);
    }

    #[test]
    fn a_pdf_is_read_without_pdfium() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/paper.pdf");
        let mut out = Extracted::default();
        extract_pdf_plainly(&path, &mut out);
        assert_eq!(out.title.as_deref(), Some("A Test Paper"));
        assert_eq!(out.authors, ["Pat Paper"]);
        assert_eq!(out.pages, Some(1));

        let dir = tempfile::tempdir().unwrap();
        let whole = std::fs::read(&path).unwrap();
        let cut = dir.path().join("cut.pdf");
        std::fs::write(&cut, &whole[..whole.len() / 2]).unwrap();
        assert!(extract_pdf(&cut, None).is_err());
        let other = dir.path().join("page.pdf");
        std::fs::write(&other, b"<html>404</html>").unwrap();
        assert!(extract_pdf(&other, None).is_err());
    }

    #[test]
    fn hash_depends_on_content_not_name() {
        let dir = tempfile::tempdir().unwrap();
        let write = |name: &str, fill: u8, len: usize| {
            let p = dir.path().join(name);
            File::create(&p)
                .unwrap()
                .write_all(&vec![fill; len])
                .unwrap();
            p
        };
        let a = write("a.bin", 1, 300_000);
        let b = write("b.bin", 1, 300_000);
        let c = write("c.bin", 2, 300_000);
        let d = write("d.bin", 1, 300_001);
        let small = write("small.bin", 1, 10);
        assert_eq!(quick_hash(&a).unwrap(), quick_hash(&b).unwrap());
        assert_ne!(quick_hash(&a).unwrap(), quick_hash(&c).unwrap());
        assert_ne!(quick_hash(&a).unwrap(), quick_hash(&d).unwrap());
        quick_hash(&small).unwrap();
        assert_ne!(
            quick_hash_many(&[a.clone(), c.clone()]).unwrap(),
            quick_hash_many(&[c, a]).unwrap()
        );
    }
}

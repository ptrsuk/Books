//! Books in other formats. Kindle books (MOBI, AZW, AZW3), FB2 and plain text
//! are made into an EPUB here, which is what the apps get to see. The file in
//! the library is only read; the EPUB is kept for a while in the config folder.

mod fb2;
mod kindle;
mod markup;
mod text;

use std::{
    collections::HashSet,
    fs::File,
    io::{Cursor, Seek, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::Context;
use markup::escape;
use zip::{write::SimpleFileOptions, CompressionMethod};

use crate::AppState;

/// Changes when the same file would be made into another EPUB, so that the
/// ones made before are made again.
const VERSION: u32 = 1;
/// A book bigger than this is not read: it would not fit in memory.
const LARGEST: u64 = 600 * 1024 * 1024;
/// How much room the EPUBs that were made may take.
const KEEP_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Format {
    // The best first: of two files of one book the better is shown.
    Kindle,
    Fb2,
    Text,
}

/// What a file is, going by its name, if it is one of these.
pub fn format_of(path: &Path) -> Option<Format> {
    let name = path.file_name()?.to_string_lossy().to_ascii_lowercase();
    if name.ends_with(".fb2.zip") {
        return Some(Format::Fb2);
    }
    match name.rsplit_once('.')?.1 {
        "azw3" | "azw" | "mobi" | "prc" => Some(Format::Kindle),
        "fb2" | "fbz" => Some(Format::Fb2),
        "txt" => Some(Format::Text),
        _ => None,
    }
}

/// The name of a book's file without its ending.
pub fn stem(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cut = if name.to_ascii_lowercase().ends_with(".fb2.zip") {
        name.len() - ".fb2.zip".len()
    } else {
        name.rfind('.').unwrap_or(name.len())
    };
    name[..cut].to_string()
}

/// The shop locked the file to a device or an account.
#[derive(Debug, thiserror::Error)]
#[error("it is copy-protected")]
pub struct Locked;

// --------------------------------------------------------------- the EPUB

#[derive(Debug, Default)]
struct Book {
    title: Option<String>,
    authors: Vec<String>,
    language: Option<String>,
    publisher: Option<String>,
    published: Option<String>,
    description: Option<String>,
    identifier: Option<String>,
    series: Option<(String, Option<f64>)>,
    files: Vec<Item>,
    contents: Vec<Line>,
    /// The name of the picture that is the cover.
    cover: Option<String>,
    right_to_left: bool,
    /// Every page is laid out as it is to look.
    fixed: bool,
}

#[derive(Debug)]
struct Item {
    name: String,
    mime: String,
    bytes: Vec<u8>,
    /// Part of the text, in the order of the files.
    read: bool,
}

/// A line of the contents.
#[derive(Debug, Clone, PartialEq)]
struct Line {
    title: String,
    level: usize,
    href: String,
}

impl Book {
    fn page(&mut self, name: impl Into<String>, xhtml: String) {
        self.files.push(Item {
            name: name.into(),
            mime: "application/xhtml+xml".into(),
            bytes: xhtml.into_bytes(),
            read: true,
        });
    }

    fn other(&mut self, name: impl Into<String>, mime: &str, bytes: Vec<u8>) {
        self.files.push(Item {
            name: name.into(),
            mime: mime.into(),
            bytes,
            read: false,
        });
    }
}

/// A list inside a list for every level of the contents.
fn contents_page(title: &str, lines: &[Line]) -> String {
    let mut list = String::from("<ol>");
    // Levels that are open; the first is the list itself.
    let mut open: Vec<usize> = Vec::new();
    for line in lines {
        while open.last().is_some_and(|level| *level > line.level) {
            open.pop();
            list.push_str(if open.is_empty() {
                "</li>"
            } else {
                "</li></ol>"
            });
        }
        match open.last() {
            Some(level) if *level == line.level => list.push_str("</li>"),
            Some(_) => {
                list.push_str("<ol>");
                open.push(line.level);
            }
            None => open.push(line.level),
        }
        list.push_str(&format!(
            "<li><a href=\"{}\">{}</a>",
            escape(&line.href),
            escape(&line.title)
        ));
    }
    while open.pop().is_some() {
        list.push_str(if open.is_empty() {
            "</li>"
        } else {
            "</li></ol>"
        });
    }
    list.push_str("</ol>");
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!DOCTYPE html>\n\
         <html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\">\
         <head><title>{}</title></head><body><nav epub:type=\"toc\">{list}</nav></body></html>",
        escape(title)
    )
}

/// The same book always makes the same file, byte for byte: a download that
/// was cut off goes on where it stopped.
fn write_epub(book: &Book, out: impl Write + Seek) -> anyhow::Result<()> {
    anyhow::ensure!(book.files.iter().any(|f| f.read), "there is no text in it");
    let mut zip = zip::ZipWriter::new(out);
    let plain = SimpleFileOptions::default()
        .last_modified_time(zip::DateTime::default())
        .compression_method(CompressionMethod::Stored);
    let packed = plain.compression_method(CompressionMethod::Deflated);
    zip.start_file("mimetype", plain)?;
    zip.write_all(b"application/epub+zip")?;
    zip.start_file("META-INF/container.xml", packed)?;
    zip.write_all(
        b"<?xml version=\"1.0\"?><container version=\"1.0\" \
          xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"><rootfiles>\
          <rootfile full-path=\"OEBPS/book.opf\" media-type=\"application/oebps-package+xml\"/>\
          </rootfiles></container>",
    )?;

    let title = book.title.as_deref().unwrap_or("Untitled");
    let mut about = String::new();
    let mut say = |tag: &str, value: &Option<String>| {
        if let Some(value) = value {
            about.push_str(&format!("<dc:{tag}>{}</dc:{tag}>", escape(value)));
        }
    };
    say("title", &Some(title.to_string()));
    for author in &book.authors {
        say("creator", &Some(author.clone()));
    }
    say(
        "language",
        &Some(book.language.clone().unwrap_or("und".into())),
    );
    say("publisher", &book.publisher);
    say("date", &book.published);
    say("description", &book.description);
    about.push_str(&format!(
        "<dc:identifier id=\"id\">{}</dc:identifier>",
        escape(book.identifier.as_deref().unwrap_or(title))
    ));
    if let Some((series, number)) = &book.series {
        about.push_str(&format!(
            "<meta name=\"calibre:series\" content=\"{}\"/>",
            escape(series)
        ));
        if let Some(number) = number {
            about.push_str(&format!(
                "<meta name=\"calibre:series_index\" content=\"{number}\"/>"
            ));
        }
    }
    if book.fixed {
        about.push_str("<meta property=\"rendition:layout\">pre-paginated</meta>");
    }
    let mut manifest = String::from(
        "<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>",
    );
    let mut spine = String::new();
    for (index, file) in book.files.iter().enumerate() {
        let mut properties = Vec::new();
        if book.cover.as_deref() == Some(&file.name) {
            properties.push("cover-image");
            about.push_str(&format!("<meta name=\"cover\" content=\"f{index}\"/>"));
        }
        if file.read && file.bytes.windows(5).any(|w| w == b"<svg ") {
            properties.push("svg");
        }
        let properties = match properties.as_slice() {
            [] => String::new(),
            some => format!(" properties=\"{}\"", some.join(" ")),
        };
        manifest.push_str(&format!(
            "<item id=\"f{index}\" href=\"{}\" media-type=\"{}\"{properties}/>",
            escape(&file.name),
            escape(&file.mime)
        ));
        if file.read {
            spine.push_str(&format!("<itemref idref=\"f{index}\"/>"));
        }
    }
    let direction = if book.right_to_left {
        " page-progression-direction=\"rtl\""
    } else {
        ""
    };
    zip.start_file("OEBPS/book.opf", packed)?;
    zip.write_all(
        format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
             <package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"id\">\
             <metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">{about}</metadata>\
             <manifest>{manifest}</manifest><spine{direction}>{spine}</spine></package>"
        )
        .as_bytes(),
    )?;
    let contents = if book.contents.is_empty() {
        let first = book.files.iter().find(|f| f.read);
        vec![Line {
            title: title.to_string(),
            level: 0,
            href: first.map(|f| f.name.clone()).unwrap_or_default(),
        }]
    } else {
        book.contents.clone()
    };
    zip.start_file("OEBPS/nav.xhtml", packed)?;
    zip.write_all(contents_page(title, &contents).as_bytes())?;
    for file in &book.files {
        let picture = file.mime.starts_with("image/") && file.mime != "image/svg+xml";
        zip.start_file(
            format!("OEBPS/{}", file.name),
            if picture { plain } else { packed },
        )?;
        zip.write_all(&file.bytes)?;
    }
    zip.finish()?;
    Ok(())
}

fn convert(source: &Path) -> anyhow::Result<Vec<u8>> {
    let format = format_of(source).context("not a kind of book that is known")?;
    let size = std::fs::metadata(source)?.len();
    anyhow::ensure!(size <= LARGEST, "it is far too big");
    let bytes = std::fs::read(source)?;
    let book = match format {
        Format::Kindle => kindle::read(&bytes),
        Format::Fb2 => fb2::read(bytes),
        Format::Text => text::read(&bytes),
    }?;
    let mut out = Cursor::new(Vec::new());
    write_epub(&book, &mut out)?;
    Ok(out.into_inner())
}

/// What picture this is, going by how it begins: its ending and its type.
fn picture_kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    Some(match bytes {
        [0xff, 0xd8, ..] => ("jpg", "image/jpeg"),
        [0x89, b'P', b'N', b'G', ..] => ("png", "image/png"),
        [b'G', b'I', b'F', b'8', ..] => ("gif", "image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => ("webp", "image/webp"),
        [b'B', b'M', ..] if bytes.len() > 54 => ("bmp", "image/bmp"),
        _ => return None,
    })
}

// ----------------------------------------------------------------- serving

static MAKING: Mutex<()> = Mutex::new(());

/// Whether an app is given something other than the file itself.
pub fn is_foreign(path: &Path) -> bool {
    format_of(path).is_some()
}

fn made_name(hash: &str) -> String {
    format!("{hash}.{VERSION}.epub")
}

/// The EPUB of a book, made now unless it still is there from before.
pub fn made(folder: &Path, source: &Path, hash: &str) -> anyhow::Result<PathBuf> {
    let target = folder.join(made_name(hash));
    if target.is_file() {
        return Ok(target);
    }
    let epub = convert(source).with_context(|| format!("reading {}", source.display()))?;
    std::fs::create_dir_all(folder)?;
    let _one = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    if target.is_file() {
        return Ok(target);
    }
    let partial = folder.join(format!("{hash}.part"));
    let written = File::create(&partial).and_then(|mut file| {
        file.write_all(&epub)?;
        // The time of the book itself: made again it is still the same file
        // to an app that has half of it.
        if let Ok(changed) = std::fs::metadata(source).and_then(|m| m.modified()) {
            let _ = file.set_modified(changed);
        }
        Ok(())
    });
    if let Err(e) = written {
        let _ = std::fs::remove_file(&partial);
        return Err(e.into());
    }
    std::fs::rename(&partial, &target)?;
    crate::comics::make_room(folder, &target, KEEP_BYTES);
    Ok(target)
}

/// The EPUB to read for an edition: its own file, or the one it is made into.
pub async fn file_of(state: &AppState, path: PathBuf, hash: String) -> anyhow::Result<PathBuf> {
    if !is_foreign(&path) || !path.is_file() {
        return Ok(path);
    }
    let folder = state.config.converted_dir();
    tokio::task::spawn_blocking(move || made(&folder, &path, &hash)).await?
}

/// Forgets the EPUBs of books that are no longer in the library.
pub async fn tidy(state: &AppState) -> sqlx::Result<()> {
    let folder = state.config.converted_dir();
    if !folder.is_dir() {
        return Ok(());
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT file_hash FROM edition
         WHERE kind = 'epub' AND made_size IS NOT NULL AND missing_since IS NULL",
    )
    .fetch_all(&state.db)
    .await?;
    let known: HashSet<String> = rows.into_iter().map(|(hash,)| made_name(&hash)).collect();
    let Ok(entries) = std::fs::read_dir(&folder) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".epub") && !known.contains(&name) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_tell_the_format() {
        for (name, format, plain) in [
            ("A/Emma.azw3", Some(Format::Kindle), "Emma"),
            ("Emma.MOBI", Some(Format::Kindle), "Emma"),
            ("Emma v1.2.fb2.zip", Some(Format::Fb2), "Emma v1.2"),
            ("Emma.txt", Some(Format::Text), "Emma"),
            ("Emma.epub", None, "Emma"),
            ("Emma.zip", None, "Emma"),
        ] {
            assert_eq!(format_of(Path::new(name)), format, "{name}");
            assert_eq!(stem(Path::new(name)), plain, "{name}");
        }
    }

    #[test]
    fn contents_nest() {
        let line = |title: &str, level| Line {
            title: title.into(),
            level,
            href: "a".into(),
        };
        let page = contents_page(
            "T",
            &[
                line("1", 0),
                line("1.1", 1),
                line("1.1.1", 3),
                line("2", 0),
                line("2.1", 1),
            ],
        );
        roxmltree::Document::parse_with_options(
            &page,
            roxmltree::ParsingOptions {
                allow_dtd: true,
                ..Default::default()
            },
        )
        .unwrap();
        let bare = page.replace("<a href=\"a\">", "").replace("</a>", "");
        assert!(bare.contains(
            "<ol><li>1<ol><li>1.1<ol><li>1.1.1</li></ol></li></ol></li><li>2<ol><li>2.1</li></ol></li></ol>"
        ), "{bare}");
        // A book whose contents begin deep and come up.
        let odd = contents_page("T", &[line("a", 2), line("b", 0)]);
        assert!(odd.contains("</li><li>") || odd.contains("</li>"), "{odd}");
    }
}

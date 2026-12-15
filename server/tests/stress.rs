//! Damaged and hostile input. A library holds whatever files people have
//! collected over the years, and the sync API takes whatever a client
//! sends, so nothing here may panic, hang or eat the machine's memory:
//! a broken file is an error for that file and nothing more.
//!
//! The inputs are made from a seed, so a failure names the seed and the
//! round that caused it and can be run again. `STRESS_ROUNDS` sets how
//! many rounds each test makes (CI keeps the default; a long local run
//! uses tens of thousands) and `STRESS_SEED` the starting seed.

mod common;

use std::fs;
use std::io::{Read, Write};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use books_server::epubnav;
use books_server::scanner::extract::{self, Extracted};
use books_server::scanner::{chapters, naming, sidecar};
use books_server::sync::{decide, Decision};
use common::{fill_library, write_epub, TestServer};
use serde_json::{json, Value};

const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

/// One damaged file may be slow to refuse, but not this slow.
const TOO_SLOW: Duration = Duration::from_secs(20);

fn rounds(default: u64) -> u64 {
    match std::env::var("STRESS_ROUNDS") {
        Ok(v) => v.parse().expect("STRESS_ROUNDS is a number"),
        Err(_) => default,
    }
}

fn first_seed() -> u64 {
    match std::env::var("STRESS_SEED") {
        Ok(v) => v.parse().expect("STRESS_SEED is a number"),
        Err(_) => 0x5eed_b00c,
    }
}

/// A small generator (SplitMix64): the same seed gives the same inputs on
/// every machine, which a library generator would not promise.
struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next() % n as u64) as usize
        }
    }

    fn chance(&mut self, one_in: usize) -> bool {
        self.below(one_in) == 0
    }

    fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
        &items[self.below(items.len())]
    }
}

/// Numbers that length and offset fields tend to mishandle.
const AWKWARD: &[u64] = &[
    0,
    1,
    0x7f,
    0x80,
    0xff,
    0x7fff,
    0xffff,
    0x7fff_ffff,
    0x8000_0000,
    0xffff_ffff,
    0x7fff_ffff_ffff_ffff,
    0xffff_ffff_ffff_ffff,
];

/// Damage `data` the ways files get damaged, and the ways a hostile file
/// is built: flipped bits, wrong lengths, missing ends, repeated parts.
fn damage(rng: &mut Rng, data: &mut Vec<u8>) {
    for _ in 0..=rng.below(4) {
        if data.is_empty() {
            data.extend_from_slice(&rng.next().to_le_bytes());
            continue;
        }
        let at = rng.below(data.len());
        match rng.below(9) {
            0 => data[at] ^= 1 << rng.below(8),
            1 => data[at] = rng.next() as u8,
            2 => {
                // A length or offset field, either byte order, 2 to 8 bytes.
                let value = *rng.pick(AWKWARD);
                let width = *rng.pick(&[2usize, 4, 8]);
                let bytes = if rng.chance(2) {
                    value.to_be_bytes()[8 - width..].to_vec()
                } else {
                    value.to_le_bytes()[..width].to_vec()
                };
                for (i, b) in bytes.into_iter().enumerate() {
                    if let Some(slot) = data.get_mut(at + i) {
                        *slot = b;
                    }
                }
            }
            3 => data.truncate(at),
            4 => {
                let end = (at + 1 + rng.below(64)).min(data.len());
                data.drain(at..end);
            }
            5 => {
                let end = (at + 1 + rng.below(256)).min(data.len());
                let piece = data[at..end].to_vec();
                let to = rng.below(data.len());
                data.splice(to..to, piece);
            }
            6 => {
                let end = (at + 1 + rng.below(32)).min(data.len());
                let fill = *rng.pick(&[0u8, 0xff, b' ', b'<', b'/']);
                data[at..end].fill(fill);
            }
            7 => {
                let junk: Vec<u8> = (0..rng.below(48)).map(|_| rng.next() as u8).collect();
                data.splice(at..at, junk);
            }
            _ => {
                let other = rng.below(data.len());
                data.swap(at, other);
            }
        }
    }
}

/// Text that is still mostly markup after being damaged: tags renamed,
/// closed early, nested deep, with odd entities and characters.
fn damage_text(rng: &mut Rng, text: &str) -> Vec<u8> {
    const PIECES: &[&str] = &[
        "<",
        ">",
        "/>",
        "</",
        "&",
        "&amp;",
        "&nbsp;",
        "&#0;",
        "&#x110000;",
        "&bogus;",
        "\"",
        "'",
        "=",
        "<![CDATA[",
        "]]>",
        "<!--",
        "-->",
        "<?xml",
        "<!DOCTYPE x [<!ENTITY a \"&a;&a;\">]>",
        "\u{0}",
        "\u{feff}",
        "\u{202e}",
        "é",
        "中",
        "🙂",
        "../",
        "..\\",
        "/",
        "%2e%2e%2f",
        "%",
        "#",
        "?",
        "\n",
        "\t",
        "<itemref idref=\"c1\"/>",
        "<item id=\"c1\" href=\"chapter1.xhtml\" media-type=\"application/xhtml+xml\"/>",
        "<div><div><div><div><div><div><div><div>",
        "<p>",
        "</p>",
        "<body>",
        "</body>",
        "-1",
        "99999999999999999999",
        "NaN",
        "1e400",
    ];
    let mut out = text.to_string();
    for _ in 0..=rng.below(5) {
        let mut at = rng.below(out.len() + 1);
        while !out.is_char_boundary(at) {
            at -= 1;
        }
        match rng.below(4) {
            0 => out.insert_str(at, rng.pick(PIECES)),
            1 => {
                let piece = rng.pick(PIECES).repeat(1 + rng.below(200));
                out.insert_str(at, &piece);
            }
            2 => {
                let mut end = (at + rng.below(40)).min(out.len());
                while !out.is_char_boundary(end) {
                    end += 1;
                }
                out.replace_range(at..end, rng.pick(PIECES));
            }
            _ => out.truncate(at),
        }
    }
    let mut bytes = out.into_bytes();
    if rng.chance(4) {
        damage(rng, &mut bytes);
    }
    bytes
}

/// Run one case and say what went wrong: a panic, or far too long.
fn guarded(what: &str, seed: u64, round: u64, case: impl FnOnce()) -> Option<String> {
    let started = Instant::now();
    let result = catch_unwind(AssertUnwindSafe(case));
    let took = started.elapsed();
    match result {
        Err(panic) => {
            let message = panic
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| panic.downcast_ref::<&str>().map(|s| s.to_string()))
                .unwrap_or_default();
            Some(format!(
                "{what}: panic with STRESS_SEED={seed}, round {round}: {message}"
            ))
        }
        Ok(()) if took > TOO_SLOW => Some(format!(
            "{what}: {took:?} with STRESS_SEED={seed}, round {round}"
        )),
        Ok(()) => None,
    }
}

fn report(failures: Vec<String>) {
    assert!(
        failures.is_empty(),
        "{} failures, the first few:\n{}",
        failures.len(),
        failures
            .iter()
            .take(8)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// What the scanner does with an extracted book, so the values are used
/// the way the server uses them.
fn digest(found: &Extracted) {
    if let Some(title) = &found.title {
        naming::clean_title(title);
        naming::sort_title(title);
        naming::match_key(title, &found.authors);
        naming::title_parts(title);
    }
    for person in found.authors.iter().chain(&found.narrators) {
        naming::normalise_person(person);
    }
    if let Some(text) = &found.description {
        naming::strip_html(text);
    }
    if let Some(extract::Cover::Encoded(bytes)) = &found.cover {
        // An image that claims to be enormous must be refused, not drawn.
        let _ = books_server::covers::render_bytes(bytes);
    }
}

// ------------------------------------------------------------------- EPUB

fn members(path: &Path) -> Vec<(String, Vec<u8>)> {
    let mut archive = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
    (0..archive.len())
        .map(|i| {
            let mut file = archive.by_index(i).unwrap();
            let mut data = Vec::new();
            file.read_to_end(&mut data).unwrap();
            (file.name().to_string(), data)
        })
        .collect()
}

fn write_zip(path: &Path, members: &[(String, Vec<u8>)], deflate: bool) {
    let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
    let method = if deflate {
        zip::CompressionMethod::Deflated
    } else {
        zip::CompressionMethod::Stored
    };
    let options = zip::write::SimpleFileOptions::default().compression_method(method);
    for (name, data) in members {
        // The same name twice is refused by the writer; such a round
        // simply has one member fewer.
        if zip.start_file(name.as_str(), options).is_ok() {
            zip.write_all(data).unwrap();
        }
    }
    zip.finish().unwrap();
}

fn read_epub_fully(path: &Path) {
    if let Ok(found) = extract::extract_epub(path) {
        digest(&found);
    }
    let _ = extract::quick_hash(path);
    let _ = books_server::kosync::document_digest(path);
    if let Ok(spine) = epubnav::spine(path) {
        for item in spine.iter().take(8) {
            if let Ok(markup) = epubnav::read_item(path, item) {
                let chapter = epubnav::Chapter::new(&markup);
                for fraction in [0.0, 0.3, 1.0, 7.5, -1.0, f64::NAN] {
                    if let Some(place) = chapter.path_at(fraction) {
                        chapter.progression_of(&place);
                    }
                }
            }
        }
    }
}

/// EPUBs whose inner files are damaged while the zip around them is sound:
/// this is what reaches the package and chapter readers.
#[test]
fn damaged_epub_contents_are_refused_quietly() {
    let dir = tempfile::tempdir().unwrap();
    let good = dir.path().join("good.epub");
    write_epub(&good, "A Sound Book", "Ann Author");
    let original = members(&good);
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(400) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x1000_0001));
        let mut parts = original.clone();
        for _ in 0..=rng.below(2) {
            let which = rng.below(parts.len());
            match rng.below(8) {
                0 => {
                    parts.remove(which);
                }
                1 => {
                    parts[which].0 =
                        String::from_utf8_lossy(&damage_text(&mut rng, &parts[which].0))
                            .into_owned()
                }
                2 => damage(&mut rng, &mut parts[which].1),
                3 => parts[which].1.clear(),
                _ => {
                    let text = String::from_utf8_lossy(&parts[which].1).into_owned();
                    parts[which].1 = damage_text(&mut rng, &text);
                }
            }
            if parts.is_empty() {
                break;
            }
        }
        let path = dir.path().join("case.epub");
        write_zip(&path, &parts, rng.chance(2));
        failures.extend(guarded("EPUB contents", seed, round, || {
            read_epub_fully(&path)
        }));
    }
    report(failures);
}

/// EPUBs damaged as files: the zip itself is wrong.
#[test]
fn damaged_epub_files_are_refused_quietly() {
    let dir = tempfile::tempdir().unwrap();
    let good = dir.path().join("good.epub");
    write_epub(&good, "A Sound Book", "Ann Author");
    let stored = fs::read(&good).unwrap();
    let packed_path = dir.path().join("packed.epub");
    write_zip(&packed_path, &members(&good), true);
    let packed = fs::read(&packed_path).unwrap();
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(400) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x2000_0003));
        let mut data = if rng.chance(2) {
            stored.clone()
        } else {
            packed.clone()
        };
        damage(&mut rng, &mut data);
        let path = dir.path().join("case.epub");
        fs::write(&path, &data).unwrap();
        failures.extend(guarded("EPUB file", seed, round, || read_epub_fully(&path)));
    }
    report(failures);
}

// -------------------------------------------------------------------- PDF

fn pdfium() -> Option<PathBuf> {
    std::env::var_os("PDFIUM_LIB_PATH").map(PathBuf::from)
}

#[test]
fn damaged_pdfs_are_refused_quietly() {
    let dir = tempfile::tempdir().unwrap();
    let good = fs::read(Path::new(FIXTURES).join("paper.pdf")).unwrap();
    let library = pdfium();
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(400) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x3000_0005));
        let mut data = good.clone();
        if rng.chance(3) {
            // Keep the file looking like text: object numbers, offsets
            // and dictionary keys are what the plain reader trips on.
            let text = String::from_utf8_lossy(&data).into_owned();
            data = damage_text(&mut rng, &text);
        } else {
            damage(&mut rng, &mut data);
        }
        let path = dir.path().join("case.pdf");
        fs::write(&path, &data).unwrap();
        failures.extend(guarded("PDF, plain reader", seed, round, || {
            if let Ok(found) = extract::extract_pdf(&path, None) {
                digest(&found);
            }
        }));
        if let Some(library) = &library {
            failures.extend(guarded("PDF, PDFium", seed, round, || {
                if let Ok(found) = extract::extract_pdf(&path, Some(library)) {
                    digest(&found);
                }
            }));
        }
    }
    report(failures);
}

// ------------------------------------------------------------------ audio

#[test]
fn damaged_audio_is_refused_quietly() {
    let dir = tempfile::tempdir().unwrap();
    let fixtures: Vec<(&str, Vec<u8>)> = ["book.m4b", "chapters.mp3", "track1.mp3"]
        .into_iter()
        .map(|name| (name, fs::read(Path::new(FIXTURES).join(name)).unwrap()))
        .collect();
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(600) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x4000_0007));
        let (name, good) = rng.pick(&fixtures);
        let mut data = good.clone();
        // Most of an audio file is sound; the parts that are parsed sit in
        // the first and last few kilobytes, so aim most damage there.
        if rng.chance(4) {
            damage(&mut rng, &mut data);
        } else {
            let edge = 4096.min(data.len());
            let mut piece = if rng.chance(2) {
                data[..edge].to_vec()
            } else {
                data[data.len() - edge..].to_vec()
            };
            let from_start = data.starts_with(&piece);
            damage(&mut rng, &mut piece);
            if from_start {
                data.splice(..edge, piece);
            } else {
                let at = data.len() - edge;
                data.splice(at.., piece);
            }
        }
        let extension = name.rsplit('.').next().unwrap();
        // The extension can lie about what is inside.
        let extension = if rng.chance(10) {
            *rng.pick(&["mp3", "m4b", "m4a", "flac", "ogg", "opus", "wav"])
        } else {
            extension
        };
        let path = dir.path().join(format!("case.{extension}"));
        fs::write(&path, &data).unwrap();
        failures.extend(guarded("audio", seed, round, || {
            if let Ok(found) = extract::extract_audio(std::slice::from_ref(&path), false) {
                digest(&found);
            }
            chapters::read(&path);
            let _ = extract::quick_hash(&path);
        }));
        let _ = fs::remove_file(&path);
    }
    report(failures);
}

// --------------------------------------------------------------- sidecars

#[test]
fn damaged_sidecar_files_are_ignored_quietly() {
    let dir = tempfile::tempdir().unwrap();
    let json = r#"{"title":"A Book","subtitle":"Its Subtitle","authors":["Ann Author"],
"narrators":["Ned Narrator"],"series":["Saga #2"],"publishedYear":"1999","publisher":"P",
"description":"<p>About.</p>","isbn":"9780000000001","asin":"B000000000","language":"en",
"chapters":[{"id":0,"start":0,"end":12.5,"title":"One"},{"id":1,"start":12.5,"end":30,"title":"Two"}]}"#;
    let opf = r#"<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>A Book</dc:title><dc:creator opf:role="aut">Ann Author</dc:creator>
    <dc:creator opf:role="nrt">Ned Narrator</dc:creator><dc:date>1999-01-01</dc:date>
    <dc:identifier opf:scheme="ISBN">9780000000001</dc:identifier>
    <meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="2.5"/>
  </metadata>
</package>"#;
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(1500) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x5000_0009));
        for name in ["metadata.json", "metadata.opf", "desc.txt", "reader.txt"] {
            let _ = fs::remove_file(dir.path().join(name));
        }
        let (name, text) = *rng.pick(&[
            ("metadata.json", json),
            ("metadata.opf", opf),
            ("desc.txt", "About the book.\n"),
            ("reader.txt", "Ned Narrator\nNora Narrator\n"),
        ]);
        fs::write(dir.path().join(name), damage_text(&mut rng, text)).unwrap();
        failures.extend(guarded("sidecar", seed, round, || {
            let mut out = Extracted::default();
            sidecar::apply(dir.path(), &mut out);
            digest(&out);
        }));
    }
    report(failures);
}

// ------------------------------------------------------------------ names

fn odd_text(rng: &mut Rng) -> String {
    const WORDS: &[&str] = &[
        "The",
        "A",
        "An",
        "Moby",
        "Dick",
        "Whale",
        "or",
        "and",
        "by",
        "Vol.",
        "Book",
        "Part",
        "Unabridged",
        "Jr.",
        "Sr.",
        "de",
        "van",
        "Le",
        "O'Brien",
        "Smith",
        "J.",
        "R.",
        "é",
        "ß",
        "İ",
        "ǅ",
        "中文",
        "🙂",
        "\u{301}",
        "\u{200d}",
        "\u{feff}",
        "\u{0}",
        "(",
        ")",
        "[",
        "]",
        "{",
        "}",
        ":",
        ";",
        ",",
        ".",
        "-",
        "–",
        "—",
        "_",
        "/",
        "\\",
        "&",
        "#",
        "1",
        "02",
        "003",
        "99999999999999999999999",
        " ",
        "  ",
        "\t",
        "\n",
        "<b>",
        "</b>",
        "&amp;",
        "&#",
        "%",
    ];
    let mut out = String::new();
    for _ in 0..rng.below(12) {
        out.push_str(rng.pick(WORDS));
        if rng.chance(2) {
            out.push(' ');
        }
    }
    out
}

/// The title and name rules on text nobody would choose to type.
#[test]
fn name_rules_hold_for_any_text() {
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(4000) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x6000_000b));
        let a = odd_text(&mut rng);
        let b = odd_text(&mut rng);
        let c = odd_text(&mut rng);
        failures.extend(guarded("names", seed, round, || {
            naming::clean_name(&a);
            naming::clean_title(&a);
            naming::sort_title(&a);
            naming::main_title(&a);
            naming::title_parts(&a);
            naming::normalise_person(&a);
            naming::strip_html(&a);
            naming::match_key(&a, std::slice::from_ref(&b));
            naming::from_path(
                Path::new("/library"),
                &Path::new("/library").join(&a).join(&b),
                rng_bool(&a),
            );
            epubnav::plain_href(&a);
            books_server::enrich::clean_description(&a);

            // Sorting needs an order that agrees with itself.
            use std::cmp::Ordering::*;
            let ab = naming::natural_cmp(&a, &b);
            let ba = naming::natural_cmp(&b, &a);
            assert_eq!(
                ab,
                ba.reverse(),
                "natural_cmp({a:?}, {b:?}) is not symmetric"
            );
            assert_eq!(naming::natural_cmp(&a, &a), Equal);
            let bc = naming::natural_cmp(&b, &c);
            let ac = naming::natural_cmp(&a, &c);
            if ab != Greater && bc != Greater {
                assert_ne!(
                    ac, Greater,
                    "natural_cmp is not transitive for {a:?}, {b:?}, {c:?}"
                );
            }

            // Matching is the same whichever book is named first.
            assert_eq!(
                naming::same_person(&a, &b),
                naming::same_person(&b, &a),
                "same_person({a:?}, {b:?})"
            );
            let (x, y) = (vec![b.clone()], vec![c.clone()]);
            assert_eq!(
                naming::same_book(&a, &x, &a, &y),
                naming::same_book(&a, &y, &a, &x),
                "same_book with authors {b:?} and {c:?}"
            );
        }));
    }
    report(failures);
}

fn rng_bool(text: &str) -> bool {
    text.len().is_multiple_of(2)
}

// ------------------------------------------------------------- merge rule

/// The merge rule over the whole range of clocks, not only the shared
/// vectors: what it promises must hold for any three numbers.
#[test]
fn merge_rule_holds_for_any_clocks() {
    const DAY: i64 = 86_400_000;
    let seed = first_seed();
    let mut rng = Rng::new(seed);
    let edges = [
        i64::MIN,
        i64::MIN + 1,
        -1,
        0,
        1,
        DAY - 1,
        DAY,
        DAY + 1,
        1_700_000_000_000,
        i64::MAX - DAY - 1,
        i64::MAX - DAY,
        i64::MAX - DAY + 1,
        i64::MAX - 1,
        i64::MAX,
    ];
    let number = |rng: &mut Rng| -> i64 {
        match rng.below(4) {
            0 => *rng.pick(&edges),
            1 => rng.pick(&edges).wrapping_add(rng.below(5) as i64 - 2),
            2 => 1_700_000_000_000 + (rng.next() % (4 * DAY as u64)) as i64 - 2 * DAY,
            _ => rng.next() as i64,
        }
    };
    for round in 0..rounds(200_000) {
        let stored = if rng.chance(4) {
            None
        } else {
            Some(number(&mut rng))
        };
        let incoming = number(&mut rng);
        let now = number(&mut rng);
        let said = decide(stored, incoming, now);
        let context = format!("round {round}: decide({stored:?}, {incoming}, {now}) = {said:?}");

        // Worked out with wide numbers, where nothing can overflow.
        let too_far = incoming as i128 > now as i128 + DAY as i128;
        let expected = if incoming < 0 {
            Decision::Rejected("invalid_timestamp")
        } else if too_far {
            Decision::Rejected("clock_too_far_ahead")
        } else if stored.is_some_and(|s| incoming <= s) {
            Decision::Stale
        } else {
            Decision::Applied
        };
        assert_eq!(said, expected, "{context}");

        // Sending the same row again never changes anything.
        if said == Decision::Applied {
            assert_eq!(
                decide(Some(incoming), incoming, now),
                Decision::Stale,
                "{context}"
            );
        }
    }
}

// --------------------------------------------------------------- sync API

struct Synced {
    server: TestServer,
    tokens: Vec<String>,
    editions: Vec<String>,
}

async fn synced() -> Synced {
    let server = TestServer::new().await;
    let phone = server.setup_admin().await;
    let tablet = server.login("admin", "correct horse", "Tablet").await;
    fill_library(&server.library());
    server.scan().await;
    let list = server.get("/api/works", &phone).await.json();
    let editions = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|w| w["editions"].as_array().unwrap().clone())
        .map(|e| e["id"].as_str().unwrap().to_string())
        .collect();
    Synced {
        server,
        tokens: vec![phone, tablet],
        editions,
    }
}

/// Two devices push positions for the same books in any order with any
/// clocks. Whatever the order, the server ends up holding, for each book,
/// the acceptable push with the latest clock (the first of them when two
/// share it), and a device that pulls from the start sees exactly that.
#[tokio::test]
async fn positions_converge_whatever_the_order() {
    let f = synced().await;
    let seed = first_seed();
    let mut rng = Rng::new(seed);
    let base = books_server::now_ms();
    // What should be stored: (updated_at, percent) per edition.
    let mut model: std::collections::HashMap<String, (i64, f64)> = Default::default();
    let mut last_seq = 0;
    for round in 0..rounds(300) {
        let token = rng.pick(&f.tokens).clone();
        let mut batch = Vec::new();
        for _ in 0..=rng.below(3) {
            let edition = rng.pick(&f.editions).clone();
            let updated_at = match rng.below(12) {
                0 => -1 - rng.below(1000) as i64,
                1 => base + 86_400_000 + 600_000 + rng.below(1_000_000) as i64,
                // Few distinct values, so that ties and replays happen.
                _ => base - 50_000 + 1000 * rng.below(60) as i64,
            };
            let percent = rng.below(1001) as f64 / 1000.0;
            batch.push((edition, updated_at, percent));
        }
        let body = json!({ "progress": batch.iter().map(|(e, at, p)| json!({
            "edition_id": e,
            "locator": { "href": "OEBPS/chapter1.xhtml", "locations": { "totalProgression": p } },
            "percent": p,
            "updated_at": at,
        })).collect::<Vec<_>>() });
        let reply = f.server.post("/api/sync/push", Some(&token), body).await;
        assert_eq!(
            reply.status,
            StatusCode::OK,
            "seed {seed}, round {round}: {:?}",
            reply.json()
        );
        let answer = reply.json();
        let results = answer["progress"].as_array().unwrap();
        assert_eq!(results.len(), batch.len());
        for ((edition, updated_at, percent), result) in batch.iter().zip(results) {
            let stored = model.get(edition).map(|(at, _)| *at);
            let expect = if *updated_at < 0 || *updated_at > base + 86_400_000 + 300_000 {
                "rejected"
            } else if stored.is_some_and(|s| *updated_at <= s) {
                "stale"
            } else {
                model.insert(edition.clone(), (*updated_at, *percent));
                "applied"
            };
            assert_eq!(
                result["status"], expect,
                "seed {seed}, round {round}: pushed {updated_at} over {stored:?}: {result}"
            );
        }
        let seq = answer["seq"].as_i64().unwrap_or(last_seq);
        assert!(seq >= last_seq, "seed {seed}, round {round}: seq went back");
        last_seq = seq;
    }

    for token in &f.tokens {
        let pulled = f.server.get("/api/sync/pull?since=0", token).await.json();
        let rows = pulled["progress"].as_array().unwrap();
        assert_eq!(rows.len(), model.len(), "one row per book: {pulled}");
        for row in rows {
            let (at, percent) = model[row["edition_id"].as_str().unwrap()];
            assert_eq!(row["updated_at"], at, "{row}");
            assert_eq!(row["percent"], percent, "{row}");
        }
    }
}

fn odd_json(rng: &mut Rng, depth: usize) -> Value {
    match rng.below(if depth > 3 { 9 } else { 12 }) {
        0 => Value::Null,
        1 => json!(rng.chance(2)),
        2 => json!(*rng.pick(&[0i64, -1, 1, i64::MAX, i64::MIN, 1_700_000_000_000])),
        3 => json!(*rng.pick(&[0.0, -0.0, 0.5, 1.0, 1.5, -3.0, 1e308, 5e-324])),
        4 => json!(u64::MAX),
        5 => json!(odd_text(rng)),
        6 => json!(""),
        7 => json!("x".repeat(rng.below(5000))),
        8 => json!(new_uuid(rng)),
        9 => Value::Array(
            (0..rng.below(4))
                .map(|_| odd_json(rng, depth + 1))
                .collect(),
        ),
        _ => {
            const KEYS: &[&str] = &[
                "href",
                "locations",
                "totalProgression",
                "progression",
                "position",
                "fragments",
                "text",
                "highlight",
                "type",
                "position_ms",
                "track",
                "track_position_ms",
                "rects",
                "title",
                "",
            ];
            let mut map = serde_json::Map::new();
            for _ in 0..rng.below(5) {
                map.insert(rng.pick(KEYS).to_string(), odd_json(rng, depth + 1));
            }
            Value::Object(map)
        }
    }
}

/// Usually an object, as a locator must be, with anything inside.
fn odd_locator(rng: &mut Rng) -> Value {
    loop {
        let value = odd_json(rng, 0);
        if value.is_object() || rng.chance(6) {
            return value;
        }
    }
}

fn new_uuid(rng: &mut Rng) -> String {
    let (a, b) = (rng.next(), rng.next());
    format!(
        "{:08x}-{:04x}-4{:03x}-8{:03x}-{:012x}",
        a >> 32,
        (a >> 16) & 0xffff,
        a & 0xfff,
        b >> 52,
        b & 0xffff_ffff_ffff
    )
}

/// Pushes with fields of the wrong type, size or meaning. The server may
/// refuse the request or the single row, but never fails itself, and what
/// it did accept can always be pulled again.
#[tokio::test]
async fn odd_pushes_never_break_the_server() {
    let f = synced().await;
    let seed = first_seed();
    let mut rng = Rng::new(seed ^ 0x7000_000d);
    let now = books_server::now_ms();
    for round in 0..rounds(400) {
        let token = rng.pick(&f.tokens).clone();
        let edition = if rng.chance(8) {
            odd_json(&mut rng, 3)
        } else {
            json!(rng.pick(&f.editions))
        };
        let kind = rng.below(4);
        let mut row = match kind {
            0 => json!({
                "edition_id": edition, "locator": odd_locator(&mut rng),
                "percent": rng.below(1001) as f64 / 1000.0, "finished": false, "updated_at": now,
            }),
            1 => json!({
                "id": new_uuid(&mut rng), "edition_id": edition, "kind": *rng.pick(&["highlight", "note", "bookmark", "x"]),
                "locator": odd_locator(&mut rng), "color": *rng.pick(&["yellow", "green", "", "#fff"]),
                "text": odd_text(&mut rng), "note": odd_text(&mut rng),
                "created_at": now, "updated_at": now, "deleted": rng.chance(4),
            }),
            2 => json!({
                "edition_id": edition, "page": rng.below(50), "data": if rng.chance(4) { odd_json(&mut rng, 0) } else { json!(*rng.pick(&["", "AAAA", "!!!!", "QUJD", "A"])) },
                "format": *rng.pick(&["pencilkit", "", "x"]),
                "updated_at": now, "deleted": rng.chance(4),
            }),
            _ => json!({
                "id": new_uuid(&mut rng), "name": odd_text(&mut rng),
                "work_ids": if rng.chance(3) { odd_json(&mut rng, 2) } else { json!([odd_text(&mut rng), new_uuid(&mut rng)]) }, "created_at": now, "updated_at": now, "deleted": rng.chance(4),
            }),
        };
        // Then spoil a field or two of an otherwise ordinary row.
        if let Some(map) = row.as_object_mut() {
            let keys: Vec<String> = map.keys().cloned().collect();
            for _ in 0..rng.below(4).saturating_sub(1) {
                let key = rng.pick(&keys).clone();
                if rng.chance(4) {
                    map.remove(&key);
                } else {
                    map.insert(key, odd_json(&mut rng, 1));
                }
            }
        }
        let list = ["progress", "annotations", "ink", "collections"][kind];
        let body = json!({ list: [row.clone()] });
        let reply = f.server.post("/api/sync/push", Some(&token), body).await;
        assert!(
            reply.status.as_u16() < 500,
            "seed {seed}, round {round}: {} for {list} {row}",
            reply.status
        );
        if round % 25 == 0 {
            let pulled = f.server.get("/api/sync/pull?since=0", &token).await;
            assert_eq!(
                pulled.status,
                StatusCode::OK,
                "seed {seed}, round {round}: pull failed after {list} {row}"
            );
        }
    }
    let token = &f.tokens[0];
    let pulled = f.server.get("/api/sync/pull?since=0", token).await;
    assert_eq!(pulled.status, StatusCode::OK);
    let listed = f.server.get("/api/works", token).await;
    assert_eq!(listed.status, StatusCode::OK);
    // What was accepted is then read back every way the apps read it.
    let mut paths = vec!["/api/annotations/summary".to_string()];
    for edition in &f.editions {
        paths.push(format!("/api/editions/{edition}"));
        paths.push(format!("/api/editions/{edition}/annotations"));
        paths.push(format!("/api/editions/{edition}/annotations/export"));
        paths.push(format!("/api/editions/{edition}/ink"));
    }
    for path in paths {
        let reply = f.server.get(&path, token).await;
        assert!(
            reply.status.as_u16() < 500,
            "seed {seed}: {} for {path} after the odd pushes",
            reply.status
        );
    }
}

// ----------------------------------------------------------- read/listen

/// Alignment maps are made by a separate tool and uploaded, so the server
/// reads them as it reads any file: points may be out of order, point at
/// chapters that are not there, or hold absurd numbers.
#[test]
fn odd_alignment_maps_answer_without_failing() {
    use books_server::align::{Map, Resource};
    let seed = first_seed();
    let mut failures = Vec::new();
    for round in 0..rounds(4000) {
        let mut rng = Rng::new(seed ^ round.wrapping_mul(0x8000_000f));
        let number = |rng: &mut Rng| -> i64 {
            match rng.below(5) {
                0 => *rng.pick(&[i64::MIN, -1, 0, 1, i64::MAX]),
                1 => rng.next() as i64,
                _ => rng.below(100_000) as i64,
            }
        };
        let resources: Vec<Resource> = (0..rng.below(4))
            .map(|i| Resource {
                href: if rng.chance(4) {
                    odd_text(&mut rng)
                } else {
                    format!("OEBPS/ch{i}.xhtml")
                },
                chars: number(&mut rng),
            })
            .collect();
        let mut points: Vec<(usize, i64, i64)> = (0..rng.below(12))
            .map(|_| {
                let chapter = if rng.chance(6) {
                    rng.next() as usize
                } else {
                    rng.below(4)
                };
                (chapter, number(&mut rng), number(&mut rng))
            })
            .collect();
        if !rng.chance(4) {
            points.sort();
        }
        let map = Map { resources, points };
        let times: Vec<i64> = (0..4).map(|_| number(&mut rng)).collect();
        let hrefs = [
            "OEBPS/ch0.xhtml".to_string(),
            "/OEBPS/ch1.xhtml#x".to_string(),
            "OEBPS/ch%32.xhtml".to_string(),
            odd_text(&mut rng),
            "%".to_string(),
            "%zz%e9%".to_string(),
        ];
        failures.extend(guarded("alignment map", seed, round, || {
            for &ms in &times {
                let place = map.at_time(ms);
                assert!(place.progression.is_none_or(|p| (0.0..=1.0).contains(&p)));
            }
            for href in &hrefs {
                for fraction in [0.0, 0.5, 1.0, -4.0, 9.0, f64::NAN, f64::INFINITY] {
                    if let Some(place) = map.at_place(href, fraction) {
                        assert!(place.progression.is_none_or(|p| (0.0..=1.0).contains(&p)));
                        assert!(place.distance.is_none_or(|d| d >= 0));
                    }
                }
            }
        }));
    }
    report(failures);
}

// ---------------------------------------------------------------- requests

fn encoded(text: &str) -> String {
    text.bytes().map(|b| format!("%{b:02X}")).collect()
}

fn odd_param(rng: &mut Rng) -> String {
    match rng.below(8) {
        0 => rng
            .pick(
                &AWKWARD
                    .iter()
                    .map(|n| (*n as i64).to_string())
                    .collect::<Vec<_>>(),
            )
            .clone(),
        1 => (*rng.pick(&[
            "-1",
            "0",
            "1.5",
            "1e9",
            "NaN",
            "",
            "true",
            "null",
            "%",
            "'",
            "\"",
            "*",
            "a*",
            "\" OR 1=1 --",
            "NEAR(",
            "a AND",
            "(",
            "-",
            "^x",
            "x:y",
        ]))
        .to_string(),
        2 => "9".repeat(1 + rng.below(40)),
        3 => "é".repeat(rng.below(3000)),
        4 => (0..rng.below(300))
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(","),
        _ => odd_text(rng),
    }
}

/// Every reading endpoint with query values and ids nobody meant to send,
/// with the optional catalogues and device sync switched on. A wrong
/// request is the caller's mistake (4xx), never the server's (5xx).
#[tokio::test]
async fn odd_requests_never_break_the_server() {
    use axum::body::Body;
    use axum::http::{header, Method, Request};
    use base64::Engine;

    let server = TestServer::with_config(|c| {
        c.opds_enabled = true;
        c.kosync_enabled = true;
        c.abs_compat = true;
    })
    .await;
    let token = server.setup_admin().await;
    fill_library(&server.library());
    common::copy_fixture(
        "paper.pdf",
        &server.library().join("Pat Paper/A Test Paper.pdf"),
    );
    server.scan().await;
    let list = server.get("/api/works", &token).await.json();
    let works: Vec<String> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["id"].as_str().unwrap().to_string())
        .collect();
    let editions: Vec<(String, String)> = list["works"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|w| w["editions"].as_array().unwrap().clone())
        .map(|e| {
            (
                e["id"].as_str().unwrap().to_string(),
                e["kind"].as_str().unwrap().to_string(),
            )
        })
        .collect();
    let of_kind = |kind: &str| editions.iter().find(|e| e.1 == kind).unwrap().0.clone();
    let (epub, audio) = (of_kind("epub"), of_kind("audio"));
    let basic = format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode("admin:correct horse")
    );
    let key = books_server::auth::kosync_key("correct horse");

    let seed = first_seed();
    let mut rng = Rng::new(seed ^ 0x9000_0011);
    for round in 0..rounds(600) {
        let value = encoded(&odd_param(&mut rng));
        let other = encoded(&odd_param(&mut rng));
        let edition = rng.pick(&editions).0.clone();
        let work = rng.pick(&works).clone();
        let id = if rng.chance(5) {
            value.clone()
        } else {
            edition.clone()
        };
        let (method, path, body): (Method, String, Option<Value>) = match rng.below(24) {
            0 => (Method::GET, format!("/api/works?q={value}"), None),
            1 => (
                Method::GET,
                format!("/api/works?series={value}&author={other}"),
                None,
            ),
            2 => (
                Method::GET,
                format!("/api/works?limit={value}&offset={other}"),
                None,
            ),
            3 => (
                Method::GET,
                format!("/api/works?sort={value}&kind={other}"),
                None,
            ),
            4 => (Method::GET, format!("/api/works/{value}"), None),
            5 => (
                Method::GET,
                format!("/api/editions/{id}/ink?pages={value}"),
                None,
            ),
            6 => (Method::GET, format!("/api/editions/{id}/ink/{value}"), None),
            7 => (
                Method::GET,
                format!("/api/editions/{id}/tracks/{value}"),
                None,
            ),
            8 => (
                Method::GET,
                format!("/api/editions/{id}/cover?size={value}"),
                None,
            ),
            9 => (
                Method::GET,
                format!("/api/sync/pull?since={value}&limit={other}"),
                None,
            ),
            10 => (
                Method::GET,
                format!("/api/alignments/{epub}/{audio}/position?audio_ms={value}"),
                None,
            ),
            11 => (
                Method::GET,
                format!("/api/alignments/{epub}/{audio}/position?href={value}&progression={other}"),
                None,
            ),
            12 => {
                // A map of any shape, then questions put to it.
                let map = if rng.chance(3) {
                    odd_json(&mut rng, 0)
                } else {
                    json!({
                        "resources": [{ "href": odd_text(&mut rng), "chars": *rng.pick(AWKWARD) as i64 },
                                      { "href": "OEBPS/chapter1.xhtml", "chars": rng.below(5000) }],
                        "points": (0..rng.below(8)).map(|_| json!([rng.below(4), *rng.pick(AWKWARD) as i64, rng.below(90_000)])).collect::<Vec<_>>(),
                    })
                };
                (
                    Method::PUT,
                    format!("/api/alignments/{epub}/{audio}"),
                    Some(json!({ "format": "books-align-1", "map": map })),
                )
            }
            13 => (
                Method::PATCH,
                format!("/api/works/{work}"),
                Some(json!({
                    "title": odd_text(&mut rng), "authors": [odd_text(&mut rng)],
                    "series": odd_text(&mut rng), "series_index": *rng.pick(&[0.0, -1.0, 1e300, 2.5]),
                    "description": odd_text(&mut rng),
                })),
            ),
            14 => (
                Method::PATCH,
                format!("/api/works/{work}"),
                Some(odd_json(&mut rng, 0)),
            ),
            15 => (
                Method::GET,
                format!("/api/editions/{id}/annotations/export?format={value}"),
                None,
            ),
            16 => (
                Method::GET,
                format!("/opds/search?q={value}&page={other}"),
                None,
            ),
            17 => (
                Method::GET,
                format!("/opds/author?name={value}&page={other}"),
                None,
            ),
            18 => (
                Method::GET,
                format!("/opds/series/titles?name={value}&page={other}"),
                None,
            ),
            19 => (Method::GET, format!("/opds/all?page={value}"), None),
            20 => (Method::GET, format!("/opds/download/{id}/{value}"), None),
            21 => (Method::GET, format!("/kosync/syncs/progress/{value}"), None),
            22 => (
                Method::PUT,
                "/kosync/syncs/progress".to_string(),
                Some(json!({
                    "document": if rng.chance(2) { odd_text(&mut rng) } else { "0123456789abcdef0123456789abcdef".to_string() },
                    "progress": match rng.below(4) {
                        0 => odd_json(&mut rng, 2),
                        1 => json!(format!("/body/DocFragment[{}]/body/p[{}]/text().{}", odd_param(&mut rng), odd_param(&mut rng), odd_param(&mut rng))),
                        2 => json!(odd_param(&mut rng)),
                        _ => json!(odd_text(&mut rng)),
                    },
                    "percentage": if rng.chance(3) { odd_json(&mut rng, 3) } else { json!(*rng.pick(&[0.0, 0.5, 1.0, -1.0, 7.0, 1e300])) },
                    "device": odd_text(&mut rng),
                    "device_id": odd_text(&mut rng),
                })),
            ),
            _ => (
                Method::PATCH,
                "/abs/api/me/progress/batch/update".to_string(),
                Some(json!([{
                    "libraryItemId": id,
                    "currentTime": if rng.chance(3) { odd_json(&mut rng, 3) } else { json!(*rng.pick(&[0.0, -5.0, 12.5, 1e300])) },
                    "duration": if rng.chance(3) { odd_json(&mut rng, 3) } else { json!(*rng.pick(&[0.0, -5.0, 3600.0, 1e300])) },
                    "progress": *rng.pick(&[0.0, 0.5, 2.0, -1.0]),
                    "isFinished": rng.chance(2),
                }])),
            ),
        };
        let mut request = Request::builder().method(method.clone()).uri(&path);
        request = if path.starts_with("/opds") {
            request.header(header::AUTHORIZATION, &basic)
        } else if path.starts_with("/kosync") {
            request
                .header("x-auth-user", "admin")
                .header("x-auth-key", &key)
        } else {
            request.header(header::AUTHORIZATION, format!("Bearer {token}"))
        };
        let request = match &body {
            Some(value) => request
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(value.to_string())),
            None => request.body(Body::empty()),
        };
        // A path that is not a valid request at all never reaches the server.
        let Ok(request) = request else { continue };
        let reply = server.send(request).await;
        assert!(
            reply.status.as_u16() < 500,
            "seed {seed}, round {round}: {} for {method} {path} {}\n{}",
            reply.status,
            body.map(|b| b.to_string()).unwrap_or_default(),
            String::from_utf8_lossy(&reply.bytes)
        );
    }
    // And the library still lists and syncs afterwards.
    for path in [
        "/api/works",
        "/api/series",
        "/api/authors",
        "/api/sync/pull?since=0",
    ] {
        assert_eq!(
            server.get(path, &token).await.status,
            StatusCode::OK,
            "{path}"
        );
    }
}

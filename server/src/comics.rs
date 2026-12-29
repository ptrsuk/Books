//! Comics: a `.cbz` is a zip of pictures. The apps know it as a PDF with a
//! picture on each page, which is made here when somebody asks for it and
//! kept for a while in the config folder. The file in the library is only read.

use std::{
    fs::File,
    io::{self, BufReader, BufWriter, Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use anyhow::Context;
use image::{codecs::jpeg::JpegEncoder, DynamicImage, ImageReader, Limits};
use zip::ZipArchive;

use crate::{
    scanner::{
        extract::{Cover, Extracted},
        naming,
    },
    AppState,
};

/// A picture bigger than this is not read: no page is, and an archive made to
/// fill the memory would be.
const LARGEST_PICTURE: u64 = 120 * 1024 * 1024;
const MOST_PAGES: usize = 5000;
/// The long side of a page, in points.
const LONG_SIDE: f64 = 800.0;
/// How much room the PDFs that were made may take.
const KEEP_BYTES: u64 = 4 * 1024 * 1024 * 1024;

pub fn is_comic(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("cbz"))
}

type Archive = ZipArchive<BufReader<File>>;

/// Opens a comic and lists its pages in reading order.
fn open(path: &Path) -> anyhow::Result<(Archive, Vec<String>)> {
    let file = File::open(path).with_context(|| format!("opening {}", path.display()))?;
    let archive = ZipArchive::new(BufReader::new(file))
        .with_context(|| format!("reading comic {}", path.display()))?;
    let mut pages: Vec<String> = archive
        .file_names()
        .filter(|name| is_page(name))
        .map(str::to_owned)
        .collect();
    pages.sort_by(|a, b| naming::natural_cmp(a, b));
    pages.truncate(MOST_PAGES);
    anyhow::ensure!(
        !pages.is_empty(),
        "reading comic {}: there are no pictures in it",
        path.display()
    );
    Ok((archive, pages))
}

fn is_page(name: &str) -> bool {
    let hidden = name
        .split(['/', '\\'])
        .any(|part| part.starts_with('.') || part == "__MACOSX");
    let picture = name.rsplit_once('.').is_some_and(|(_, ext)| {
        ["jpg", "jpeg", "png", "webp", "gif"]
            .iter()
            .any(|known| ext.eq_ignore_ascii_case(known))
    });
    picture && !hidden
}

fn read_entry(archive: &mut Archive, name: &str) -> anyhow::Result<Vec<u8>> {
    let entry = archive.by_name(name)?;
    let mut bytes = Vec::new();
    entry.take(LARGEST_PICTURE + 1).read_to_end(&mut bytes)?;
    anyhow::ensure!(bytes.len() as u64 <= LARGEST_PICTURE, "it is far too big");
    Ok(bytes)
}

// ----------------------------------------------------------------- pictures

/// A picture as a PDF holds it: a JPEG, and what has to be said about it.
struct Picture {
    jpeg: Vec<u8>,
    width: u32,
    height: u32,
    colours: u8,
    /// Adobe's programs store the four inks upside down.
    inverted: bool,
}

/// Size and colours of a JPEG, from its headers alone. `None` for one that a
/// PDF cannot hold as it is.
fn look_at_jpeg(bytes: &[u8]) -> Option<(u32, u32, u8, bool)> {
    if !bytes.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let mut at = 2;
    let mut adobe = false;
    loop {
        while *bytes.get(at)? == 0xff && *bytes.get(at + 1)? == 0xff {
            at += 1;
        }
        if bytes[at] != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
            at += 2;
            continue;
        }
        let length = usize::from(u16::from_be_bytes([
            *bytes.get(at + 2)?,
            *bytes.get(at + 3)?,
        ]));
        let body = bytes.get(at + 4..at + 2 + length)?;
        match marker {
            // Baseline, extended and progressive: the kinds a PDF may hold.
            0xc0..=0xc2 => {
                let [bits, h1, h2, w1, w2, colours, ..] = *body else {
                    return None;
                };
                let (width, height) = (u16::from_be_bytes([w1, w2]), u16::from_be_bytes([h1, h2]));
                let fits = bits == 8 && width > 0 && height > 0 && [1, 3, 4].contains(&colours);
                return fits.then_some((width.into(), height.into(), colours, adobe));
            }
            0xee if body.starts_with(b"Adobe") => adobe = true,
            0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf | 0xd9 | 0xda => return None,
            _ => {}
        }
        at += 2 + length;
    }
}

fn picture(bytes: Vec<u8>) -> anyhow::Result<Picture> {
    if let Some((width, height, colours, adobe)) = look_at_jpeg(&bytes) {
        return Ok(Picture {
            jpeg: bytes,
            width,
            height,
            colours,
            inverted: adobe && colours == 4,
        });
    }
    let image = decode(&bytes)?;
    let (width, height) = (image.width(), image.height());
    let mut jpeg = Cursor::new(Vec::new());
    let mut encoder = JpegEncoder::new_with_quality(&mut jpeg, 90);
    let gray = matches!(
        image,
        DynamicImage::ImageLuma8(_) | DynamicImage::ImageLuma16(_)
    );
    if gray {
        encoder.encode_image(&image.to_luma8())?;
    } else {
        encoder.encode_image(&on_white(image))?;
    }
    Ok(Picture {
        jpeg: jpeg.into_inner(),
        width,
        height,
        colours: if gray { 1 } else { 3 },
        inverted: false,
    })
}

fn decode(bytes: &[u8]) -> anyhow::Result<DynamicImage> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(30_000);
    limits.max_image_height = Some(30_000);
    limits.max_alloc = Some(600 * 1024 * 1024);
    reader.limits(limits);
    Ok(reader.decode()?)
}

/// What is see-through shows white paper, and not whatever colour lies under it.
fn on_white(image: DynamicImage) -> image::RgbImage {
    if !image.color().has_alpha() {
        return image.into_rgb8();
    }
    let image = image.into_rgba8();
    image::RgbImage::from_fn(image.width(), image.height(), |x, y| {
        let [r, g, b, a] = image.get_pixel(x, y).0;
        let over = |c: u8| ((u16::from(c) * u16::from(a) + 255 * (255 - u16::from(a))) / 255) as u8;
        image::Rgb([over(r), over(g), over(b)])
    })
}

// ---------------------------------------------------------------------- PDF

/// Writes numbered objects one after another, noting where each begins.
struct PdfWriter<W: Write> {
    out: W,
    at: u64,
    starts: Vec<u64>,
}

impl<W: Write> PdfWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.out.write_all(bytes)?;
        self.at += bytes.len() as u64;
        Ok(())
    }

    fn object(&mut self, number: usize, body: &str, stream: Option<&[u8]>) -> io::Result<()> {
        if self.starts.len() <= number {
            self.starts.resize(number + 1, 0);
        }
        self.starts[number] = self.at;
        self.write(format!("{number} 0 obj\n{body}\n").as_bytes())?;
        if let Some(stream) = stream {
            self.write(b"stream\n")?;
            self.write(stream)?;
            self.write(b"\nendstream\n")?;
        }
        self.write(b"endobj\n")
    }
}

/// Text as a PDF writes it: UTF-16, spelled out in hexadecimal.
fn pdf_text(text: &str) -> String {
    let units: String = text.encode_utf16().map(|u| format!("{u:04X}")).collect();
    format!("<FEFF{units}>")
}

/// Makes the PDF of a comic and says how long it came out. The same comic
/// always makes the same PDF.
fn write_pdf(path: &Path, out: impl Write) -> anyhow::Result<u64> {
    const CATALOG: usize = 1;
    const PAGES: usize = 2;
    const INFO: usize = 3;
    const FONT: usize = 4;
    const FIRST: usize = 5;
    let (mut archive, names) = open(path)?;
    let info = comic_info(&mut archive);
    let mut pdf = PdfWriter {
        out,
        at: 0,
        starts: vec![0; FIRST],
    };
    pdf.write(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")?;
    let mut readable = 0;
    for (index, name) in names.iter().enumerate() {
        let [page, content, image] = [0, 1, 2].map(|n| FIRST + index * 3 + n);
        let read = read_entry(&mut archive, name).and_then(picture);
        let (width, height, drawing, resources) = match &read {
            Ok(found) => {
                readable += 1;
                let scale = LONG_SIDE / f64::from(found.width.max(found.height));
                let width = (f64::from(found.width) * scale).max(1.0);
                let height = (f64::from(found.height) * scale).max(1.0);
                let colours = match found.colours {
                    1 => "DeviceGray",
                    4 => "DeviceCMYK",
                    _ => "DeviceRGB",
                };
                let decode = if found.inverted {
                    " /Decode [1 0 1 0 1 0 1 0]"
                } else {
                    ""
                };
                let about = format!(
                    "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /{colours} \
                     /BitsPerComponent 8{decode} /Filter /DCTDecode /Length {} >>",
                    found.width,
                    found.height,
                    found.jpeg.len()
                );
                pdf.object(image, &about, Some(&found.jpeg))?;
                (
                    width,
                    height,
                    format!("q {width:.2} 0 0 {height:.2} 0 0 cm /I Do Q"),
                    format!("/XObject << /I {image} 0 R >>"),
                )
            }
            Err(e) => {
                tracing::warn!("page {name} of {}: {e:#}", path.display());
                pdf.object(image, "null", None)?;
                (
                    560.0,
                    LONG_SIDE,
                    "BT /F 16 Tf 150 400 Td (This page could not be read.) Tj ET".to_string(),
                    format!("/Font << /F {FONT} 0 R >>"),
                )
            }
        };
        pdf.object(
            content,
            &format!("<< /Length {} >>", drawing.len()),
            Some(drawing.as_bytes()),
        )?;
        pdf.object(
            page,
            &format!(
                "<< /Type /Page /Parent {PAGES} 0 R /MediaBox [0 0 {width:.2} {height:.2}] \
                 /Resources << {resources} >> /Contents {content} 0 R >>"
            ),
            None,
        )?;
    }
    anyhow::ensure!(
        readable > 0,
        "reading comic {}: none of its pictures can be read",
        path.display()
    );
    let kids: String = (0..names.len())
        .map(|index| format!("{} 0 R ", FIRST + index * 3))
        .collect();
    let direction = if info.right_to_left {
        " /ViewerPreferences << /Direction /R2L >>"
    } else {
        ""
    };
    pdf.object(
        CATALOG,
        &format!("<< /Type /Catalog /Pages {PAGES} 0 R{direction} >>"),
        None,
    )?;
    pdf.object(
        PAGES,
        &format!("<< /Type /Pages /Count {} /Kids [{kids}] >>", names.len()),
        None,
    )?;
    let title = info.title.or(info.series).unwrap_or_default();
    pdf.object(INFO, &format!("<< /Title {} >>", pdf_text(&title)), None)?;
    pdf.object(
        FONT,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        None,
    )?;
    let table = pdf.at;
    let mut end = format!("xref\n0 {}\n0000000000 65535 f \n", pdf.starts.len());
    for start in &pdf.starts[1..] {
        end.push_str(&format!("{start:010} 00000 n \n"));
    }
    end.push_str(&format!(
        "trailer\n<< /Size {} /Root {CATALOG} 0 R /Info {INFO} 0 R >>\nstartxref\n{table}\n%%EOF\n",
        pdf.starts.len()
    ));
    pdf.write(end.as_bytes())?;
    pdf.out.flush()?;
    Ok(pdf.at)
}

// ------------------------------------------------------------------ details

/// What `ComicInfo.xml` says, the file most comic programs put in the archive.
#[derive(Default)]
struct ComicInfo {
    title: Option<String>,
    series: Option<String>,
    number: Option<String>,
    writers: Vec<String>,
    summary: Option<String>,
    publisher: Option<String>,
    published: Option<String>,
    language: Option<String>,
    right_to_left: bool,
}

fn comic_info(archive: &mut Archive) -> ComicInfo {
    let name = archive
        .file_names()
        .find(|name| {
            name.rsplit(['/', '\\'])
                .next()
                .is_some_and(|file| file.eq_ignore_ascii_case("ComicInfo.xml"))
        })
        .map(str::to_owned);
    let text = name.and_then(|name| {
        let mut bytes = Vec::new();
        let entry = archive.by_name(&name).ok()?;
        entry.take(1024 * 1024).read_to_end(&mut bytes).ok()?;
        String::from_utf8(bytes).ok()
    });
    text.map(|text| parse_info(&text)).unwrap_or_default()
}

fn parse_info(text: &str) -> ComicInfo {
    let Ok(document) = roxmltree::Document::parse(text.trim_start_matches('\u{feff}')) else {
        return ComicInfo::default();
    };
    let field = |name: &str| {
        document
            .root_element()
            .children()
            .find(|n| n.tag_name().name().eq_ignore_ascii_case(name))
            .and_then(|n| n.text())
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(str::to_owned)
    };
    let people = |name: &str| -> Vec<String> {
        field(name)
            .map(|all| {
                all.split([',', ';'])
                    .map(str::trim)
                    .filter(|p| !p.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    };
    let writers = [people("Writer"), people("Penciller"), people("Artist")]
        .into_iter()
        .find(|found| !found.is_empty())
        .unwrap_or_default();
    let two = |name: &str| {
        field(name)
            .and_then(|v| v.parse::<u32>().ok())
            .map(|v| format!("-{v:02}"))
    };
    ComicInfo {
        title: field("Title"),
        series: field("Series"),
        number: field("Number"),
        writers,
        summary: field("Summary"),
        publisher: field("Publisher"),
        published: field("Year").map(|year| match (two("Month"), two("Day")) {
            (Some(month), Some(day)) => format!("{year}{month}{day}"),
            (Some(month), None) => format!("{year}{month}"),
            _ => year,
        }),
        language: field("LanguageISO"),
        right_to_left: field("Manga").is_some_and(|m| m.eq_ignore_ascii_case("YesAndRightToLeft")),
    }
}

/// "The Night Bus 003 (2011) (Digital)" is number 3 of The Night Bus.
fn series_in_name(name: &str) -> (String, Option<f64>) {
    let mut plain = String::new();
    let mut depth = 0usize;
    for c in name.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => plain.push(c),
            _ => {}
        }
    }
    let plain = plain.replace('_', " ");
    let mut words: Vec<&str> = plain.split_whitespace().collect();
    let number = words.last().and_then(|last| {
        let lower = last.to_lowercase();
        let digits = lower
            .trim_start_matches('#')
            .trim_start_matches("vol.")
            .trim_start_matches(['v', 'c']);
        digits
            .starts_with(|c: char| c.is_ascii_digit())
            .then(|| digits.parse::<f64>().ok())
            .flatten()
    });
    // A lone number is the title ("300"), and so is a year ("Akira 1988").
    let number = number.filter(|n| words.len() > 1 && *n < 1900.0);
    if number.is_some() {
        words.pop();
        while words.last().is_some_and(|w| {
            ["-", "vol", "vol.", "volume", "issue", "chapter", "#"]
                .contains(&w.to_lowercase().as_str())
        }) && words.len() > 1
        {
            words.pop();
        }
    }
    (words.join(" "), number)
}

/// Reads a comic for the library: its details, its first page as the cover,
/// and how big its PDF is.
pub fn extract(path: &Path) -> anyhow::Result<Extracted> {
    let (mut archive, pages) = open(path)?;
    let info = comic_info(&mut archive);
    let name = path
        .file_stem()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (named, named_number) = series_in_name(&name);
    let number = info
        .number
        .as_deref()
        .and_then(|n| n.parse::<f64>().ok())
        .or(named_number);
    let series = info
        .series
        .or_else(|| named_number.is_some().then(|| named.clone()));
    let title = info.title.unwrap_or_else(|| match (&series, number) {
        (Some(series), Some(number)) => format!("{series} #{number}"),
        _ => named,
    });
    let cover = pages.iter().take(5).find_map(|page| {
        let bytes = read_entry(&mut archive, page).ok()?;
        decode(&bytes).ok().map(Cover::Decoded)
    });
    let made_size = write_pdf(path, io::sink())?;
    Ok(Extracted {
        title: Some(title).filter(|t| !t.is_empty()),
        authors: info.writers,
        series_index: number.filter(|_| series.is_some()),
        series,
        description: info.summary,
        language: info.language,
        publisher: info.publisher,
        published: info.published,
        pages: Some(pages.len() as i64),
        mime: Some("application/pdf".into()),
        cover,
        made_size: Some(made_size as i64),
        ..Default::default()
    })
}

// ------------------------------------------------------------------ serving

/// One at a time: a PDF asked for twice is made once, and a small server is
/// not asked to make many together.
static MAKING: Mutex<()> = Mutex::new(());

/// The PDF of a comic, made now unless it still is there from before.
fn made(folder: &Path, source: &Path, hash: &str) -> anyhow::Result<PathBuf> {
    let target = folder.join(format!("{hash}.pdf"));
    if target.is_file() {
        return Ok(target);
    }
    let _one = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    if target.is_file() {
        return Ok(target);
    }
    std::fs::create_dir_all(folder)?;
    let partial = folder.join(format!("{hash}.part"));
    let written = File::create(&partial).map_err(anyhow::Error::from);
    let done = written.and_then(|file| {
        let mut out = BufWriter::new(file);
        write_pdf(source, &mut out)?;
        let file = out.into_inner().map_err(|e| e.into_error())?;
        // The time of the comic itself: made again it is still the same file
        // to an app that has half of it.
        if let Ok(changed) = std::fs::metadata(source).and_then(|m| m.modified()) {
            let _ = file.set_modified(changed);
        }
        Ok(())
    });
    if let Err(e) = done {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    std::fs::rename(&partial, &target)?;
    make_room(folder, &target, KEEP_BYTES);
    Ok(target)
}

/// Removes the PDFs made longest ago once they take too much room.
pub(crate) fn make_room(folder: &Path, keep: &Path, most: u64) {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return;
    };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let about = entry.metadata().ok()?;
            let made = about.created().or_else(|_| about.accessed()).ok()?;
            Some((made, about.len(), entry.path()))
        })
        .collect();
    files.sort();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    for (_, size, path) in files {
        if total <= most {
            break;
        }
        if path != keep && std::fs::remove_file(&path).is_ok() {
            total -= size;
        }
    }
}

/// The file to hand out for an edition: its own, the PDF of a comic, or the
/// EPUB of a book in another format.
pub async fn file_of(state: &AppState, path: String, hash: String) -> anyhow::Result<PathBuf> {
    let source = PathBuf::from(path);
    if !is_comic(&source) || !source.is_file() {
        return crate::convert::file_of(state, source, hash).await;
    }
    let folder = state.config.comics_dir();
    tokio::task::spawn_blocking(move || made(&folder, &source, &hash)).await?
}

/// Forgets the PDFs of comics that are no longer in the library.
pub async fn tidy(state: &AppState) -> sqlx::Result<()> {
    let folder = state.config.comics_dir();
    if !folder.is_dir() {
        return Ok(());
    }
    let rows: Vec<(String,)> = sqlx::query_as(
        "SELECT file_hash FROM edition WHERE made_size IS NOT NULL AND missing_since IS NULL",
    )
    .fetch_all(&state.db)
    .await?;
    let known: std::collections::HashSet<String> = rows
        .into_iter()
        .map(|(hash,)| format!("{hash}.pdf"))
        .collect();
    let Ok(entries) = std::fs::read_dir(&folder) else {
        return Ok(());
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".pdf") && !known.contains(&name) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
    use zip::write::SimpleFileOptions;

    fn encoded(image: DynamicImage, format: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        image.write_to(&mut out, format).unwrap();
        out.into_inner()
    }

    fn comic(path: &Path, files: &[(&str, Vec<u8>)]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in files {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    fn colour(width: u32, height: u32) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_pixel(width, height, Rgb([200, 30, 30])))
    }

    const INFO: &str = "<?xml version=\"1.0\"?><ComicInfo><Title>Out at Sea</Title>\
        <Series>The Night Bus</Series><Number>3</Number><Writer>Ada Quill, Bo Lark</Writer>\
        <Year>2011</Year><Month>4</Month><Summary>They go to sea.</Summary>\
        <Manga>YesAndRightToLeft</Manga><LanguageISO>en</LanguageISO></ComicInfo>";

    #[test]
    fn a_comic_becomes_a_pdf_with_a_picture_on_each_page() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("The Night Bus 003.cbz");
        let clear = DynamicImage::ImageRgba8(RgbaImage::from_pixel(40, 20, Rgba([0, 0, 0, 0])));
        comic(
            &path,
            &[
                ("page10.png", encoded(clear, ImageFormat::Png)),
                ("page2.jpg", encoded(colour(200, 100), ImageFormat::Jpeg)),
                ("page1.jpg", encoded(colour(100, 200), ImageFormat::Jpeg)),
                ("page3.jpg", b"not a picture".to_vec()),
                ("__MACOSX/._page1.jpg", b"junk".to_vec()),
                ("notes.txt", b"hello".to_vec()),
                ("ComicInfo.xml", INFO.as_bytes().to_vec()),
            ],
        );
        let about = extract(&path).unwrap();
        assert_eq!(about.title.as_deref(), Some("Out at Sea"));
        assert_eq!(about.series.as_deref(), Some("The Night Bus"));
        assert_eq!(about.series_index, Some(3.0));
        assert_eq!(about.authors, ["Ada Quill", "Bo Lark"]);
        assert_eq!(about.published.as_deref(), Some("2011-04"));
        assert_eq!(about.pages, Some(4));
        assert!(about.cover.is_some());

        let made = made(&dir.path().join("made"), &path, "abc").unwrap();
        let bytes = std::fs::read(&made).unwrap();
        assert_eq!(bytes.len() as i64, about.made_size.unwrap());
        let pdf = lopdf::Document::load_mem(&bytes).unwrap();
        let sizes: Vec<(i64, i64)> = pdf
            .page_iter()
            .map(|id| {
                let page = pdf.get_dictionary(id).unwrap();
                let bounds = page.get(b"MediaBox").unwrap().as_array().unwrap();
                let side = |n: usize| bounds[n].as_float().unwrap().round() as i64;
                (side(2), side(3))
            })
            .collect();
        // Page 2 comes before page 10, and the one that cannot be read is there too.
        assert_eq!(sizes, [(400, 800), (800, 400), (560, 800), (800, 400)]);
        let catalog = pdf.catalog().unwrap();
        let shown = catalog
            .get(b"ViewerPreferences")
            .unwrap()
            .as_dict()
            .unwrap();
        assert_eq!(shown.get(b"Direction").unwrap().as_name().unwrap(), b"R2L");
        // The JPEG is in there just as it was.
        let first = encoded(colour(100, 200), ImageFormat::Jpeg);
        assert!(bytes.windows(first.len()).any(|w| w == first));

        // Made again it is the same file, down to its time.
        let before = std::fs::metadata(&made).unwrap().modified().unwrap();
        std::fs::remove_file(&made).unwrap();
        let again = super::made(&dir.path().join("made"), &path, "abc").unwrap();
        assert_eq!(std::fs::read(&again).unwrap(), bytes);
        assert_eq!(
            std::fs::metadata(&again).unwrap().modified().unwrap(),
            before
        );
    }

    #[test]
    fn see_through_pictures_lie_on_white() {
        let clear = DynamicImage::ImageRgba8(RgbaImage::from_pixel(4, 4, Rgba([0, 0, 0, 0])));
        assert_eq!(on_white(clear).get_pixel(1, 1).0, [255, 255, 255]);
    }

    #[test]
    fn an_archive_without_pictures_is_not_a_comic() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.cbz");
        comic(&path, &[("readme.txt", b"hello".to_vec())]);
        assert!(extract(&path).is_err());
        comic(&path, &[("1.jpg", b"hello".to_vec())]);
        assert!(extract(&path).is_err());
        std::fs::write(&path, b"no archive").unwrap();
        assert!(extract(&path).is_err());
    }

    #[test]
    fn numbers_are_found_in_file_names() {
        let read = |name| series_in_name(name);
        assert_eq!(
            read("The Night Bus 003 (2011) (Digital)"),
            ("The Night Bus".into(), Some(3.0))
        );
        assert_eq!(read("Night Bus - Vol. 2"), ("Night Bus".into(), Some(2.0)));
        assert_eq!(read("Night Bus v04"), ("Night Bus".into(), Some(4.0)));
        assert_eq!(read("Night_Bus_#1.5"), ("Night Bus".into(), Some(1.5)));
        assert_eq!(read("300"), ("300".into(), None));
        assert_eq!(read("Rockets 1988"), ("Rockets 1988".into(), None));
        assert_eq!(read("Night Bus"), ("Night Bus".into(), None));
    }

    #[test]
    fn the_oldest_make_room() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a", "b", "c"] {
            std::fs::write(dir.path().join(name), [0u8; 100]).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(30));
        }
        make_room(dir.path(), &dir.path().join("c"), 150);
        let left: Vec<bool> = ["a", "b", "c"]
            .iter()
            .map(|n| dir.path().join(n).exists())
            .collect();
        assert_eq!(left, [false, false, true]);
    }
}

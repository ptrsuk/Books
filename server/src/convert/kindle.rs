//! Kindle books: the older kind (MOBI, one long page of HTML with places given
//! as distances into it) and the newer (KF8, in an `.azw3`: skeletons of pages
//! and the pieces that go into them). A file may hold both; the newer is read.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    io::Read,
    ops::Range,
};

use anyhow::{bail, ensure, Context};

use super::{
    markup::{self, Attributes, Keep, Page},
    picture_kind, Book, Line, Locked,
};

const NONE: u32 = u32::MAX;
/// More text than this in one book is a broken file.
const MOST_TEXT: usize = 200 * 1024 * 1024;

/// More files than this in one EPUB make it slow to open.
const MOST_PAGES: usize = 1500;

fn u16_at(bytes: &[u8], at: usize) -> Option<usize> {
    let [a, b] = *bytes.get(at..at + 2)? else {
        return None;
    };
    Some(u16::from_be_bytes([a, b]).into())
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    let [a, b, c, d] = *bytes.get(at..at + 4)? else {
        return None;
    };
    Some(u32::from_be_bytes([a, b, c, d]))
}

/// A number written seven bits to the byte, the last of which has its top bit
/// set, and how many bytes it took.
fn number(bytes: &[u8]) -> Option<(usize, usize)> {
    let mut value = 0;
    for (at, b) in bytes.iter().take(4).enumerate() {
        value = value << 7 | usize::from(b & 0x7f);
        if b & 0x80 != 0 {
            return Some((value, at + 1));
        }
    }
    None
}

// ------------------------------------------------------------- the records

struct Records<'a> {
    file: &'a [u8],
    starts: Vec<usize>,
}

impl<'a> Records<'a> {
    fn new(file: &'a [u8]) -> anyhow::Result<Self> {
        let count = u16_at(file, 76).context("it is cut short")?;
        let mut starts: Vec<usize> = (0..count)
            .map_while(|i| u32_at(file, 78 + i * 8))
            .map(|at| (at as usize).min(file.len()))
            .collect();
        starts.push(file.len());
        ensure!(starts.len() > 1, "it is empty");
        Ok(Self { file, starts })
    }

    fn get(&self, index: usize) -> Option<&'a [u8]> {
        let (start, end) = (*self.starts.get(index)?, *self.starts.get(index + 1)?);
        self.file.get(start..end)
    }
}

/// The first record of a book: what it is called and where its parts are.
struct Header<'a> {
    record: &'a [u8],
    extra: HashMap<u32, Vec<&'a [u8]>>,
    version: u32,
    utf8: bool,
}

impl<'a> Header<'a> {
    fn new(record: &'a [u8]) -> anyhow::Result<Self> {
        ensure!(
            record.get(16..20) == Some(b"MOBI"),
            "it is not a Kindle book"
        );
        let length = u32_at(record, 20).context("it is cut short")? as usize;
        let mut extra: HashMap<u32, Vec<&[u8]>> = HashMap::new();
        if u32_at(record, 128).unwrap_or(0) & 0x40 != 0 {
            let start = 16 + length;
            if record.get(start..start + 4) == Some(b"EXTH") {
                let count = u32_at(record, start + 8).unwrap_or(0);
                let mut at = start + 12;
                for _ in 0..count {
                    let (Some(kind), Some(size)) = (u32_at(record, at), u32_at(record, at + 4))
                    else {
                        break;
                    };
                    let size = size as usize;
                    let Some(value) = (size >= 8).then(|| record.get(at + 8..at + size)).flatten()
                    else {
                        break;
                    };
                    extra.entry(kind).or_default().push(value);
                    at += size;
                }
            }
        }
        Ok(Self {
            record,
            extra,
            version: u32_at(record, 36).unwrap_or(0),
            utf8: u32_at(record, 28) == Some(65001),
        })
    }

    /// A place in the file, if the header is long enough to have one there.
    fn index(&self, at: usize) -> Option<usize> {
        let length = u32_at(self.record, 20)? as usize;
        if at + 4 > 16 + length {
            return None;
        }
        u32_at(self.record, at)
            .filter(|v| *v != NONE)
            .map(|v| v as usize)
    }

    fn decode(&self, bytes: &[u8]) -> String {
        if self.utf8 {
            String::from_utf8_lossy(bytes).into_owned()
        } else {
            encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned()
        }
    }

    fn texts(&self, kind: u32) -> Vec<String> {
        self.extra
            .get(&kind)
            .into_iter()
            .flatten()
            .map(|v| plain(&self.decode(v)))
            .filter(|v| !v.is_empty())
            .collect()
    }

    fn text(&self, kind: u32) -> Option<String> {
        self.texts(kind).into_iter().next()
    }

    fn value(&self, kind: u32) -> Option<usize> {
        u32_at(self.extra.get(&kind)?.first()?, 0)
            .filter(|v| *v != NONE)
            .map(|v| v as usize)
    }

    fn title(&self) -> Option<String> {
        self.text(503).or_else(|| {
            let at = u32_at(self.record, 84)? as usize;
            let length = u32_at(self.record, 88)? as usize;
            let name = self.record.get(at..at.checked_add(length)?)?;
            Some(plain(&self.decode(name))).filter(|t| !t.is_empty())
        })
    }

    fn language(&self) -> Option<String> {
        if let Some(language) = self.text(524) {
            return Some(language);
        }
        // Windows' numbers for languages.
        Some(
            match u32_at(self.record, 92)? & 0x3ff {
                1 => "ar",
                4 => "zh",
                5 => "cs",
                6 => "da",
                7 => "de",
                8 => "el",
                9 => "en",
                10 => "es",
                11 => "fi",
                12 => "fr",
                13 => "he",
                14 => "hu",
                16 => "it",
                17 => "ja",
                18 => "ko",
                19 => "nl",
                20 => "no",
                21 => "pl",
                22 => "pt",
                25 => "ru",
                29 => "sv",
                31 => "tr",
                _ => return None,
            }
            .to_string(),
        )
    }
}

/// Details are at times written with the entities of HTML in them.
fn plain(text: &str) -> String {
    let text = text.trim_matches('\0').trim();
    if text.contains('&') && !text.contains('<') {
        return crate::booktext::plain_text(text);
    }
    text.to_string()
}

// ------------------------------------------------------------ the squeezing

/// The older squeezing: a byte that repeats what came before, a space and a
/// letter in one, or a few letters as they are.
fn unpack_plain(data: &[u8], out: &mut Vec<u8>) {
    let begin = out.len();
    let mut at = 0;
    while let Some(&b) = data.get(at) {
        at += 1;
        match b {
            0 | 0x09..=0x7f => out.push(b),
            1..=8 => {
                let end = (at + usize::from(b)).min(data.len());
                out.extend_from_slice(&data[at..end]);
                at = end;
            }
            0xc0..=0xff => out.extend([b' ', b ^ 0x80]),
            0x80..=0xbf => {
                let Some(&next) = data.get(at) else { return };
                at += 1;
                let pair = usize::from(b) << 8 | usize::from(next);
                let back = (pair >> 3) & 0x7ff;
                if back == 0 || back > out.len() - begin {
                    continue;
                }
                for _ in 0..(pair & 7) + 3 {
                    out.push(out[out.len() - back]);
                }
            }
        }
    }
}

/// The newer one: words out of a list, the common ones in fewer bits.
struct Huffman {
    /// By the first eight bits: how many bits, whether that is all, and the
    /// highest code of that many bits.
    quick: Vec<(u32, bool, u64)>,
    /// By how many bits: the lowest and highest code.
    slow: Vec<(u64, u64)>,
    words: Vec<(Vec<u8>, bool)>,
}

impl Huffman {
    fn new(records: &Records, first: usize, count: usize) -> Option<Self> {
        let huff = records.get(first)?;
        if !huff.starts_with(b"HUFF") {
            return None;
        }
        let (one, two) = (u32_at(huff, 8)? as usize, u32_at(huff, 12)? as usize);
        let highest = |code: u32, bits: u32| ((u64::from(code) + 1) << (32 - bits)) - 1;
        let quick = (0..256)
            .map(|i| {
                let v = u32_at(huff, one + i * 4)?;
                let bits = v & 0x1f;
                (bits > 0).then(|| (bits, v & 0x80 != 0, highest(v >> 8, bits)))
            })
            .collect::<Option<Vec<_>>>()?;
        let mut slow = vec![(0, 0)];
        for bits in 1..=32u32 {
            let at = two + (bits as usize - 1) * 8;
            slow.push((
                u64::from(u32_at(huff, at)?) << (32 - bits),
                highest(u32_at(huff, at + 4)?, bits),
            ));
        }
        let mut words = Vec::new();
        for index in first + 1..first + count {
            let record = records.get(index)?;
            if !record.starts_with(b"CDIC") {
                return None;
            }
            let all = u32_at(record, 8)? as usize;
            let bits = u32_at(record, 12)?.min(20);
            for i in 0..(1usize << bits).min(all.saturating_sub(words.len())) {
                let at = 16 + u16_at(record, 16 + i * 2)?;
                let length = u16_at(record, at)?;
                let word = record.get(at + 2..at + 2 + (length & 0x7fff))?;
                words.push((word.to_vec(), length & 0x8000 != 0));
            }
        }
        Some(Self { quick, slow, words })
    }

    fn unpack(&self, data: &[u8], out: &mut Vec<u8>, depth: usize) -> anyhow::Result<()> {
        ensure!(depth < 32 && out.len() < MOST_TEXT, "its text is garbled");
        let total = data.len() * 8;
        let mut at = 0;
        while at < total {
            // The next 32 bits, with nothing after the end.
            let byte = at / 8;
            let mut window = 0u64;
            for i in 0..5 {
                window = window << 8 | u64::from(data.get(byte + i).copied().unwrap_or(0));
            }
            let code = (window >> (8 - at % 8)) & 0xffff_ffff;
            let (mut bits, sure, mut highest) = self.quick[(code >> 24) as usize];
            if !sure {
                while bits < 32 && code < self.slow[bits as usize].0 {
                    bits += 1;
                }
                highest = self.slow[bits as usize].1;
            }
            at += bits as usize;
            if at > total {
                break;
            }
            let word = highest
                .checked_sub(code)
                .and_then(|over| self.words.get((over >> (32 - bits)) as usize))
                .context("its text is garbled")?;
            if word.1 {
                out.extend_from_slice(&word.0);
            } else {
                self.unpack(&word.0, out, depth + 1)?;
            }
        }
        Ok(())
    }
}

/// A record of text without what is put after it: how the last letter goes
/// on, and other notes.
fn without_trailer(record: &[u8], flags: usize) -> &[u8] {
    let mut end = record.len();
    let mut each = flags >> 1;
    while each != 0 {
        if each & 1 != 0 {
            // This number is read from its end.
            let mut size = 0;
            for (i, b) in record[..end].iter().rev().take(4).enumerate() {
                size |= usize::from(b & 0x7f) << (7 * i);
                if b & 0x80 != 0 {
                    break;
                }
            }
            end = end.saturating_sub(size);
        }
        each >>= 1;
    }
    if flags & 1 != 0 && end > 0 {
        end = end.saturating_sub(usize::from(record[end - 1] & 3) + 1);
    }
    &record[..end]
}

/// All the text of the book whose first record is `start`.
fn text(records: &Records, start: usize, header: &Header) -> anyhow::Result<Vec<u8>> {
    let record = header.record;
    let count = u16_at(record, 8).unwrap_or(0);
    let flags = if header.index(240).is_some() {
        u16_at(record, 242).unwrap_or(0)
    } else {
        0
    };
    let packing = u16_at(record, 0).unwrap_or(0);
    // How much text there is. The count of records can be nonsense, and what follows the text is not text.
    let length = match u32_at(record, 4) {
        Some(length) if length > 0 => length as usize,
        _ => usize::MAX,
    };
    let huffman = match packing {
        17480 => {
            let first = header.index(112).context("its text is garbled")?;
            let count = header.index(116).context("its text is garbled")?;
            Some(Huffman::new(records, start + first, count).context("its text is garbled")?)
        }
        1 | 2 => None,
        other => bail!("its text is squeezed in an unknown way ({other})"),
    };
    let mut out = Vec::new();
    for index in 1..=count {
        if out.len() >= length {
            break;
        }
        let Some(data) = records.get(start + index) else {
            break;
        };
        let data = without_trailer(data, flags);
        match (&huffman, packing) {
            (Some(huffman), _) => huffman.unpack(data, &mut out, 0)?,
            (None, 1) => out.extend_from_slice(data),
            _ => unpack_plain(data, &mut out),
        }
        ensure!(out.len() < MOST_TEXT, "it is far too big");
    }
    Ok(out)
}

// -------------------------------------------------------------- the indexes

/// One line of an index: its name, and what is said about it by number.
struct Entry {
    name: Vec<u8>,
    says: BTreeMap<u8, Vec<usize>>,
}

impl Entry {
    fn get(&self, tag: u8, at: usize) -> Option<usize> {
        self.says.get(&tag)?.get(at).copied()
    }
}

struct Index<'a> {
    entries: Vec<Entry>,
    words: Vec<&'a [u8]>,
}

impl Index<'_> {
    fn word(&self, at: usize) -> Option<&[u8]> {
        let record = self.words.get(at >> 16)?;
        let at = at & 0xffff;
        let (length, took) = number(record.get(at..)?)?;
        record.get(at + took..at + took + length)
    }
}

fn read_index<'a>(records: &Records<'a>, first: usize) -> Option<Index<'a>> {
    let top = records.get(first).filter(|r| r.starts_with(b"INDX"))?;
    let tags_at = u32_at(top, 4)? as usize;
    let count = u32_at(top, 24)? as usize;
    let words = u32_at(top, 52).unwrap_or(0) as usize;
    if top.get(tags_at..tags_at + 4)? != b"TAGX" {
        return None;
    }
    let tags_end = tags_at + u32_at(top, tags_at + 4)? as usize;
    let controls = u32_at(top, tags_at + 8)? as usize;
    let (tags, _) = top.get(tags_at + 12..tags_end)?.as_chunks::<4>();
    let mut entries = Vec::new();
    for index in first + 1..=first + count {
        let record = records.get(index).filter(|r| r.starts_with(b"INDX"))?;
        let places = u32_at(record, 20)? as usize;
        let lines = u32_at(record, 24)? as usize;
        for line in 0..lines {
            let start = u16_at(record, places + 4 + line * 2)?;
            let end = match line + 1 < lines {
                true => u16_at(record, places + 6 + line * 2)?,
                false => places,
            };
            let entry = record.get(start..end)?;
            let length = usize::from(*entry.first()?);
            let name = entry.get(1..1 + length)?.to_vec();
            let control = entry.get(1 + length..1 + length + controls)?;
            let mut rest = &entry[1 + length + controls..];
            let mut next = || {
                let (value, took) = number(rest)?;
                rest = &rest[took..];
                Some((value, took))
            };
            // First how much there is of each, then the numbers themselves.
            enum Much {
                Values(usize),
                Bytes(usize),
            }
            let mut much = Vec::new();
            let mut byte = 0;
            for tag in tags {
                let [tag, each, mask, end] = *tag;
                if end == 1 {
                    byte += 1;
                    continue;
                }
                let value = control.get(byte)? & mask;
                if value == 0 {
                    continue;
                }
                let each = usize::from(each);
                much.push((
                    tag,
                    each,
                    if value == mask && mask.count_ones() > 1 {
                        Much::Bytes(next()?.0)
                    } else {
                        Much::Values(usize::from(value >> mask.trailing_zeros()) * each)
                    },
                ));
            }
            let mut says: BTreeMap<u8, Vec<usize>> = BTreeMap::new();
            for (tag, _, much) in much {
                let values = says.entry(tag).or_default();
                match much {
                    Much::Values(count) => {
                        for _ in 0..count {
                            values.push(next()?.0);
                        }
                    }
                    Much::Bytes(bytes) => {
                        let mut read = 0;
                        while read < bytes {
                            let (value, took) = next()?;
                            values.push(value);
                            read += took;
                        }
                    }
                }
            }
            entries.push(Entry { name, says });
        }
    }
    let words = (0..words)
        .filter_map(|i| records.get(first + 1 + count + i))
        .collect();
    Some(Index { entries, words })
}

// ------------------------------------------------------------- the pictures

/// Kindle's own wrapping of a font.
fn font(record: &[u8]) -> Option<Vec<u8>> {
    let size = u32_at(record, 4)? as usize;
    let flags = u32_at(record, 8)?;
    let start = u32_at(record, 12)? as usize;
    let key_length = u32_at(record, 16)? as usize;
    let key_at = u32_at(record, 20)? as usize;
    let mut data = record.get(start..)?.to_vec();
    if flags & 2 != 0 {
        let key = record.get(key_at..key_at + key_length)?;
        if key.is_empty() {
            return None;
        }
        for (i, b) in data.iter_mut().take(1040).enumerate() {
            *b ^= key[i % key.len()];
        }
    }
    if flags & 1 == 0 {
        return Some(data);
    }
    let mut out = Vec::new();
    flate2::read::ZlibDecoder::new(data.as_slice())
        .take(size.min(100 * 1024 * 1024) as u64)
        .read_to_end(&mut out)
        .ok()?;
    Some(out)
}

/// The pictures and fonts of a book, by their number in it. Only what the text
/// uses is put into the EPUB.
struct Resources<'a> {
    records: Records<'a>,
    first: usize,
    used: BTreeMap<usize, Option<String>>,
}

impl Resources<'_> {
    fn name(&mut self, number: usize) -> Option<String> {
        if let Some(known) = self.used.get(&number) {
            return known.clone();
        }
        let name = self.records.get(self.first + number).and_then(|record| {
            if let Some((ending, _)) = picture_kind(record) {
                return Some(format!("image{number:05}.{ending}"));
            }
            record
                .starts_with(b"FONT")
                .then(|| font(record))
                .flatten()
                .map(|f| match f.get(..4) {
                    Some(b"OTTO") => format!("font{number:05}.otf"),
                    _ => format!("font{number:05}.ttf"),
                })
        });
        self.used.insert(number, name.clone());
        name
    }

    fn put_into(self, book: &mut Book) {
        for (number, name) in self.used {
            let (Some(name), Some(record)) = (name, self.records.get(self.first + number)) else {
                continue;
            };
            match picture_kind(record) {
                Some((_, mime)) => book.other(name, mime, record.to_vec()),
                None => {
                    let mime = if name.ends_with("otf") {
                        "font/otf"
                    } else {
                        "font/ttf"
                    };
                    book.other(name, mime, font(record).unwrap_or_default());
                }
            }
        }
    }
}

// -------------------------------------------------------------------- books

pub fn read(file: &[u8]) -> anyhow::Result<Book> {
    if file.get(60..68) == Some(b"TEXtREAd") {
        return palm_text(file);
    }
    ensure!(
        file.get(60..68) == Some(b"BOOKMOBI"),
        "it is not a Kindle book, or of a kind that is not known (KFX)"
    );
    let records = Records::new(file)?;
    let old = Header::new(records.get(0).context("it is cut short")?)?;
    if u16_at(old.record, 12).unwrap_or(0) != 0 {
        return Err(Locked.into());
    }
    let pictures = old.index(108).unwrap_or(usize::MAX / 2);
    let resources = Resources {
        records: Records::new(file)?,
        first: pictures,
        used: BTreeMap::new(),
    };
    if old.version >= 8 {
        return kf8(&records, 0, &old, resources);
    }
    // A newer book after the older one, with the same pictures.
    if let Some(start) = old.value(121) {
        if let Some(new) = records.get(start).and_then(|r| Header::new(r).ok()) {
            if new.version >= 8 {
                match kf8(&records, start, &new, resources) {
                    Ok(book) => return Ok(book),
                    Err(e) => tracing::debug!("the newer half of a Kindle book: {e:#}"),
                }
                let resources = Resources {
                    records: Records::new(file)?,
                    first: pictures,
                    used: BTreeMap::new(),
                };
                return mobi6(&records, &old, resources);
            }
        }
    }
    mobi6(&records, &old, resources)
}

/// The oldest kind of all: plain text for a Palm.
fn palm_text(file: &[u8]) -> anyhow::Result<Book> {
    let records = Records::new(file)?;
    let first = records.get(0).context("it is cut short")?;
    if u16_at(first, 12).unwrap_or(0) != 0 {
        return Err(Locked.into());
    }
    let mut out = Vec::new();
    for index in 1..=u16_at(first, 8).unwrap_or(0) {
        let Some(data) = records.get(index) else {
            break;
        };
        match u16_at(first, 0) {
            Some(1) => out.extend_from_slice(data),
            Some(2) => unpack_plain(data, &mut out),
            _ => bail!("its text is squeezed in an unknown way"),
        }
    }
    let mut book = if out
        .windows(5)
        .take(2000)
        .any(|w| w.eq_ignore_ascii_case(b"<html"))
    {
        let mut book = Book::default();
        let html = encoding_rs::WINDOWS_1252.decode(&out).0;
        let page = Page {
            title: "",
            language: None,
            styles: &[],
        };
        let xhtml = markup::to_xhtml(&html, &page, &mut |tag, _| {
            if tag == "img" {
                Keep::No
            } else {
                Keep::Yes
            }
        });
        book.page("text.xhtml", xhtml);
        book
    } else {
        super::text::read(&out)?
    };
    if book.title.is_none() {
        let name = file[..32].split(|b| *b == 0).next().unwrap_or_default();
        let name = encoding_rs::WINDOWS_1252.decode(name).0.replace('_', " ");
        book.title = Some(name.trim().to_string()).filter(|t| !t.is_empty());
    }
    Ok(book)
}

fn details(header: &Header) -> Book {
    // "Austen, Jane; Other, An" in one, or one after another.
    let authors = header
        .texts(100)
        .iter()
        .flat_map(|a| a.split([';', '&']))
        .map(|a| a.trim().to_string())
        .filter(|a| !a.is_empty())
        .collect();
    let towards = |kind: u32| header.text(kind).unwrap_or_default().to_lowercase();
    Book {
        title: header.title(),
        authors,
        language: header.language(),
        publisher: header.text(101),
        published: header.text(106),
        description: header.text(103),
        identifier: header.text(104),
        right_to_left: towards(527) == "rtl" || towards(525).ends_with("rl"),
        fixed: towards(122) == "true",
        ..Default::default()
    }
}

fn cover(header: &Header, resources: &mut Resources) -> Option<String> {
    let offset = header.value(201).or(header.value(202))?;
    resources.name(offset).filter(|n| n.starts_with("image"))
}

const CASE_STYLE: &str = "img{max-width:100%}";

// ---------------------------------------------------------------- the older

/// The digits after `name=` in a tag, as links and pictures give them.
fn attribute<'a>(attrs: &'a Attributes, name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(n, _)| n == name)
        .map(|(_, v)| v.as_str())
}

fn find_ignoring_case(text: &[u8], what: &[u8], from: usize) -> Option<usize> {
    text.get(from..)?
        .windows(what.len())
        .position(|w| w.eq_ignore_ascii_case(what))
        .map(|at| at + from)
}

/// Where a place in the text really is: not in the middle of a tag, and after
/// the page break it points at.
fn settle(text: &[u8], at: usize) -> usize {
    let mut at = at.min(text.len());
    let from = at.saturating_sub(2000);
    if let Some(open) = text[from..at]
        .iter()
        .rposition(|b| matches!(b, b'<' | b'>'))
    {
        if text[from + open] == b'<' {
            at = from + open;
        }
    }
    loop {
        let blank = text[at..]
            .iter()
            .take_while(|b| b.is_ascii_whitespace())
            .count();
        let next = &text[at + blank..];
        if next.len() < 15 || !next[..14].eq_ignore_ascii_case(b"<mbp:pagebreak") {
            break;
        }
        at += blank + markup::tag_end(next);
        if let Some(close) = text[at..].strip_prefix(b"</mbp:pagebreak>") {
            at = text.len() - close.len();
        }
    }
    // Not in the middle of a letter either.
    while at > 0 && text.get(at).is_some_and(|b| b & 0xc0 == 0x80) {
        at -= 1;
    }
    at
}

fn mobi6(records: &Records, header: &Header, mut resources: Resources) -> anyhow::Result<Book> {
    let text = text(records, 0, header)?;
    ensure!(!text.is_empty(), "there is no text in it");
    let mut book = details(header);
    // Every place that is linked to, in the text or from the contents.
    let mut places = BTreeSet::new();
    let mut from = 0;
    while let Some(at) = find_ignoring_case(&text, b"filepos=", from) {
        from = at + 8;
        let digits: String = text[from..]
            .iter()
            .skip_while(|b| matches!(b, b'"' | b'\'' | b' '))
            .take_while(|b| b.is_ascii_digit())
            .map(|b| char::from(*b))
            .collect();
        places.extend(digits.parse::<usize>().ok());
    }
    let lines: Vec<(usize, String, usize)> = header
        .index(244)
        .and_then(|first| read_index(records, first))
        .map(|index| {
            index
                .entries
                .iter()
                .filter_map(|e| {
                    let title = plain(&header.decode(index.word(e.get(3, 0)?)?));
                    Some((e.get(1, 0)?, title, e.get(4, 0).unwrap_or(0)))
                })
                .filter(|(_, title, _)| !title.is_empty())
                .collect()
        })
        .unwrap_or_default();
    places.extend(lines.iter().map(|l| l.0));
    places.retain(|at| *at <= text.len());

    // Cut at the page breaks.
    let mut cuts = vec![0];
    let mut from = 0;
    while let Some(at) = find_ignoring_case(&text, b"<mbp:pagebreak", from) {
        from = at + 14;
        cuts.push(settle(&text, at));
    }
    cuts.dedup();
    let whole = |range: Range<usize>| -> bool {
        // Something to see, and not only the tags between two breaks.
        let part = &text[range];
        let mut inside = false;
        part.iter().any(|b| {
            match b {
                b'<' => inside = true,
                b'>' => inside = false,
                b if !inside && !b.is_ascii_whitespace() => return true,
                _ => {}
            }
            false
        }) || find_ignoring_case(part, b"<img", 0).is_some()
    };
    let mut parts: Vec<Range<usize>> = Vec::new();
    for (i, start) in cuts.iter().enumerate() {
        let range = *start..cuts.get(i + 1).copied().unwrap_or(text.len());
        match parts.last_mut() {
            Some(last) if range.is_empty() || !whole(range.clone()) => last.end = range.end,
            Some(last) if !whole(last.clone()) => last.end = range.end,
            _ => parts.push(range),
        }
    }
    // A dictionary begins a page for every word.
    if parts.len() > MOST_PAGES {
        let small = text.len() / MOST_PAGES;
        parts = parts.into_iter().fold(Vec::new(), |mut all, part| {
            match all.last_mut() {
                Some(last) if last.len() < small => last.end = part.end,
                _ => all.push(part),
            }
            all
        });
    }
    let settled: BTreeMap<usize, usize> = places.iter().map(|p| (*p, settle(&text, *p))).collect();
    let part_of = |at: usize| {
        parts
            .iter()
            .rposition(|p| p.start <= at)
            .unwrap_or_default()
    };
    let name = |part: usize| format!("part{part:04}.xhtml");
    let link = |place: usize| {
        let at = settled.get(&place)?;
        let part = part_of(*at);
        Some(if *at == parts[part].start {
            name(part)
        } else {
            format!("{}#filepos{at}", name(part))
        })
    };
    let marks: BTreeSet<usize> = settled.values().copied().collect();
    let title = book.title.clone().unwrap_or_default();
    let language = book.language.clone();
    let page = Page {
        title: &title,
        language: language.as_deref(),
        styles: &["style.css"],
    };
    for (index, part) in parts.iter().enumerate() {
        let mut html = Vec::with_capacity(part.len() + 256);
        let mut at = part.start;
        for mark in marks.range(part.start + 1..part.end) {
            html.extend_from_slice(&text[at..*mark]);
            html.extend_from_slice(format!("<a id=\"filepos{mark}\"></a>").as_bytes());
            at = *mark;
        }
        html.extend_from_slice(&text[at..part.end]);
        let html = header.decode(&html);
        let xhtml = markup::to_xhtml(&html, &page, &mut |tag, attrs| {
            old_element(tag, attrs, &link, &mut resources)
        });
        book.page(name(index), xhtml);
    }
    let mut contents: Vec<Line> = lines
        .iter()
        .filter_map(|(at, title, level)| {
            Some(Line {
                title: title.clone(),
                level: *level,
                href: link(*at)?,
            })
        })
        .collect();
    if contents.len() < 2 {
        let listed = contents_in_text(&text, header, &link);
        if listed.len() > contents.len() {
            contents = listed;
        }
    }
    book.contents = contents;
    book.other("style.css", "text/css", CASE_STYLE.into());
    book.cover = cover(header, &mut resources);
    resources.put_into(&mut book);
    Ok(book)
}

/// A book with no index of its contents may still have a page of them, which
/// its guide points at.
fn contents_in_text(
    text: &[u8],
    header: &Header,
    link: &dyn Fn(usize) -> Option<String>,
) -> Vec<Line> {
    let number_after = |tag: &[u8]| -> Option<usize> {
        let at = find_ignoring_case(tag, b"filepos=", 0)? + 8;
        let digits: Vec<u8> = tag[at..]
            .iter()
            .skip_while(|b| matches!(b, b'"' | b'\'' | b' '))
            .take_while(|b| b.is_ascii_digit())
            .copied()
            .collect();
        String::from_utf8(digits).ok()?.parse().ok()
    };
    let mut from = 0;
    let mut start = None;
    while let Some(at) = find_ignoring_case(text, b"<reference", from) {
        let end = at + markup::tag_end(&text[at..]);
        let tag = &text[at..end];
        if find_ignoring_case(tag, b"\"toc\"", 0).is_some() {
            start = number_after(tag);
        }
        from = end;
    }
    let Some(start) = start.filter(|s| *s < text.len()) else {
        return Vec::new();
    };
    let start = settle(text, start);
    let end = find_ignoring_case(text, b"<mbp:pagebreak", start).unwrap_or(text.len());
    let mut out: Vec<Line> = Vec::new();
    let mut from = start;
    while let Some(at) = find_ignoring_case(&text[..end], b"<a ", from) {
        let open = at + markup::tag_end(&text[at..]);
        let close = find_ignoring_case(&text[..end], b"</a", open).unwrap_or(end);
        from = open;
        let title = crate::booktext::plain_text(&header.decode(&text[open..close]));
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        if let Some(href) = number_after(&text[at..open]).and_then(link) {
            if !title.is_empty() && out.last().is_none_or(|l| l.href != href) {
                out.push(Line {
                    title,
                    level: 0,
                    href,
                });
            }
        }
    }
    out
}

/// A length as the older books give it: "1em", "12" (pixels) or "5%".
fn length(value: &str) -> Option<String> {
    let value = value.trim();
    let digits = value.trim_end_matches(|c: char| c.is_ascii_alphabetic() || c == '%');
    digits.parse::<f64>().ok()?;
    let unit = &value[digits.len()..];
    matches!(unit, "" | "em" | "px" | "pt" | "%" | "ex")
        .then(|| format!("{digits}{}", if unit.is_empty() { "px" } else { unit }))
}

fn old_element(
    tag: &str,
    attrs: &mut Attributes,
    link: &dyn Fn(usize) -> Option<String>,
    resources: &mut Resources,
) -> Keep {
    match tag {
        // What the program that made the file left for itself.
        "guide" | "reference" => return Keep::No,
        _ if tag.contains(':') => return Keep::Inside,
        "a" => {
            if let Some(at) = attribute(attrs, "filepos") {
                let href = at.trim().parse().ok().and_then(link);
                attrs.retain(|(n, _)| n != "filepos" && n != "href");
                attrs.extend(href.map(|h| ("href".to_string(), h)));
            }
        }
        "img" => {
            let number = ["recindex", "hirecindex", "lowrecindex"]
                .iter()
                .find_map(|n| attribute(attrs, n))
                .and_then(|n| n.trim().parse::<usize>().ok());
            let name = number
                .and_then(|n| n.checked_sub(1))
                .and_then(|n| resources.name(n));
            let Some(name) = name else {
                return Keep::No;
            };
            attrs.retain(|(n, _)| !n.ends_with("recindex") && n != "src");
            attrs.push(("src".into(), name));
            if attribute(attrs, "alt").is_none() {
                attrs.push(("alt".into(), String::new()));
            }
        }
        // A paragraph's width is how far it begins to the right, and its
        // height the room above it.
        "p" | "div" | "blockquote" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            let mut style = String::new();
            if let Some(indent) = attribute(attrs, "width").and_then(length) {
                style.push_str(&format!("text-indent:{indent};"));
            }
            if let Some(above) = attribute(attrs, "height").and_then(length) {
                style.push_str(&format!("margin-top:{above};"));
                if tag == "p" {
                    style.push_str("margin-bottom:0;");
                }
            }
            if let Some(align) = attribute(attrs, "align") {
                if ["left", "right", "center", "justify"].contains(&align) {
                    style.push_str(&format!("text-align:{align};"));
                }
            }
            attrs.retain(|(n, _)| !matches!(n.as_str(), "width" | "height" | "align"));
            if !style.is_empty() {
                match attrs.iter_mut().find(|(n, _)| n == "style") {
                    Some((_, given)) => *given = format!("{style}{given}"),
                    None => attrs.push(("style".into(), style)),
                }
            }
        }
        _ => {}
    }
    Keep::Yes
}

// ---------------------------------------------------------------- the newer

/// Numbers in links are written with 32 digits.
fn base32(text: &str) -> Option<usize> {
    let digits: &str = &text[..text
        .find(|c: char| !c.is_ascii_alphanumeric())
        .unwrap_or(text.len())];
    usize::from_str_radix(digits, 32).ok()
}

/// "kindle:pos:fid:0001:off:0000000000": which piece, and how far into it.
fn place(link: &str) -> Option<(usize, usize)> {
    let rest = link.strip_prefix("kindle:pos:fid:")?;
    let (piece, offset) = rest.split_once(":off:")?;
    Some((base32(piece)?, base32(offset)?))
}

/// The page of a KF8 book that begins at `start` in its text.
struct Made {
    start: usize,
    html: Vec<u8>,
}

fn kf8(
    records: &Records,
    start: usize,
    header: &Header,
    mut resources: Resources,
) -> anyhow::Result<Book> {
    if u16_at(header.record, 12).unwrap_or(0) != 0 {
        return Err(Locked.into());
    }
    let raw = text(records, start, header)?;
    ensure!(!raw.is_empty(), "there is no text in it");
    // The text, then the style sheets and drawings.
    let flows: Vec<Range<usize>> = header
        .index(192)
        .and_then(|at| records.get(start + at))
        .filter(|r| r.starts_with(b"FDST"))
        .map(|record| {
            let count = u32_at(record, 8).unwrap_or(0) as usize;
            (0..count)
                .map_while(|i| {
                    let from = u32_at(record, 12 + i * 8)? as usize;
                    let to = (u32_at(record, 16 + i * 8)? as usize).min(raw.len());
                    Some(from.min(to)..to)
                })
                .collect()
        })
        .filter(|flows: &Vec<_>| !flows.is_empty())
        .unwrap_or_else(|| std::iter::once(0..raw.len()).collect());
    let main = &raw[flows[0].clone()];
    let index = |at: usize| {
        header
            .index(at)
            .and_then(|first| read_index(records, start + first))
    };
    let pieces: Vec<(usize, usize)> = index(248)
        .map(|index| {
            index
                .entries
                .iter()
                .map(|e| {
                    let at = std::str::from_utf8(&e.name)
                        .ok()
                        .and_then(|n| n.parse().ok());
                    (at.unwrap_or(0), e.get(6, 1).unwrap_or(0))
                })
                .collect()
        })
        .unwrap_or_default();
    let mut made: Vec<Made> = Vec::new();
    let mut next = 0;
    for skeleton in index(252).map(|i| i.entries).unwrap_or_default() {
        let (Some(count), Some(at), Some(length)) =
            (skeleton.get(1, 0), skeleton.get(6, 0), skeleton.get(6, 1))
        else {
            continue;
        };
        let mut from = at + length;
        let mut html = main.get(at..from).context("it is cut short")?.to_vec();
        for (insert, length) in pieces.iter().skip(next).take(count) {
            let piece = main.get(from..from + length).context("it is cut short")?;
            let into = insert.saturating_sub(at).min(html.len());
            html.splice(into..into, piece.iter().copied());
            from += length;
        }
        next += count;
        made.push(Made { start: at, html });
    }
    if made.is_empty() {
        made.push(Made {
            start: 0,
            html: main.to_vec(),
        });
    }

    let lines: Vec<(usize, usize, String, usize)> = index(244)
        .map(|index| {
            index
                .entries
                .iter()
                .filter_map(|e| {
                    let title = plain(&header.decode(index.word(e.get(3, 0)?)?));
                    let (piece, offset) = (e.get(6, 0)?, e.get(6, 1).unwrap_or(0));
                    Some((piece, offset, title, e.get(4, 0).unwrap_or(0)))
                })
                .filter(|l| !l.2.is_empty())
                .collect()
        })
        .unwrap_or_default();

    // Every place that is linked to gets a name on the tag that is there.
    let mut places: BTreeSet<(usize, usize)> = lines.iter().map(|l| (l.0, l.1)).collect();
    for page in &made {
        let mut from = 0;
        while let Some(at) = find_ignoring_case(&page.html, b"kindle:pos:fid:", from) {
            from = at + 15;
            let end = (at + 60).min(page.html.len());
            let link = String::from_utf8_lossy(&page.html[at..end]);
            places.extend(place(&link));
        }
    }
    let name = |page: usize| format!("part{page:04}.xhtml");
    let mut links: HashMap<(usize, usize), String> = HashMap::new();
    let mut names: BTreeMap<(usize, usize), String> = BTreeMap::new();
    for (piece, offset) in places {
        let Some((insert, _)) = pieces.get(piece) else {
            continue;
        };
        let at = insert + offset;
        let page = made.iter().rposition(|m| m.start <= at).unwrap_or_default();
        let href = match named_tag(&made[page].html, at - made[page].start.min(at)) {
            Some((_, Some(id))) => format!("{}#{id}", name(page)),
            Some((tag, None)) => {
                let id = format!("place{piece}-{offset}");
                let id = names.entry((page, tag)).or_insert(id);
                format!("{}#{id}", name(page))
            }
            None => name(page),
        };
        links.insert((piece, offset), href);
    }
    // From the end, so that the places before stay where they are.
    for ((page, tag), id) in names.iter().rev() {
        let html = &mut made[*page].html;
        let after = tag
            + 1
            + html[tag + 1..]
                .iter()
                .take_while(|b| b.is_ascii_alphanumeric())
                .count();
        html.splice(after..after, format!(" id=\"{id}\"").into_bytes());
    }

    let mut book = details(header);
    let title = book.title.clone().unwrap_or_default();
    let language = book.language.clone();
    let mut used = BTreeSet::new();
    for (index, page) in made.iter().enumerate() {
        let html = header.decode(&page.html);
        let about = Page {
            title: &title,
            language: language.as_deref(),
            styles: &[],
        };
        let xhtml = markup::to_xhtml(&html, &about, &mut |tag, attrs| {
            // Notes of the program that made the file.
            attrs.retain(|(n, _)| n != "aid" && !n.starts_with("data-amzn"));
            for (attribute, value) in attrs.iter_mut() {
                if value.contains("kindle:") {
                    *value = new_link(value, &links, &flows, &raw, &mut used, &mut resources);
                }
                if attribute == "href" && value.is_empty() && tag != "a" {
                    return Keep::No;
                }
            }
            let gone = attrs.iter().any(|(n, v)| n == "src" && v.is_empty());
            if tag == "img" && gone {
                return Keep::No;
            }
            attrs.retain(|(n, v)| !(n == "href" && v.is_empty()));
            Keep::Yes
        });
        book.page(name(index), xhtml);
    }
    // Style sheets may ask for others.
    let mut done = BTreeSet::new();
    while let Some(flow) = used.iter().find(|f| !done.contains(*f)).copied() {
        done.insert(flow);
        let bytes = &raw[flows[flow].clone()];
        let (file, mime) = flow_name(flow, bytes);
        let content = header.decode(bytes);
        let content = links_in_style(&content, &mut |link| {
            new_link(link, &links, &flows, &raw, &mut used, &mut resources)
        });
        book.other(file, mime, content.into_bytes());
    }
    book.contents = lines
        .into_iter()
        .filter_map(|(piece, offset, title, level)| {
            Some(Line {
                title,
                level,
                href: links.get(&(piece, offset))?.clone(),
            })
        })
        .collect();
    book.cover = cover(header, &mut resources);
    resources.put_into(&mut book);
    Ok(book)
}

/// The tag that is at a place in a page, or before it, and its name if it has
/// one. `None` before anything on the page.
fn named_tag(html: &[u8], at: usize) -> Option<(usize, Option<String>)> {
    let mut end = at.min(html.len().saturating_sub(1)) + 1;
    loop {
        let open = html.get(..end)?.iter().rposition(|b| *b == b'<')?;
        end = open;
        let tag = &html[open..open + markup::tag_end(&html[open..])];
        if !tag.get(1).is_some_and(|b| b.is_ascii_alphabetic()) {
            continue;
        }
        let text = String::from_utf8_lossy(tag);
        let name: String = text[1..]
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if matches!(
            name.as_str(),
            "html" | "head" | "body" | "meta" | "link" | "title"
        ) {
            return None;
        }
        let id = [" id=\"", " id='"].iter().find_map(|start| {
            let rest = &text[text.find(start)? + 5..];
            let id = &rest[..rest.find(['"', '\''])?];
            (!id.is_empty()).then(|| id.to_string())
        });
        return Some((open, id));
    }
}

fn flow_name(flow: usize, bytes: &[u8]) -> (String, &'static str) {
    if find_ignoring_case(&bytes[..bytes.len().min(2000)], b"<svg", 0).is_some() {
        (format!("drawing{flow:04}.svg"), "image/svg+xml")
    } else {
        (format!("style{flow:04}.css"), "text/css")
    }
}

/// What a link of Kindle's own kind points at, as the EPUB has it. Empty for
/// something that is not there.
fn new_link(
    link: &str,
    places: &HashMap<(usize, usize), String>,
    flows: &[Range<usize>],
    raw: &[u8],
    used: &mut BTreeSet<usize>,
    resources: &mut Resources,
) -> String {
    let found = if link.starts_with("kindle:pos:") {
        place(link).and_then(|p| places.get(&p).cloned())
    } else if let Some(number) = link.strip_prefix("kindle:embed:") {
        base32(number)
            .and_then(|n| n.checked_sub(1))
            .and_then(|n| resources.name(n))
    } else if let Some(number) = link.strip_prefix("kindle:flow:") {
        base32(number).filter(|n| *n < flows.len()).map(|n| {
            used.insert(n);
            flow_name(n, &raw[flows[n].clone()]).0
        })
    } else {
        // Among other words, as in a style.
        return links_in_style(link, &mut |inner| {
            if inner == link {
                return String::new();
            }
            new_link(inner, places, flows, raw, used, resources)
        });
    };
    found.unwrap_or_default()
}

/// Every `kindle:` link in a style sheet, made into another.
fn links_in_style(style: &str, change: &mut dyn FnMut(&str) -> String) -> String {
    let mut out = String::with_capacity(style.len());
    let mut rest = style;
    while let Some(at) = rest.find("kindle:") {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ';' | '<'))
            .unwrap_or(rest.len());
        out.push_str(&change(&rest[..end]));
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

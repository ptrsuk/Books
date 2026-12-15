//! Chapter markers embedded in audio files, read without external tools:
//! MP4/M4B (QuickTime chapter track or Nero `chpl` list) and MP3 (ID3v2 `CHAP`).

use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

/// `(start in milliseconds, title)`, in playing order.
pub type Chapters = Vec<(i64, String)>;

/// Largest metadata block we are willing to load (a `moov` atom or ID3 tag).
const MAX_METADATA_BYTES: u64 = 64 * 1024 * 1024;

pub fn read(path: &Path) -> Chapters {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase());
    let result = match ext.as_deref() {
        Some("m4b" | "m4a" | "mp4") => mp4(path),
        Some("mp3") => id3(path),
        _ => None,
    };
    let mut chapters = result.unwrap_or_default();
    chapters.sort_by_key(|c| c.0);
    chapters
}

fn be_u16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn be_u32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

fn be_u64(b: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(b.get(at..at + 8)?.try_into().ok()?))
}

// ---------------------------------------------------------------------- MP4

/// Child atoms of `data` as `(type, payload)`.
fn atoms(data: &[u8]) -> Vec<([u8; 4], &[u8])> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while let (Some(size32), Some(kind)) = (be_u32(data, at), data.get(at + 4..at + 8)) {
        let (size, header) = match size32 {
            0 => (data.len() - at, 8),
            1 => match be_u64(data, at + 8) {
                Some(s) => (s as usize, 16),
                None => break,
            },
            s => (s as usize, 8),
        };
        if size < header || at + size > data.len() {
            break;
        }
        out.push((kind.try_into().unwrap(), &data[at + header..at + size]));
        at += size;
    }
    out
}

fn child<'a>(data: &'a [u8], kind: &[u8; 4]) -> Option<&'a [u8]> {
    atoms(data)
        .into_iter()
        .find(|(k, _)| k == kind)
        .map(|(_, d)| d)
}

fn descend<'a>(mut data: &'a [u8], path: &[&[u8; 4]]) -> Option<&'a [u8]> {
    for kind in path {
        data = child(data, kind)?;
    }
    Some(data)
}

/// Load the `moov` atom without reading the (huge) media data around it.
fn read_moov(file: &mut File) -> Option<Vec<u8>> {
    let len = file.metadata().ok()?.len();
    let mut at = 0u64;
    while at + 8 <= len {
        file.seek(SeekFrom::Start(at)).ok()?;
        let mut header = [0u8; 16];
        file.read_exact(&mut header[..8]).ok()?;
        let mut size = be_u32(&header, 0)? as u64;
        let mut header_len = 8;
        if size == 1 {
            file.read_exact(&mut header[8..]).ok()?;
            size = be_u64(&header, 8)?;
            header_len = 16;
        } else if size == 0 {
            size = len - at;
        }
        if size < header_len {
            return None;
        }
        if &header[4..8] == b"moov" {
            let body = size - header_len;
            if body > MAX_METADATA_BYTES {
                return None;
            }
            let mut moov = vec![0u8; body as usize];
            file.read_exact(&mut moov).ok()?;
            return Some(moov);
        }
        at += size;
    }
    None
}

fn mp4(path: &Path) -> Option<Chapters> {
    let mut file = File::open(path).ok()?;
    let moov = read_moov(&mut file)?;
    // The chapter track is what Apple's players use; the Nero list is the
    // older convention. Files often carry both.
    quicktime_chapters(&moov, &mut file)
        .filter(|c| !c.is_empty())
        .or_else(|| nero_chapters(&moov))
}

/// `moov/udta/chpl`: a flat list of start times (100 ns units) and titles.
fn nero_chapters(moov: &[u8]) -> Option<Chapters> {
    let chpl = descend(moov, &[b"udta", b"chpl"])?;
    let version = *chpl.first()?;
    // Version 1 has four reserved bytes before the count.
    let mut at = if version == 1 { 8 } else { 4 };
    let count = *chpl.get(at)? as usize;
    at += 1;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let start = be_u64(chpl, at)?;
        let len = *chpl.get(at + 8)? as usize;
        let title = chpl.get(at + 9..at + 9 + len)?;
        out.push((
            (start / 10_000) as i64,
            String::from_utf8_lossy(title).trim().to_string(),
        ));
        at += 9 + len;
    }
    Some(out)
}

fn track_id(trak: &[u8]) -> Option<u32> {
    let tkhd = child(trak, b"tkhd")?;
    match *tkhd.first()? {
        1 => be_u32(tkhd, 20),
        _ => be_u32(tkhd, 12),
    }
}

/// A text track referenced by another track's `tref/chap`: each sample is
/// one chapter title, and the sample times are the chapter starts.
fn quicktime_chapters(moov: &[u8], file: &mut File) -> Option<Chapters> {
    let traks: Vec<&[u8]> = atoms(moov)
        .into_iter()
        .filter(|(k, _)| k == b"trak")
        .map(|(_, d)| d)
        .collect();
    let chapter_ids: Vec<u32> = traks
        .iter()
        .filter_map(|t| descend(t, &[b"tref", b"chap"]))
        .flat_map(|chap| {
            chap.as_chunks::<4>()
                .0
                .iter()
                .map(|c| u32::from_be_bytes(*c))
        })
        .collect();
    let trak = traks
        .iter()
        .find(|t| track_id(t).is_some_and(|id| chapter_ids.contains(&id)))?;

    let mdia = child(trak, b"mdia")?;
    let mdhd = child(mdia, b"mdhd")?;
    let timescale = match *mdhd.first()? {
        1 => be_u32(mdhd, 20)?,
        _ => be_u32(mdhd, 12)?,
    } as u64;
    if timescale == 0 {
        return None;
    }
    let stbl = descend(mdia, &[b"minf", b"stbl"])?;

    // Sample durations.
    let stts = child(stbl, b"stts")?;
    let mut durations = Vec::new();
    for i in 0..be_u32(stts, 4)? as usize {
        let count = be_u32(stts, 8 + i * 8)?;
        let delta = be_u32(stts, 12 + i * 8)? as u64;
        if durations.len() + count as usize > 100_000 {
            return None;
        }
        durations.extend(std::iter::repeat_n(delta, count as usize));
    }

    // Sample sizes.
    let stsz = child(stbl, b"stsz")?;
    let fixed_size = be_u32(stsz, 4)?;
    let sample_count = be_u32(stsz, 8)? as usize;
    if sample_count > 100_000 {
        return None;
    }
    let size_of = |i: usize| -> Option<u64> {
        if fixed_size != 0 {
            Some(fixed_size as u64)
        } else {
            be_u32(stsz, 12 + i * 4).map(u64::from)
        }
    };

    // Chunk offsets, and how many samples each chunk holds.
    let chunk_offsets: Vec<u64> = if let Some(stco) = child(stbl, b"stco") {
        (0..be_u32(stco, 4)? as usize)
            .map(|i| be_u32(stco, 8 + i * 4).map(u64::from))
            .collect::<Option<_>>()?
    } else {
        let co64 = child(stbl, b"co64")?;
        (0..be_u32(co64, 4)? as usize)
            .map(|i| be_u64(co64, 8 + i * 8))
            .collect::<Option<_>>()?
    };
    let stsc = child(stbl, b"stsc")?;
    let runs: Vec<(u32, u32)> = (0..be_u32(stsc, 4)? as usize)
        .map(|i| Some((be_u32(stsc, 8 + i * 12)?, be_u32(stsc, 12 + i * 12)?)))
        .collect::<Option<_>>()?;

    let mut out = Vec::with_capacity(sample_count);
    let mut sample = 0usize;
    let mut time = 0u64;
    'chunks: for (chunk_index, chunk_offset) in chunk_offsets.iter().enumerate() {
        let chunk_number = chunk_index as u32 + 1;
        let per_chunk = runs
            .iter()
            .rev()
            .find(|(first, _)| *first <= chunk_number)
            .map(|(_, n)| *n)
            .unwrap_or(1);
        let mut offset = *chunk_offset;
        for _ in 0..per_chunk {
            if sample >= sample_count {
                break 'chunks;
            }
            let size = size_of(sample)?;
            if (2..=4096).contains(&size) {
                let mut buf = vec![0u8; size as usize];
                file.seek(SeekFrom::Start(offset)).ok()?;
                file.read_exact(&mut buf).ok()?;
                let len = (be_u16(&buf, 0)? as usize).min(buf.len() - 2);
                out.push((
                    (time * 1000 / timescale) as i64,
                    decode_text(&buf[2..2 + len]),
                ));
            }
            offset += size;
            time += durations.get(sample).copied().unwrap_or(0);
            sample += 1;
        }
    }
    Some(out)
}

fn utf16(bytes: &[u8], big_endian: bool) -> String {
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if big_endian {
                u16::from_be_bytes(*pair)
            } else {
                u16::from_le_bytes(*pair)
            }
        })
        .collect();
    String::from_utf16_lossy(&units)
}

/// UTF-8, or UTF-16 when it starts with a byte order mark.
fn decode_text(bytes: &[u8]) -> String {
    let text = match bytes {
        [0xFE, 0xFF, rest @ ..] => utf16(rest, true),
        [0xFF, 0xFE, rest @ ..] => utf16(rest, false),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    };
    text.trim_matches(['\0', ' ']).to_string()
}

// ---------------------------------------------------------------------- ID3

fn syncsafe(b: &[u8], at: usize) -> Option<u32> {
    let b = b.get(at..at + 4)?;
    Some(
        b.iter()
            .fold(0u32, |acc, byte| (acc << 7) | (*byte & 0x7F) as u32),
    )
}

/// Frames of an ID3v2.3 / 2.4 block as `(id, payload)`.
fn id3_frames(data: &[u8], version: u8) -> Vec<(&[u8], &[u8])> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while let Some(id) = data.get(at..at + 4) {
        if id[0] == 0 {
            break; // padding
        }
        let size = match version {
            4 => syncsafe(data, at + 4),
            _ => be_u32(data, at + 4),
        };
        let Some(size) = size.map(|s| s as usize) else {
            break;
        };
        let Some(payload) = data.get(at + 10..at + 10 + size) else {
            break;
        };
        out.push((id, payload));
        at += 10 + size;
    }
    out
}

/// An ID3 text frame payload: one encoding byte, then the text.
fn id3_text(payload: &[u8]) -> String {
    let Some((encoding, text)) = payload.split_first() else {
        return String::new();
    };
    let decoded = match encoding {
        0 => text.iter().map(|b| *b as char).collect(),
        1 => match text {
            [0xFE, 0xFF, rest @ ..] => utf16(rest, true),
            [0xFF, 0xFE, rest @ ..] => utf16(rest, false),
            _ => utf16(text, false),
        },
        2 => utf16(text, true),
        _ => String::from_utf8_lossy(text).into_owned(),
    };
    decoded.trim_matches(['\0', ' ']).to_string()
}

fn id3(path: &Path) -> Option<Chapters> {
    let mut file = File::open(path).ok()?;
    let mut header = [0u8; 10];
    file.read_exact(&mut header).ok()?;
    if &header[..3] != b"ID3" {
        return None;
    }
    let version = header[3];
    let flags = header[5];
    // Only 2.3 and 2.4, and not the rarely used whole-tag unsynchronisation.
    if !(3..=4).contains(&version) || flags & 0x80 != 0 {
        return None;
    }
    let size = syncsafe(&header, 6)? as u64;
    if size > MAX_METADATA_BYTES {
        return None;
    }
    let mut tag = vec![0u8; size as usize];
    file.read_exact(&mut tag).ok()?;
    let mut body = &tag[..];
    if flags & 0x40 != 0 {
        // Skip the extended header.
        let ext = match version {
            4 => syncsafe(body, 0)? as usize,
            _ => be_u32(body, 0)? as usize + 4,
        };
        body = body.get(ext..)?;
    }

    let mut out = Vec::new();
    for (id, payload) in id3_frames(body, version) {
        if id != b"CHAP" {
            continue;
        }
        // Element id (terminated), start ms, end ms, two byte offsets, sub-frames.
        let Some(end_of_id) = payload.iter().position(|b| *b == 0) else {
            continue;
        };
        let Some(start_ms) = be_u32(payload, end_of_id + 1) else {
            continue;
        };
        let sub = payload.get(end_of_id + 17..).unwrap_or(&[]);
        let title = id3_frames(sub, version)
            .into_iter()
            .find(|(id, _)| *id == b"TIT2")
            .map(|(_, p)| id3_text(p))
            .unwrap_or_default();
        out.push((start_ms as i64, title));
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

    fn expected() -> Chapters {
        vec![(0, "Opening".into()), (1000, "The Middle".into())]
    }

    /// Rename every occurrence of an atom so parsers no longer see it.
    fn hide_atom(bytes: &mut [u8], kind: &[u8; 4]) {
        let mut hidden = 0;
        for i in 0..bytes.len() - 4 {
            if &bytes[i..i + 4] == kind {
                bytes[i..i + 4].copy_from_slice(b"free");
                hidden += 1;
            }
        }
        assert!(
            hidden > 0,
            "fixture has no {:?} atom",
            String::from_utf8_lossy(kind)
        );
    }

    #[test]
    fn m4b_with_both_kinds() {
        assert_eq!(read(&Path::new(FIXTURES).join("book.m4b")), expected());
    }

    #[test]
    fn m4b_with_only_a_chapter_track() {
        let dir = tempfile::tempdir().unwrap();
        let mut bytes = fs::read(Path::new(FIXTURES).join("book.m4b")).unwrap();
        hide_atom(&mut bytes, b"chpl");
        let path = dir.path().join("track-only.m4b");
        fs::write(&path, bytes).unwrap();
        assert_eq!(read(&path), expected());
    }

    #[test]
    fn m4b_with_only_a_nero_list() {
        let dir = tempfile::tempdir().unwrap();
        let mut bytes = fs::read(Path::new(FIXTURES).join("book.m4b")).unwrap();
        hide_atom(&mut bytes, b"tref");
        let path = dir.path().join("nero-only.m4b");
        fs::write(&path, bytes).unwrap();
        assert_eq!(read(&path), expected());
    }

    #[test]
    fn mp3_with_id3_chapters() {
        assert_eq!(read(&Path::new(FIXTURES).join("chapters.mp3")), expected());
    }

    #[test]
    fn files_without_chapters_or_sense() {
        assert!(read(&Path::new(FIXTURES).join("track1.mp3")).is_empty());
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes) in [
            ("empty.m4b", &b""[..]),
            (
                "junk.m4b",
                &b"\x00\x00\x00\x01moov\xff\xff\xff\xff\xff\xff\xff\xff junk"[..],
            ),
            ("short.mp3", &b"ID3\x04\x00\x00\x00\x00\x7f\x7f"[..]),
            ("loop.m4b", &b"\x00\x00\x00\x00free"[..]),
        ] {
            let path = dir.path().join(name);
            fs::write(&path, bytes).unwrap();
            assert!(read(&path).is_empty(), "{name}");
        }
        assert!(read(Path::new("/no/such/file.m4b")).is_empty());
    }
}

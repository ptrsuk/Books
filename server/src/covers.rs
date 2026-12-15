//! Cover storage: every cover is normalised to a JPEG plus a small thumbnail.

use std::{
    fs,
    io::Cursor,
    path::{Path, PathBuf},
};

use anyhow::Context;
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage};

const FULL_MAX: u32 = 1600;
const THUMB_MAX: u32 = 400;

pub fn cover_path(covers_dir: &Path, edition_id: &str, thumb: bool) -> PathBuf {
    let suffix = if thumb { ".thumb.jpg" } else { ".jpg" };
    covers_dir.join(format!("{edition_id}{suffix}"))
}

fn encode_jpeg(image: &DynamicImage, max: u32, quality: u8) -> anyhow::Result<Vec<u8>> {
    let scaled = if image.width() > max || image.height() > max {
        image.resize(max, max, FilterType::Triangle)
    } else {
        image.clone()
    };
    let mut out = Cursor::new(Vec::new());
    JpegEncoder::new_with_quality(&mut out, quality).encode_image(&scaled.to_rgb8())?;
    Ok(out.into_inner())
}

/// A cover ready to be written: the full-size JPEG and its thumbnail.
pub struct Rendered {
    full: Vec<u8>,
    thumb: Vec<u8>,
}

/// Scale and encode a cover. This is the expensive part, kept apart from
/// storing so that scans can do it on several threads.
pub fn render(image: &DynamicImage) -> anyhow::Result<Rendered> {
    Ok(Rendered {
        full: encode_jpeg(image, FULL_MAX, 88)?,
        thumb: encode_jpeg(image, THUMB_MAX, 82)?,
    })
}

/// Decode cover bytes in any supported format and render them.
pub fn render_bytes(bytes: &[u8]) -> anyhow::Result<Rendered> {
    render(&image::load_from_memory(bytes).context("decoding cover image")?)
}

pub fn store(covers_dir: &Path, edition_id: &str, cover: &Rendered) -> anyhow::Result<()> {
    fs::create_dir_all(covers_dir)?;
    for (thumb, bytes) in [(false, &cover.full), (true, &cover.thumb)] {
        let path = cover_path(covers_dir, edition_id, thumb);
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, &path)?;
    }
    Ok(())
}

pub fn remove(covers_dir: &Path, edition_id: &str) {
    for thumb in [false, true] {
        let _ = fs::remove_file(cover_path(covers_dir, edition_id, thumb));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_full_and_thumbnail() {
        let dir = tempfile::tempdir().unwrap();
        let image = DynamicImage::new_rgb8(1000, 2000);
        store(dir.path(), "abc", &render(&image).unwrap()).unwrap();
        let full = image::open(cover_path(dir.path(), "abc", false)).unwrap();
        let thumb = image::open(cover_path(dir.path(), "abc", true)).unwrap();
        assert_eq!((full.width(), full.height()), (800, 1600));
        assert_eq!((thumb.width(), thumb.height()), (200, 400));
        remove(dir.path(), "abc");
        assert!(!cover_path(dir.path(), "abc", false).exists());
    }

    #[test]
    fn rejects_garbage() {
        assert!(render_bytes(b"not an image").is_err());
    }
}

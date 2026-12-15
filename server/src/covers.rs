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

pub fn store_image(
    covers_dir: &Path,
    edition_id: &str,
    image: &DynamicImage,
) -> anyhow::Result<()> {
    fs::create_dir_all(covers_dir)?;
    for (thumb, max, quality) in [(false, FULL_MAX, 88), (true, THUMB_MAX, 82)] {
        let path = cover_path(covers_dir, edition_id, thumb);
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, encode_jpeg(image, max, quality)?)?;
        fs::rename(&tmp, &path)?;
    }
    Ok(())
}

/// Decode cover bytes in any supported format and store them.
pub fn store_bytes(covers_dir: &Path, edition_id: &str, bytes: &[u8]) -> anyhow::Result<()> {
    let image = image::load_from_memory(bytes).context("decoding cover image")?;
    store_image(covers_dir, edition_id, &image)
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
        store_image(dir.path(), "abc", &image).unwrap();
        let full = image::open(cover_path(dir.path(), "abc", false)).unwrap();
        let thumb = image::open(cover_path(dir.path(), "abc", true)).unwrap();
        assert_eq!((full.width(), full.height()), (800, 1600));
        assert_eq!((thumb.width(), thumb.height()), (200, 400));
        remove(dir.path(), "abc");
        assert!(!cover_path(dir.path(), "abc", false).exists());
    }

    #[test]
    fn rejects_garbage() {
        let dir = tempfile::tempdir().unwrap();
        assert!(store_bytes(dir.path(), "abc", b"not an image").is_err());
    }
}

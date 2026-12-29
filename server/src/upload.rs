//! Adding books through the API instead of copying them onto the share.
//! On unless `UPLOADS_ENABLED=false`. It needs the library folder to be
//! writable; when the folder is mounted read-only an upload is refused with
//! a message that says so.

use std::path::{Component, Path, PathBuf};

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{
    auth::AdminUser,
    error::{ApiError, ApiResult},
    AppState,
};

/// What may be uploaded: books, audio, and the cover and metadata files the
/// scanner reads beside them.
const ALLOWED_EXTENSIONS: &[&str] = &[
    "epub", "pdf", "cbz", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "m4b", "m4a", "mp3", "flac",
    "opus", "ogg", "oga", "aac", "wav", "jpg", "jpeg", "png", "webp", "json", "opf", "txt",
];

const READ_ONLY: &str = "the server cannot write to the library folder: it is mounted \
     read-only, or its owner is not the user the server runs as";

#[derive(Deserialize)]
struct UploadQuery {
    /// Where the file goes, relative to the library folder, for example
    /// `Jane Austen/Emma/Emma.epub`.
    path: String,
    /// Replace an existing file. Default false.
    #[serde(default)]
    overwrite: bool,
}

#[derive(Serialize)]
struct UploadOut {
    path: String,
    size: u64,
}

/// Turn a client-supplied relative path into a safe one: no absolute paths,
/// no `..`, no hidden or empty components, and an allowed file type.
pub fn safe_relative_path(raw: &str) -> Result<PathBuf, &'static str> {
    let normalised = raw.replace('\\', "/");
    let path = Path::new(normalised.trim_matches('/'));
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str().ok_or("path is not valid text")?;
                let trimmed = part.trim();
                if trimmed.is_empty()
                    || trimmed != part
                    || part.starts_with(['.', '@', '#'])
                    || part.chars().any(|c| c.is_control() || c == ':')
                    || part.len() > 255
                {
                    return Err("path contains a name that is not allowed");
                }
                out.push(part);
            }
            _ => return Err("path must be relative and must not contain . or .."),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("path is empty");
    }
    if out.components().count() > 8 {
        return Err("path is too deep");
    }
    let extension = out
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or("file needs an extension")?;
    if !ALLOWED_EXTENSIONS.contains(&extension.as_str()) {
        return Err("this type of file cannot be uploaded");
    }
    Ok(out)
}

/// Removes the partial file unless the upload completed.
struct PartialFile(Option<PathBuf>);

impl Drop for PartialFile {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn too_large(limit: u64) -> ApiError {
    ApiError::TooLarge(format!(
        "the file is larger than this server accepts ({} MB, UPLOAD_MAX_MB)",
        limit / 1_048_576
    ))
}

/// Give what an upload created the permissions of the library folder it
/// went into: folders the same, files the same without the execute bits.
///
/// The server otherwise creates files for its own user only (the database
/// holds password hashes), which is wrong for a book on a shared folder:
/// the other people and programs that use the share, over the network or
/// from other containers, must be able to read and tidy what was added.
#[cfg(unix)]
fn share_like_the_library(root: &Path, folders: &[PathBuf], file: &Path) {
    use std::os::unix::fs::PermissionsExt;
    share_folders_like_the_library(root, folders);
    let Ok(meta) = std::fs::metadata(root) else {
        return;
    };
    let mode = meta.permissions().mode() & 0o666;
    if let Err(e) = std::fs::set_permissions(file, std::fs::Permissions::from_mode(mode)) {
        tracing::warn!("permissions of {}: {e}", file.display());
    }
}

/// The folder half of [`share_like_the_library`].
#[cfg(unix)]
fn share_folders_like_the_library(root: &Path, folders: &[PathBuf]) {
    use std::os::unix::fs::PermissionsExt;
    let Ok(meta) = std::fs::metadata(root) else {
        return;
    };
    // The set-group-id bit comes along, so that a share which hands its
    // group to everything inside it keeps doing so below the new folders.
    let folder_mode = meta.permissions().mode() & 0o2777;
    for folder in folders {
        if let Err(e) =
            std::fs::set_permissions(folder, std::fs::Permissions::from_mode(folder_mode))
        {
            tracing::warn!("permissions of {}: {e}", folder.display());
        }
    }
}

#[cfg(not(unix))]
fn share_like_the_library(_root: &Path, _folders: &[PathBuf], _file: &Path) {}

#[cfg(not(unix))]
fn share_folders_like_the_library(_root: &Path, _folders: &[PathBuf]) {}

/// The name an upload is written under until it is complete.
pub const PARTIAL_PREFIX: &str = ".upload-";
pub const PARTIAL_SUFFIX: &str = ".part";

/// Upload one file: the request body is the file itself.
async fn upload(
    State(state): State<AppState>,
    _admin: AdminUser,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<(StatusCode, Json<UploadOut>)> {
    if !state.config.uploads_enabled {
        return Err(ApiError::Forbidden(
            "uploads are turned off on this server (UPLOADS_ENABLED=false)".into(),
        ));
    }
    let relative = safe_relative_path(&q.path).map_err(ApiError::bad_request)?;
    let declared_length = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let root = state
        .config
        .library_dirs
        .first()
        .ok_or_else(|| ApiError::Internal(anyhow::anyhow!("no library folder configured")))?;
    let dest = root.join(&relative);
    if dest.exists() && !q.overwrite {
        return Err(ApiError::Conflict(
            "a file with that path already exists (add overwrite=true to replace it)".into(),
        ));
    }
    let dir = dest.parent().unwrap_or(root);
    if let Some(limit) = state.config.upload_max_bytes {
        if declared_length.is_some_and(|length| length > limit) {
            return Err(too_large(limit));
        }
    }
    let io = |what: &'static str| {
        move |e: std::io::Error| ApiError::Internal(anyhow::anyhow!("{what}: {e}"))
    };
    // Folders this upload has to make, outermost first, to give them the
    // library's permissions afterwards.
    let mut made: Vec<PathBuf> = dir
        .ancestors()
        .take_while(|d| d.starts_with(root) && *d != root.as_path() && !d.exists())
        .map(Path::to_path_buf)
        .collect();
    made.reverse();
    tokio::fs::create_dir_all(dir).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied
            || e.kind() == std::io::ErrorKind::ReadOnlyFilesystem
        {
            ApiError::Forbidden(READ_ONLY.into())
        } else {
            io("creating folder")(e)
        }
    })?;
    // A link inside the library must not carry the file out of it.
    let real_root = tokio::fs::canonicalize(root)
        .await
        .map_err(io("finding the library folder"))?;
    let real_dir = tokio::fs::canonicalize(dir)
        .await
        .map_err(io("finding the folder"))?;
    if !real_dir.starts_with(&real_root) {
        return Err(ApiError::bad_request(
            "that folder is a link to somewhere outside the library",
        ));
    }

    // Write under a hidden name the scanner ignores, then move into place,
    // so a half-finished upload is never indexed.
    let partial = dir.join(format!(
        "{PARTIAL_PREFIX}{}{PARTIAL_SUFFIX}",
        crate::new_id()
    ));
    let mut guard = PartialFile(Some(partial.clone()));
    let mut file = tokio::fs::File::create(&partial).await.map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied
            || e.kind() == std::io::ErrorKind::ReadOnlyFilesystem
        {
            ApiError::Forbidden(READ_ONLY.into())
        } else {
            io("creating file")(e)
        }
    })?;
    let mut size = 0u64;
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| ApiError::bad_request("the upload was interrupted"))?;
        size += chunk.len() as u64;
        if state
            .config
            .upload_max_bytes
            .is_some_and(|limit| size > limit)
        {
            return Err(too_large(state.config.upload_max_bytes.unwrap_or(0)));
        }
        file.write_all(&chunk).await.map_err(io("writing file"))?;
    }
    file.flush().await.map_err(io("writing file"))?;
    file.sync_all().await.map_err(io("writing file"))?;
    drop(file);
    if size == 0 {
        return Err(ApiError::bad_request("the upload was empty"));
    }
    tokio::fs::rename(&partial, &dest)
        .await
        .map_err(io("moving file into place"))?;
    guard.0 = None;
    share_like_the_library(root, &made, &dest);

    tracing::info!(path = %relative.display(), size, "file uploaded");
    state.scan_trigger.notify_one();
    Ok((
        StatusCode::CREATED,
        Json(UploadOut {
            path: relative.to_string_lossy().replace('\\', "/"),
            size,
        }),
    ))
}

/// Where removed books are kept, inside the library folder they came from.
/// The name is hidden, so scans pass it by.
pub const REMOVED_DIR: &str = ".removed";

#[derive(Serialize)]
pub(crate) struct RemovedOut {
    /// Where the files are now, relative to the library folder.
    moved_to: String,
    files: usize,
}

/// Take a book out of the library (administrators). Nothing is deleted: its
/// file moves to `.removed/<date and time>/` in the same library folder,
/// under the same path, where scans no longer see it. Reading positions and
/// notes are kept, and come back with the book if the file is put back.
pub(crate) async fn remove_edition(
    State(state): State<AppState>,
    _admin: AdminUser,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> ApiResult<Json<RemovedOut>> {
    let (path,): (String,) = sqlx::query_as("SELECT path FROM edition WHERE id = ?")
        .bind(&id)
        .fetch_optional(&state.db)
        .await?
        .ok_or(ApiError::NotFound)?;
    if !state.config.uploads_enabled {
        return Err(ApiError::Forbidden(
            "changing the library is turned off on this server (UPLOADS_ENABLED=false)".into(),
        ));
    }
    let path = PathBuf::from(path);
    let root = state
        .config
        .library_dirs
        .iter()
        .find(|root| path.starts_with(root) && path != **root)
        .ok_or_else(|| {
            ApiError::Conflict("this book's file is not inside a library folder".into())
        })?
        .clone();
    // A book in several files is those files, not everything in its folder:
    // an ebook or another book's files may share it.
    let tracks: Vec<(String,)> =
        sqlx::query_as("SELECT path FROM audio_track WHERE edition_id = ? ORDER BY idx")
            .bind(&id)
            .fetch_all(&state.db)
            .await?;
    let files: Vec<PathBuf> = if path.is_dir() {
        tracks
            .into_iter()
            .map(|(track,)| PathBuf::from(track))
            .filter(|track| track.starts_with(&path))
            .collect()
    } else {
        vec![path.clone()]
    };
    let now = crate::now_ms();
    let kept = PathBuf::from(REMOVED_DIR).join(crate::stamp(now, true));
    let moved_root = root.clone();
    let moved_kept = kept.clone();
    let moved = tokio::task::spawn_blocking(move || move_aside(&moved_root, &moved_kept, &files))
        .await
        .map_err(|e| ApiError::Internal(e.into()))??;

    sqlx::query("UPDATE edition SET missing_since = ?, updated_at = ? WHERE id = ?")
        .bind(now)
        .bind(now)
        .bind(&id)
        .execute(&state.db)
        .await?;
    crate::scanner::tidy(&state).await?;
    let version = crate::db::bump_library_version(&state.db).await?;
    let _ = state.events.send(crate::Event::Library { version });
    tracing::info!(
        "removed from the library: {} ({moved} files, kept in {})",
        path.display(),
        root.join(&kept).display()
    );
    Ok(Json(RemovedOut {
        moved_to: kept.to_string_lossy().replace('\\', "/"),
        files: moved,
    }))
}

/// Move `files` from under `root` to the same places under `root/kept`.
/// Files that are already gone are passed over.
fn move_aside(root: &Path, kept: &Path, files: &[PathBuf]) -> ApiResult<usize> {
    let refused = |e: std::io::Error, what: &str| {
        if e.kind() == std::io::ErrorKind::PermissionDenied
            || e.kind() == std::io::ErrorKind::ReadOnlyFilesystem
        {
            ApiError::Forbidden(READ_ONLY.into())
        } else {
            ApiError::Internal(anyhow::anyhow!("{what}: {e}"))
        }
    };
    let mut moved = 0;
    for file in files {
        let Ok(relative) = file.strip_prefix(root) else {
            continue;
        };
        if !file.exists() {
            continue;
        }
        let dest = root.join(kept).join(relative);
        let dir = dest.parent().unwrap_or(root);
        let mut made: Vec<PathBuf> = dir
            .ancestors()
            .take_while(|d| d.starts_with(root) && *d != root && !d.exists())
            .map(Path::to_path_buf)
            .collect();
        made.reverse();
        std::fs::create_dir_all(dir)
            .map_err(|e| refused(e, "creating the folder for removed books"))?;
        share_folders_like_the_library(root, &made);
        std::fs::rename(file, &dest).map_err(|e| refused(e, "moving the file"))?;
        moved += 1;
    }
    Ok(moved)
}

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/library/upload",
        // Audiobooks run to gigabytes, so the limit is UPLOAD_MAX_MB, checked
        // while the file streams to disk, not axum's small default.
        post(upload).layer(DefaultBodyLimit::disable()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_rules() {
        let ok = |p: &str| {
            safe_relative_path(p)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/")
        };
        assert_eq!(ok("book.epub"), "book.epub");
        assert_eq!(
            ok("/Jane Austen/Emma/Emma.EPUB"),
            "Jane Austen/Emma/Emma.EPUB"
        );
        assert_eq!(ok("A\\B\\cover.jpg"), "A/B/cover.jpg");
        for bad in [
            "",
            "/",
            "../escape.epub",
            "a/../../b.epub",
            ".hidden/b.epub",
            "a/.b.epub",
            "@eaDir/b.epub",
            "a/ b.epub",
            "a/b.exe",
            "a/b",
            "C:/Windows/b.epub",
            "a\0b.epub",
            "1/2/3/4/5/6/7/8/9.epub",
        ] {
            assert!(safe_relative_path(bad).is_err(), "{bad:?}");
        }
        // Harmless oddities are normalised rather than refused.
        assert_eq!(ok("a/./b.epub"), "a/b.epub");
        assert_eq!(ok("a/b.epub/"), "a/b.epub");
    }
}

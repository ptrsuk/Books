//! Nightly SQLite snapshots in `<config>/backups`, so progress and
//! annotations survive a corrupted database even without other backups.

use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

use anyhow::{bail, Context};
use axum::{
    body::Body,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection, SqlitePool};
use tokio::io::AsyncReadExt;

use crate::{auth::AdminUser, config::Config, error::ApiResult, now_ms, AppState};

/// Write a consistent copy of the live database to `dest`.
pub async fn snapshot(pool: &SqlitePool, dest: &Path) -> anyhow::Result<()> {
    if let Some(dir) = dest.parent() {
        fs::create_dir_all(dir)?;
    }
    let _ = fs::remove_file(dest);
    sqlx::query("VACUUM INTO ?")
        .bind(dest.to_string_lossy().as_ref())
        .execute(pool)
        .await?;
    keep_private(dest);
    Ok(())
}

/// A backup holds every password hash: only its owner may read it. Written
/// by `docker exec` it would belong to root, so it is handed to whoever
/// owns the folder, which is the user the server runs as.
fn keep_private(file: &Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{chown, MetadataExt, PermissionsExt};
        let _ = fs::set_permissions(file, fs::Permissions::from_mode(0o600));
        if let Some(owner) = file.parent().and_then(|dir| fs::metadata(dir).ok()) {
            // Fails harmlessly unless we are root.
            let _ = chown(file, Some(owner.uid()), Some(owner.gid()));
        }
    }
    #[cfg(not(unix))]
    let _ = file;
}

/// How far change numbers skip ahead after a restore. The database being
/// replaced may be unreadable or absent (a move to a new machine), so this
/// must cover changes made since the backup that it cannot count.
const SEQ_JUMP_AFTER_RESTORE: i64 = 1_000_000;

async fn last_change_seq(pool: &SqlitePool) -> sqlx::Result<i64> {
    let row: Option<(i64,)> =
        sqlx::query_as("SELECT seq FROM sqlite_sequence WHERE name = 'change_log'")
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(seq,)| seq).unwrap_or(0))
}

/// What a restore put back, for the person running it.
#[derive(Debug)]
pub struct Restored {
    pub users: i64,
    pub works: i64,
    pub progress: i64,
    pub annotations: i64,
    /// Where the database that was replaced has been kept, if there was one.
    pub previous: Option<PathBuf>,
}

/// Check that `source` is a healthy Earmark database this build can run.
async fn check_backup(source: &Path) -> anyhow::Result<()> {
    if !source.is_file() {
        bail!("{} is not a file", source.display());
    }
    let options = SqliteConnectOptions::new()
        .filename(source)
        .read_only(true)
        .immutable(true);
    let mut conn = options
        .connect()
        .await
        .with_context(|| format!("{} is not a database", source.display()))?;
    let (health,): (String,) = sqlx::query_as("PRAGMA integrity_check")
        .fetch_one(&mut conn)
        .await
        .with_context(|| format!("{} is not a database", source.display()))?;
    if health != "ok" {
        bail!("{} is damaged: {health}", source.display());
    }
    let version: Option<(i64,)> =
        sqlx::query_as("SELECT MAX(version) FROM _sqlx_migrations WHERE success = 1")
            .fetch_optional(&mut conn)
            .await
            .ok()
            .flatten();
    let tables: (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('user', 'work', 'edition')",
    )
    .fetch_one(&mut conn)
    .await?;
    let Some((version,)) = version.filter(|_| tables.0 == 3) else {
        bail!("{} is not an Earmark database", source.display());
    };
    if version > crate::db::latest_migration() {
        bail!(
            "{} was made by a newer version of the server; upgrade the server first",
            source.display()
        );
    }
    conn.close().await?;
    Ok(())
}

/// Replace the database with a backup. The server must not be running.
///
/// The database being replaced is kept in the backups folder, so a restore
/// of the wrong file can itself be undone.
pub async fn restore(config: &Config, source: &Path) -> anyhow::Result<Restored> {
    check_backup(source).await?;
    let live = config.db_path();
    let backups = config.backups_dir();
    fs::create_dir_all(&backups)?;
    // Work on a private copy, so a source inside the backups folder is
    // never moved or changed.
    let staged = live.with_extension("db.restoring");
    fs::copy(source, &staged)
        .with_context(|| format!("copying {} into place", source.display()))?;

    let mut previous = None;
    let mut previous_seq = 0;
    if live.exists() {
        let kept = backups.join(format!(
            "before-restore-{}.db",
            crate::stamp(now_ms(), true)
        ));
        // A snapshot folds in changes still waiting in the write-ahead log;
        // if the database is too damaged for that, keep the file as it is.
        let snapshot_ok = match crate::db::open_existing(&live).await {
            Ok(pool) => {
                previous_seq = last_change_seq(&pool).await.unwrap_or(0);
                let result = snapshot(&pool, &kept).await;
                pool.close().await;
                result.is_ok()
            }
            Err(_) => false,
        };
        if snapshot_ok {
            fs::remove_file(&live)?;
        } else {
            let _ = fs::remove_file(&kept);
            fs::rename(&live, &kept)?;
        }
        previous = Some(kept);
    }
    for suffix in ["db-wal", "db-shm"] {
        let _ = fs::remove_file(live.with_extension(suffix));
    }
    fs::rename(&staged, &live)?;

    // Opening it brings an older backup up to this version's schema.
    let pool = crate::db::open(&live).await?;
    // Apps remember how far they have synced by change number. Numbering
    // must carry on well past anything they saw before the restore, or they
    // would skip the changes made after it.
    let next = last_change_seq(&pool).await?.max(previous_seq) + SEQ_JUMP_AFTER_RESTORE;
    sqlx::query("DELETE FROM sqlite_sequence WHERE name = 'change_log'")
        .execute(&pool)
        .await?;
    sqlx::query("INSERT INTO sqlite_sequence (name, seq) VALUES ('change_log', ?)")
        .bind(next)
        .execute(&pool)
        .await?;
    // And they are told outright that this is not the history they knew.
    crate::db::new_history(&pool).await?;
    let count = |table: &'static str| {
        let pool = pool.clone();
        async move {
            let (n,): (i64,) =
                sqlx::query_as(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}")))
                    .fetch_one(&pool)
                    .await?;
            anyhow::Ok(n)
        }
    };
    let restored = Restored {
        users: count("user").await?,
        works: count("work").await?,
        progress: count("progress").await?,
        annotations: count("annotation").await?,
        previous,
    };
    pool.close().await;
    Ok(restored)
}

/// A fresh snapshot for download, as a file that deletes itself.
pub async fn snapshot_for_download(state: &AppState) -> anyhow::Result<PathBuf> {
    let dir = state.config.backups_dir();
    fs::create_dir_all(&dir)?;
    // Clear out downloads that were cut short.
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(3600));
            if name.starts_with(".download-") && old {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    let dest = dir.join(format!(".download-{}.db", crate::new_id()));
    snapshot(&state.db, &dest).await?;
    Ok(dest)
}

/// Administrators: download a copy of the database as it is right now.
///
/// It holds every user's password hash and reading history, so treat the
/// file like the server itself.
async fn download(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Response> {
    let path = snapshot_for_download(&state).await?;
    let file = tokio::fs::File::open(&path)
        .await
        .map_err(anyhow::Error::from);
    // On Unix the open file outlives its name, so nothing is left behind
    // even if the download is abandoned half way.
    let removed = fs::remove_file(&path).is_ok();
    let file = file?;
    let size = file.metadata().await.map_err(anyhow::Error::from)?.len();
    let leftover = (!removed).then_some(path);
    let stream =
        futures_util::stream::unfold((file, leftover), |(mut file, leftover)| async move {
            let mut chunk = vec![0u8; 64 * 1024];
            match file.read(&mut chunk).await {
                Ok(0) => {
                    if let Some(path) = leftover {
                        let _ = fs::remove_file(path);
                    }
                    None
                }
                Ok(n) => {
                    chunk.truncate(n);
                    Some((Ok(chunk), (file, leftover)))
                }
                Err(e) => Some((Err(e), (file, leftover))),
            }
        });
    let name = format!("books-backup-{}.db", now_ms() / 1000);
    Ok((
        [
            (header::CONTENT_TYPE, "application/vnd.sqlite3".to_string()),
            (header::CONTENT_LENGTH, size.to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{name}\""),
            ),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/backup", get(download))
}

/// Snapshot file names sort by day, so the oldest are first.
fn prune(dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut snapshots: Vec<_> = entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .map(|n| n.to_string_lossy())
                .is_some_and(|n| n.starts_with("books-") && n.ends_with(".db"))
        })
        .collect();
    snapshots.sort();
    let excess = snapshots.len().saturating_sub(keep);
    for old in snapshots.into_iter().take(excess) {
        let _ = fs::remove_file(old);
    }
}

pub async fn snapshot_today(state: &AppState) -> anyhow::Result<bool> {
    let dir = state.config.backups_dir();
    // Named by the day (UTC), so the files sort by age.
    let dest = dir.join(format!("books-{}.db", crate::stamp(now_ms(), false)));
    if dest.exists() {
        return Ok(false);
    }
    snapshot(&state.db, &dest).await?;
    prune(&dir, state.config.backup_keep);
    Ok(true)
}

/// Background task: one snapshot per day, keeping the newest `BACKUP_KEEP`.
pub async fn background_loop(state: AppState) {
    if state.config.backup_keep == 0 {
        return;
    }
    loop {
        match snapshot_today(&state).await {
            Ok(true) => tracing::info!("database snapshot written"),
            Ok(false) => {}
            Err(e) => tracing::error!("database snapshot failed: {e:#}"),
        }
        tokio::time::sleep(Duration::from_secs(3600)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn snapshot_is_a_usable_database() {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::db::open(&dir.path().join("live.db")).await.unwrap();
        let dest = dir.path().join("backups/books-000001.db");
        snapshot(&pool, &dest).await.unwrap();
        let copy = crate::db::open(&dest).await.unwrap();
        assert_eq!(
            crate::db::meta_get_i64(&copy, "library_version")
                .await
                .unwrap(),
            0
        );
    }

    #[test]
    fn prune_keeps_newest() {
        let dir = tempfile::tempdir().unwrap();
        for day in 1..=5 {
            fs::write(dir.path().join(format!("books-{day:06}.db")), b"").unwrap();
        }
        fs::write(dir.path().join("other.txt"), b"").unwrap();
        prune(dir.path(), 2);
        let mut left: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(left, ["books-000004.db", "books-000005.db", "other.txt"]);
    }
}

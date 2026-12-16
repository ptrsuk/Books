//! SQLite pool and migrations.

use std::{
    path::{Path, PathBuf},
    str::FromStr,
    time::Duration,
};

use anyhow::Context;
use sqlx::{
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous},
    SqlitePool,
};

static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Open a database that must already exist, without changing its schema.
pub async fn open_existing(path: &Path) -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::new()
        .filename(path)
        .busy_timeout(Duration::from_secs(10));
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(options)
        .await
        .with_context(|| format!("opening database {}", path.display()))?;
    sqlx::query("SELECT COUNT(*) FROM sqlite_master")
        .fetch_one(&pool)
        .await
        .with_context(|| format!("reading database {}", path.display()))?;
    Ok(pool)
}

pub async fn open(path: &Path) -> anyhow::Result<SqlitePool> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    }
    let options = SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .journal_mode(SqliteJournalMode::Wal)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(Duration::from_secs(10));
    let pool = SqlitePoolOptions::new()
        .max_connections(8)
        .connect_with(options)
        .await
        .with_context(|| format!("opening database {}{}", path.display(), way_back(path)))?;
    before_update(&pool, path).await?;
    MIGRATOR.run(&pool).await.context("running migrations")?;
    begin_history(&pool).await?;
    Ok(pool)
}

/// The newest change this database has had applied, if it has any.
async fn applied_migration(pool: &SqlitePool) -> Option<i64> {
    sqlx::query_scalar::<_, Option<i64>>("SELECT MAX(version) FROM _sqlx_migrations WHERE success")
        .fetch_one(pool)
        .await
        .ok()
        .flatten()
}

fn backups_beside(path: &Path) -> PathBuf {
    path.parent().unwrap_or(Path::new(".")).join("backups")
}

/// How many copies made before an update are kept.
const KEEP_BEFORE_UPDATE: usize = 3;
const BEFORE_UPDATE: &str = "before-update-";

/// An update changes the database for good, and an older server cannot use
/// the result. So before this version changes anything, refuse a database a
/// newer version has used, and keep a copy of one an older version made:
/// going back is then a matter of restoring that copy.
async fn before_update(pool: &SqlitePool, path: &Path) -> anyhow::Result<()> {
    let Some(has) = applied_migration(pool).await else {
        return Ok(());
    };
    let knows = latest_migration();
    if has > knows {
        anyhow::bail!(
            "the database {} was last used by a newer version of the server than this one \
             (it is at change {has}, this version knows up to {knows}). Nothing was touched. \
             Run the newer version again, or restore a copy made before the update \
             (books-server restore FILE){}",
            path.display(),
            match copy_from_before(path, knows) {
                Some(copy) => format!(": this version can use {}", copy.display()),
                None => String::new(),
            },
        );
    }
    if has == knows {
        return Ok(());
    }
    let dir = backups_beside(path);
    let copy = dir.join(format!("{BEFORE_UPDATE}{has:04}.db"));
    match crate::backup::snapshot(pool, &copy).await {
        Ok(()) => tracing::info!(
            "updating the database from change {has} to {knows}; a copy from before is at {}",
            copy.display()
        ),
        // No room for a copy is no reason not to start.
        Err(e) => tracing::warn!(
            "could not keep a copy of the database before updating it ({}): {e:#}",
            copy.display()
        ),
    }
    let mut copies = named(&dir, BEFORE_UPDATE);
    copies.sort();
    let excess = copies.len().saturating_sub(KEEP_BEFORE_UPDATE);
    for old in copies.into_iter().take(excess) {
        let _ = std::fs::remove_file(old);
    }
    Ok(())
}

/// The newest copy made before an update that this version can still use.
fn copy_from_before(path: &Path, knows: i64) -> Option<PathBuf> {
    named(&backups_beside(path), BEFORE_UPDATE)
        .into_iter()
        .filter_map(|p| {
            let change: i64 = p
                .file_stem()?
                .to_str()?
                .strip_prefix(BEFORE_UPDATE)?
                .parse()
                .ok()?;
            (change <= knows).then_some((change, p))
        })
        .max()
        .map(|(_, p)| p)
}

fn named(dir: &Path, prefix: &str) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .map(|n| n.to_string_lossy())
                .is_some_and(|n| n.starts_with(prefix) && n.ends_with(".db"))
        })
        .collect()
}

/// For an error about a database that cannot be used: where the newest
/// backup is, if there is one.
fn way_back(path: &Path) -> String {
    let newest = named(&backups_beside(path), "")
        .into_iter()
        .filter_map(|p| Some((std::fs::metadata(&p).ok()?.modified().ok()?, p)))
        .max();
    match newest {
        Some((_, backup)) if path.exists() => format!(
            " (the newest backup is {}; see \"Restoring\" in docs/deployment.md)",
            backup.display()
        ),
        _ => String::new(),
    }
}

/// The newest schema version this build knows.
pub fn latest_migration() -> i64 {
    MIGRATOR.iter().map(|m| m.version).max().unwrap_or(0)
}

/// An in-memory database for unit tests.
pub async fn open_memory() -> anyhow::Result<SqlitePool> {
    let options = SqliteConnectOptions::from_str("sqlite::memory:")?.foreign_keys(true);
    let pool = SqlitePoolOptions::new()
        .max_connections(1)
        .idle_timeout(None)
        .max_lifetime(None)
        .connect_with(options)
        .await?;
    MIGRATOR.run(&pool).await?;
    begin_history(&pool).await?;
    Ok(pool)
}

pub async fn meta_get_i64(pool: &SqlitePool, key: &str) -> sqlx::Result<i64> {
    let v: Option<(String,)> = sqlx::query_as("SELECT value FROM meta WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await?;
    Ok(v.and_then(|(s,)| s.parse().ok()).unwrap_or(0))
}

/// Names this database's line of history. Change numbers only mean
/// something within one line: a restore starts a new one, and so does a
/// server set up afresh, which is how apps know to start reading again.
pub async fn history(pool: &SqlitePool) -> sqlx::Result<String> {
    let id: Option<(String,)> = sqlx::query_as("SELECT value FROM meta WHERE key = 'history'")
        .fetch_optional(pool)
        .await?;
    Ok(id.map(|(id,)| id).unwrap_or_default())
}

/// Give a database that has none its line of history.
async fn begin_history(pool: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("INSERT OR IGNORE INTO meta (key, value) VALUES ('history', ?)")
        .bind(uuid::Uuid::new_v4().to_string())
        .execute(pool)
        .await?;
    Ok(())
}

/// Begin a new line of history (after a restore).
pub async fn new_history(pool: &SqlitePool) -> sqlx::Result<()> {
    sqlx::query("INSERT OR REPLACE INTO meta (key, value) VALUES ('history', ?)")
        .bind(uuid::Uuid::new_v4().to_string())
        .execute(pool)
        .await?;
    Ok(())
}

pub async fn bump_library_version(pool: &SqlitePool) -> sqlx::Result<i64> {
    sqlx::query(
        "UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'library_version'",
    )
    .execute(pool)
    .await?;
    meta_get_i64(pool, "library_version").await
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database as the previous version of the server left it.
    async fn made_by_the_previous_version(path: &Path) {
        let latest = latest_migration();
        let previous = sqlx::migrate::Migrator {
            migrations: MIGRATOR
                .iter()
                .filter(|m| m.version < latest)
                .cloned()
                .collect::<Vec<_>>()
                .into(),
            ..sqlx::migrate::Migrator::DEFAULT
        };
        let options = SqliteConnectOptions::new()
            .filename(path)
            .create_if_missing(true);
        let pool = SqlitePool::connect_with(options).await.unwrap();
        previous.run(&pool).await.unwrap();
        sqlx::query("INSERT INTO meta (key, value) VALUES ('kept', 'yes')")
            .execute(&pool)
            .await
            .unwrap();
        pool.close().await;
    }

    #[tokio::test]
    async fn an_update_keeps_a_copy_of_the_database_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("books.db");
        made_by_the_previous_version(&path).await;

        let pool = open(&path).await.unwrap();
        assert_eq!(applied_migration(&pool).await, Some(latest_migration()));
        pool.close().await;

        let copies = named(&dir.path().join("backups"), BEFORE_UPDATE);
        assert_eq!(copies.len(), 1, "{copies:?}");
        let copy = open_existing(&copies[0]).await.unwrap();
        let at = applied_migration(&copy).await.unwrap();
        assert!(
            at < latest_migration(),
            "the copy is from before the update"
        );
        let kept: (String,) = sqlx::query_as("SELECT value FROM meta WHERE key = 'kept'")
            .fetch_one(&copy)
            .await
            .unwrap();
        assert_eq!(kept.0, "yes");
        copy.close().await;

        // Starting again changes nothing, so no further copy is made.
        open(&path).await.unwrap().close().await;
        assert_eq!(named(&dir.path().join("backups"), BEFORE_UPDATE).len(), 1);
    }

    #[tokio::test]
    async fn a_database_from_a_newer_version_is_refused_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("books.db");
        made_by_the_previous_version(&path).await;
        open(&path).await.unwrap().close().await;
        let pool = open_existing(&path).await.unwrap();
        sqlx::query(
            "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
             VALUES (9999, 'from a later version', 1, x'00', 0)",
        )
        .execute(&pool)
        .await
        .unwrap();
        pool.close().await;

        let error = format!("{:#}", open(&path).await.unwrap_err());
        assert!(error.contains("newer version of the server"), "{error}");
        assert!(error.contains("Nothing was touched"), "{error}");
        // It names the copy made before the last update as the way back.
        assert!(error.contains(BEFORE_UPDATE), "{error}");
    }

    #[tokio::test]
    async fn a_damaged_database_points_at_the_newest_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("books.db");
        std::fs::write(&path, vec![7u8; 20_000]).unwrap();
        std::fs::create_dir_all(dir.path().join("backups")).unwrap();
        std::fs::write(dir.path().join("backups/books-2026-12-15.db"), b"x").unwrap();

        let error = format!("{:#}", open(&path).await.unwrap_err());
        assert!(error.contains("books-2026-12-15.db"), "{error}");
        assert_eq!(std::fs::read(&path).unwrap(), vec![7u8; 20_000]);
    }
}

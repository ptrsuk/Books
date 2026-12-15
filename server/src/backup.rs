//! Nightly SQLite snapshots in `<config>/backups`, so progress and
//! annotations survive a corrupted database even without other backups.

use std::{fs, path::Path, time::Duration};

use sqlx::SqlitePool;

use crate::{now_ms, AppState};

const DAY_MS: i64 = 86_400_000;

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
    Ok(())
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
    // Day number since the epoch keeps names sortable without a date library.
    let dest = dir.join(format!("books-{:06}.db", now_ms() / DAY_MS));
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

mod common;

use std::fs;

use axum::http::{header, Method, StatusCode};
use books_server::{backup, db};
use common::TestServer;
use serde_json::json;

#[tokio::test]
async fn a_backup_can_be_downloaded_by_administrators_only() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let made = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "reader", "password": "long enough" }),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    let reader = server.login("reader", "long enough", "Phone").await;

    let anonymous = server.call(Method::GET, "/api/backup", None, None).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let refused = server.get("/api/backup", &reader).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);

    let reply = server.get("/api/backup", &admin).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert!(reply.bytes.starts_with(b"SQLite format 3\0"));
    assert_eq!(
        reply.headers[header::CONTENT_LENGTH],
        reply.bytes.len().to_string()
    );
    assert!(reply.headers[header::CONTENT_DISPOSITION]
        .to_str()
        .unwrap()
        .starts_with("attachment; filename=\"books-backup-"));

    // The download is a whole database, and nothing is left on disk.
    let copy = server.dir.path().join("downloaded.db");
    fs::write(&copy, &reply.bytes).unwrap();
    let pool = db::open_existing(&copy).await.unwrap();
    let (users,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM user")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(users, 2);
    let left: Vec<_> = fs::read_dir(server.state.config.backups_dir())
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert!(left.is_empty(), "{left:?}");
}

#[tokio::test]
async fn restore_puts_a_backup_back_and_keeps_what_it_replaced() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let config = server.state.config.clone();
    let saved = server.dir.path().join("saved.db");
    backup::snapshot(&server.state.db, &saved).await.unwrap();

    // Something happens after the backup, then the server stops.
    let made = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "later", "password": "long enough" }),
        )
        .await;
    assert_eq!(made.status, StatusCode::CREATED);
    server.state.db.close().await;

    let done = backup::restore(&config, &saved).await.unwrap();
    assert_eq!(done.users, 1);
    assert!(saved.exists(), "the backup itself is left alone");

    // What was replaced is kept, with the later change in it.
    let previous = done.previous.expect("the old database is kept");
    let old = db::open_existing(&previous).await.unwrap();
    let (users,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM user")
        .fetch_one(&old)
        .await
        .unwrap();
    assert_eq!(users, 2);

    // A server started on the restored database knows the old sign-in.
    let pool = db::open(&config.db_path()).await.unwrap();
    let names: Vec<(String,)> = sqlx::query_as("SELECT username FROM user")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(names, [("admin".to_string(),)]);
    // Change numbers carry on far beyond what any app saw before.
    let (seq,): (i64,) =
        sqlx::query_as("SELECT seq FROM sqlite_sequence WHERE name = 'change_log'")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(seq >= 1_000_000, "{seq}");
    let (devices,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM device")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(devices, 1);
}

#[tokio::test]
async fn restore_refuses_files_it_cannot_trust() {
    let server = TestServer::new().await;
    server.setup_admin().await;
    let config = server.state.config.clone();
    let dir = server.dir.path();

    let missing = backup::restore(&config, &dir.join("nothing.db")).await;
    assert!(missing.unwrap_err().to_string().contains("not a file"));

    let text = dir.join("notes.db");
    fs::write(&text, "this is not a database at all, just some text").unwrap();
    assert!(backup::restore(&config, &text).await.is_err());

    // Some other program's database.
    let other = dir.join("other.db");
    let pool = sqlx::sqlite::SqlitePoolOptions::new()
        .connect_with(
            sqlx::sqlite::SqliteConnectOptions::new()
                .filename(&other)
                .create_if_missing(true),
        )
        .await
        .unwrap();
    sqlx::query("CREATE TABLE user (id TEXT)")
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    let wrong = backup::restore(&config, &other).await;
    assert!(wrong
        .unwrap_err()
        .to_string()
        .contains("not an Earmark database"));

    // A backup from a newer server.
    let newer = dir.join("newer.db");
    backup::snapshot(&server.state.db, &newer).await.unwrap();
    let pool = db::open_existing(&newer).await.unwrap();
    sqlx::query(
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time)
         VALUES (9999, 'from the future', 1, x'00', 0)",
    )
    .execute(&pool)
    .await
    .unwrap();
    pool.close().await;
    let future = backup::restore(&config, &newer).await;
    assert!(future.unwrap_err().to_string().contains("newer version"));

    // None of that touched the live database.
    let (users,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM user")
        .fetch_one(&server.state.db)
        .await
        .unwrap();
    assert_eq!(users, 1);
    assert!(!config.db_path().with_extension("db.restoring").exists());
}

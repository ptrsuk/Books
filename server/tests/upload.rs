mod common;

use std::fs;

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use common::{TestServer, FIXTURES};

fn upload(token: &str, path: &str, bytes: Vec<u8>) -> Request<Body> {
    Request::builder()
        .method(Method::POST)
        .uri(format!("/api/library/upload?path={path}"))
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::from(bytes))
        .unwrap()
}

#[tokio::test]
async fn uploads_can_be_turned_off() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let info = server
        .call(Method::GET, "/api/info", None, None)
        .await
        .json();
    assert_eq!(info["uploads"], false);
    let reply = server
        .send(upload(&admin, "book.epub", b"x".to_vec()))
        .await;
    assert_eq!(reply.status, StatusCode::FORBIDDEN);
    assert!(!server.library().join("book.epub").exists());
}

#[tokio::test]
async fn uploaded_books_land_in_the_library_and_are_scanned() {
    let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
    let admin = server.setup_admin().await;
    assert_eq!(
        server
            .call(Method::GET, "/api/info", None, None)
            .await
            .json()["uploads"],
        true
    );
    let audio = fs::read(format!("{FIXTURES}/book.m4b")).unwrap();

    let reply = server
        .send(upload(
            &admin,
            "Ann%20Author/The%20Test%20Audiobook/book.m4b",
            audio.clone(),
        ))
        .await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
    assert_eq!(
        reply.json()["path"],
        "Ann Author/The Test Audiobook/book.m4b"
    );
    assert_eq!(reply.json()["size"], audio.len());
    let on_disk = server
        .library()
        .join("Ann Author/The Test Audiobook/book.m4b");
    assert_eq!(fs::read(&on_disk).unwrap(), audio);
    // No partial files are left behind.
    let names: Vec<_> = fs::read_dir(on_disk.parent().unwrap())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, ["book.m4b"]);

    server.scan().await;
    let list = server.get("/api/works", &admin).await.json();
    assert_eq!(list["works"][0]["title"], "The Test Audiobook");

    // Existing files are only replaced on request.
    let again = server
        .send(upload(
            &admin,
            "Ann%20Author/The%20Test%20Audiobook/book.m4b",
            b"new".to_vec(),
        ))
        .await;
    assert_eq!(again.status, StatusCode::CONFLICT);
    assert_eq!(fs::read(&on_disk).unwrap(), audio);
    let replaced = server
        .send(upload(
            &admin,
            "Ann%20Author/The%20Test%20Audiobook/book.m4b&overwrite=true",
            b"new".to_vec(),
        ))
        .await;
    assert_eq!(replaced.status, StatusCode::CREATED);
    assert_eq!(fs::read(&on_disk).unwrap(), b"new");
}

#[tokio::test]
async fn uploads_cannot_escape_the_library_or_bring_odd_files() {
    let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
    let admin = server.setup_admin().await;
    for path in [
        "..%2Fescape.epub",
        "a%2F..%2F..%2Fescape.epub",
        "%2Fetc%2Fpasswd.txt%2F..%2F..%2Fx.epub",
        ".hidden.epub",
        "script.sh",
        "noextension",
        "",
    ] {
        let reply = server.send(upload(&admin, path, b"data".to_vec())).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{path}");
    }
    let empty = server.send(upload(&admin, "empty.epub", Vec::new())).await;
    assert_eq!(empty.status, StatusCode::BAD_REQUEST);
    // Nothing was written anywhere, inside or outside the library.
    assert_eq!(fs::read_dir(server.library()).unwrap().count(), 0);
    assert!(!server.dir.path().join("escape.epub").exists());

    // Only administrators upload.
    server
        .post(
            "/api/users",
            Some(&admin),
            serde_json::json!({ "username": "r", "password": "reader password" }),
        )
        .await;
    let reader = server.login("r", "reader password", "x").await;
    let denied = server
        .send(upload(&reader, "book.epub", b"data".to_vec()))
        .await;
    assert_eq!(denied.status, StatusCode::FORBIDDEN);
    let anonymous = server
        .send(
            Request::builder()
                .method(Method::POST)
                .uri("/api/library/upload?path=book.epub")
                .body(Body::from("data"))
                .unwrap(),
        )
        .await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn uploads_over_the_limit_are_refused_and_leave_nothing_behind() {
    let server = TestServer::with_config(|c| {
        c.uploads_enabled = true;
        c.upload_max_bytes = Some(1000);
    })
    .await;
    let admin = server.setup_admin().await;
    let reply = server
        .send(upload(&admin, "Big/big.epub", vec![0u8; 5000]))
        .await;
    assert_eq!(reply.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(reply.json()["error"]["code"], "too_large");
    let left: Vec<_> = fs::read_dir(server.library().join("Big"))
        .map(|entries| entries.flatten().collect())
        .unwrap_or_default();
    assert!(left.is_empty(), "{left:?}");

    let small = server
        .send(upload(&admin, "Big/small.epub", vec![1u8; 900]))
        .await;
    assert_eq!(small.status, StatusCode::CREATED);
}

#[cfg(unix)]
#[tokio::test]
async fn a_link_in_the_library_cannot_lead_an_upload_outside() {
    let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
    let admin = server.setup_admin().await;
    let outside = server.dir.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, server.library().join("Shortcut")).unwrap();
    let reply = server
        .send(upload(&admin, "Shortcut/book.epub", b"data".to_vec()))
        .await;
    assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{:?}", reply.json());
    assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn uploads_take_the_permissions_of_the_library_folder() {
    use std::os::unix::fs::PermissionsExt;
    let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
    let admin = server.setup_admin().await;
    // A share that its group may write to and that hands its group on,
    // which is neither what this process nor the container's own files get.
    fs::set_permissions(server.library(), fs::Permissions::from_mode(0o2775)).unwrap();

    let reply = server
        .send(upload(
            &admin,
            "New%20Author/New%20Book/book.epub",
            b"book".to_vec(),
        ))
        .await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());

    let mode = |path: &str| {
        fs::metadata(server.library().join(path))
            .unwrap()
            .permissions()
            .mode()
            & 0o7777
    };
    assert_eq!(mode("New Author"), 0o2775);
    assert_eq!(mode("New Author/New Book"), 0o2775);
    assert_eq!(mode("New Author/New Book/book.epub"), 0o664);
}

#[tokio::test]
async fn an_upload_that_was_cut_off_is_cleared_away_a_day_later() {
    let server = TestServer::with_config(|c| c.uploads_enabled = true).await;
    let folder = server.library().join("Ann Author");
    fs::create_dir_all(&folder).unwrap();
    let fresh = folder.join(".upload-1.part");
    let stale = folder.join(".upload-2.part");
    let other = folder.join(".something-else");
    for path in [&fresh, &stale, &other] {
        fs::write(path, b"half a book").unwrap();
    }
    let two_days_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(48 * 3600);
    for path in [&stale, &other] {
        fs::File::options()
            .write(true)
            .open(path)
            .unwrap()
            .set_modified(two_days_ago)
            .unwrap();
    }

    server.scan().await;

    assert!(fresh.exists(), "an upload under way must be left alone");
    assert!(!stale.exists(), "the abandoned one should be gone");
    assert!(other.exists(), "other hidden files are not the server's");
}

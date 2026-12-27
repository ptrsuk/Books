//! Shared helpers: a server over a temporary library, driven in-process.
#![allow(dead_code)]

use std::{
    fs,
    io::Write,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use axum::{
    body::Body,
    extract::ConnectInfo,
    http::{header, HeaderMap, Method, Request, StatusCode},
    Router,
};
use books_server::{build_app, config::Config, db, scanner, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures");

pub struct TestServer {
    pub app: Router,
    pub state: AppState,
    pub dir: TempDir,
}

pub struct Reply {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub bytes: Vec<u8>,
}

impl Reply {
    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.bytes)
            .unwrap_or_else(|_| panic!("not JSON: {}", String::from_utf8_lossy(&self.bytes)))
    }
}

impl TestServer {
    pub async fn new() -> Self {
        Self::with_config(|_| {}).await
    }

    pub async fn with_config(adjust: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join("library");
        fs::create_dir_all(&library).unwrap();
        let mut config = Config::for_test(library, dir.path().join("config"));
        adjust(&mut config);
        let pool = db::open(&config.db_path()).await.unwrap();
        let state = AppState::new(config, pool);
        Self {
            app: build_app(state.clone()),
            state,
            dir,
        }
    }

    pub fn library(&self) -> PathBuf {
        self.dir.path().join("library")
    }

    pub async fn scan(&self) -> scanner::ScanSummary {
        scanner::scan(&self.state, false).await.unwrap()
    }

    pub async fn send(&self, request: Request<Body>) -> Reply {
        let response = self.app.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        Reply {
            status,
            headers,
            bytes,
        }
    }

    pub async fn call(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> Reply {
        let mut builder = Request::builder().method(method).uri(path);
        if let Some(t) = token {
            builder = builder.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        let body = match body {
            Some(v) => {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        self.send(builder.body(body).unwrap()).await
    }

    pub async fn get(&self, path: &str, token: &str) -> Reply {
        self.call(Method::GET, path, Some(token), None).await
    }

    pub async fn post(&self, path: &str, token: Option<&str>, body: Value) -> Reply {
        self.call(Method::POST, path, token, Some(body)).await
    }

    /// Create the administrator and sign in; returns the device token.
    pub async fn setup_admin(&self) -> String {
        let reply = self
            .post(
                "/api/setup",
                None,
                json!({ "username": "admin", "password": "correct horse" }),
            )
            .await;
        assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
        self.login("admin", "correct horse", "Test device").await
    }

    pub async fn login(&self, username: &str, password: &str, device: &str) -> String {
        let reply = self
            .post(
                "/api/auth/login",
                None,
                json!({ "username": username, "password": password, "device_name": device }),
            )
            .await;
        assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
        reply.json()["token"].as_str().unwrap().to_string()
    }
}

/// A request that appears to come from `peer`, as it would through a real socket.
pub fn request_from(
    peer: &str,
    builder: axum::http::request::Builder,
    body: Body,
) -> Request<Body> {
    let mut request = builder.body(body).unwrap();
    let addr: SocketAddr = format!("{peer}:40000").parse().unwrap();
    request.extensions_mut().insert(ConnectInfo(addr));
    request
}

/// Write an EPUB with chapters of these paragraphs, one to a line.
pub fn write_epub_of(dest: &Path, title: &str, author: &str, chapters: &[String]) {
    fs::create_dir_all(dest.parent().unwrap()).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(dest).unwrap());
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut add = |name: &str, data: String| {
        zip.start_file(name, stored).unwrap();
        zip.write_all(data.as_bytes()).unwrap();
    };
    add("mimetype", "application/epub+zip".into());
    add(
        "META-INF/container.xml",
        r#"<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#.into(),
    );
    let (mut items, mut refs, mut nav) = (String::new(), String::new(), String::new());
    for (n, chapter) in chapters.iter().enumerate() {
        items +=
            &format!(r#"<item id="c{n}" href="c{n}.xhtml" media-type="application/xhtml+xml"/>"#);
        refs += &format!(r#"<itemref idref="c{n}"/>"#);
        nav += &format!(r#"<li><a href="c{n}.xhtml">Chapter {}</a></li>"#, n + 1);
        let body: String = chapter.lines().map(|l| format!("<p>{l}</p>")).collect();
        add(
            &format!("c{n}.xhtml"),
            format!(
                r#"<html xmlns="http://www.w3.org/1999/xhtml"><head><title>x</title></head><body><h1>Chapter {}</h1>{body}</body></html>"#,
                n + 1
            ),
        );
    }
    add(
        "nav.xhtml",
        format!(
            r#"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>{nav}</ol></nav></body></html>"#
        ),
    );
    add(
        "content.opf",
        format!(
            r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator><dc:language>en</dc:language><dc:identifier id="id">{title}</dc:identifier></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>{items}</manifest><spine>{refs}</spine></package>"#
        ),
    );
    zip.finish().unwrap();
}

pub fn copy_fixture(name: &str, dest: &Path) {
    fs::create_dir_all(dest.parent().unwrap()).unwrap();
    fs::copy(Path::new(FIXTURES).join(name), dest).unwrap();
}

/// Write a small but valid EPUB 2 with a cover, series and two chapters.
pub fn write_epub(dest: &Path, title: &str, author: &str) {
    fs::create_dir_all(dest.parent().unwrap()).unwrap();
    let mut zip = zip::ZipWriter::new(fs::File::create(dest).unwrap());
    let stored =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    let mut add = |name: &str, data: &[u8]| {
        zip.start_file(name, stored).unwrap();
        zip.write_all(data).unwrap();
    };
    add("mimetype", b"application/epub+zip");
    add(
        "META-INF/container.xml",
        br#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"#,
    );
    add(
        "OEBPS/content.opf",
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>{title}</dc:title>
    <dc:creator opf:role="aut">{author}</dc:creator>
    <dc:language>en</dc:language>
    <dc:identifier id="id">urn:isbn:9780000000001</dc:identifier>
    <dc:description>A book for testing.</dc:description>
    <meta name="calibre:series" content="Test Series"/>
    <meta name="calibre:series_index" content="2"/>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-image" href="cover.png" media-type="image/png"/>
    <item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="chapter2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="c1"/><itemref idref="c2"/></spine>
</package>"#
        )
        .as_bytes(),
    );
    add(
        "OEBPS/toc.ncx",
        br#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head/><docTitle><text>Contents</text></docTitle>
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Chapter One</text></navLabel><content src="chapter1.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Chapter Two</text></navLabel><content src="chapter2.xhtml"/></navPoint>
  </navMap>
</ncx>"#,
    );
    let page = |n: u32| {
        format!(
            r#"<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>{n}</title></head><body><p>Chapter {n}.</p></body></html>"#
        )
    };
    add("OEBPS/chapter1.xhtml", page(1).as_bytes());
    add("OEBPS/chapter2.xhtml", page(2).as_bytes());
    add(
        "OEBPS/cover.png",
        &fs::read(Path::new(FIXTURES).join("cover.png")).unwrap(),
    );
    zip.finish().unwrap();
}

/// The standard test library: one work with an EPUB and an M4B, a folder
/// audiobook, and a loose PDF that is not really a PDF.
pub fn fill_library(root: &Path) {
    write_epub(
        &root.join("Ann Author/The Test Audiobook/book.epub"),
        "The Test Audiobook",
        "Ann Author",
    );
    copy_fixture(
        "book.m4b",
        &root.join("Ann Author/The Test Audiobook/book.m4b"),
    );
    copy_fixture(
        "track1.mp3",
        &root.join("Fred Folder/Folder Audiobook/01 - one.mp3"),
    );
    copy_fixture(
        "track2.mp3",
        &root.join("Fred Folder/Folder Audiobook/02 - two.mp3"),
    );
    fs::write(root.join("Loose_Paper.pdf"), b"%PDF-1.4 not really").unwrap();
}

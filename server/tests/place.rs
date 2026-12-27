//! An EPUB and a PDF of one book: one title, and one reading place.

mod common;

use std::path::Path;

use axum::http::{Method, StatusCode};
use common::{write_epub, write_epub_of, TestServer};
use lopdf::{dictionary, Document, Object, Stream};
use serde_json::json;

/// A PDF with these words on its pages.
fn write_pdf(dest: &Path, title: &str, author: &str, pages: &[&str]) {
    std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
    let mut doc = Document::with_version("1.5");
    let tree = doc.new_object_id();
    let font = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
    });
    let resources = doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font } });
    let kids: Vec<Object> = pages
        .iter()
        .map(|text| {
            let mut draw = String::from("BT /F1 12 Tf 14 TL 72 720 Td ");
            for line in text.split('\n') {
                draw.push_str(&format!("({line} ) Tj T* "));
            }
            draw.push_str("ET");
            let content = doc.add_object(Stream::new(dictionary! {}, draw.into_bytes()));
            doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => tree, "Contents" => content,
                "Resources" => resources,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            })
            .into()
        })
        .collect();
    let count = kids.len() as i64;
    doc.objects.insert(
        tree,
        dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }.into(),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    let info = doc.add_object(dictionary! {
        "Title" => Object::string_literal(title), "Author" => Object::string_literal(author),
    });
    doc.trailer.set("Root", catalog);
    doc.trailer.set("Info", info);
    doc.save(dest).unwrap();
}

async fn suggested(server: &TestServer, token: &str, query: &str) -> Vec<serde_json::Value> {
    let path = format!("/api/pairs/suggestions{query}");
    let reply = server.get(&path, token).await.json();
    reply["suggestions"].as_array().unwrap().clone()
}

#[tokio::test]
async fn an_epub_and_a_pdf_share_a_title_and_a_place() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    let chapters: Vec<String> = (0..2)
        .map(|c| {
            (0..12)
                .map(|n| format!("Lamp {n} of street {c} was lit by keeper {}.\n", n * 7 + c))
                .collect()
        })
        .collect();
    write_epub_of(
        &root.join("a/night.epub"),
        "Night Walk",
        "Ann Author",
        &chapters,
    );
    // The same words, laid out differently.
    let list = async |server: &TestServer| server.get("/api/works", &token).await.json();
    server.scan().await;
    let epub = list(&server).await["works"][0]["editions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let text = books_server::booktext::load(&server.state, &epub)
        .await
        .unwrap()
        .unwrap();
    let words: Vec<String> = text
        .sections
        .iter()
        .map(|s| s.text.replace(['(', ')'], ""))
        .collect();
    let mut pages = vec!["Night Walk\nby Ann Author"];
    pages.extend(words.iter().map(String::as_str));
    write_pdf(
        &root.join("b/walk.pdf"),
        "Night Walk: A Story",
        "Author, Ann",
        &pages,
    );
    let summary = server.scan().await;
    assert_eq!(summary.paired, 1);
    let works = list(&server).await;
    assert_eq!(works["total"], 1, "{works}");
    let editions = works["works"][0]["editions"].as_array().unwrap();
    let pdf = editions.iter().find(|e| e["kind"] == "pdf").unwrap()["id"]
        .as_str()
        .unwrap();

    let last = text.sections.last().unwrap();
    let there = server
        .get(
            &format!(
                "/api/editions/{pdf}/place?from={epub}&href={}&offset=0",
                last.href
            ),
            &token,
        )
        .await;
    assert_eq!(there.status, StatusCode::OK);
    let there = there.json();
    assert_eq!(there["exact"], true, "{there}");
    assert_eq!(there["href"], format!("page={}", pages.len()));
    let back = server
        .get(
            &format!(
                "/api/editions/{epub}/place?from={pdf}&href=page%3D{}",
                pages.len()
            ),
            &token,
        )
        .await
        .json();
    assert_eq!(back["href"], last.href, "{back}");

    // Words it does not have: as far through the book.
    let guess = server
        .get(
            &format!("/api/editions/{epub}/place?from={pdf}&percent=0"),
            &token,
        )
        .await
        .json();
    assert_eq!(guess["percent"], 0.0, "{guess}");

    // Taken apart by hand, they stay apart.
    let split = server
        .call(
            Method::PUT,
            &format!("/api/editions/{pdf}/work"),
            Some(&token),
            Some(json!({ "work_id": null })),
        )
        .await;
    assert_eq!(split.status, StatusCode::OK, "{}", split.json());
    let place = format!("/api/editions/{pdf}/place?from={epub}");
    assert_eq!(
        server.get(&place, &token).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(server.scan().await.paired, 0);
    assert_eq!(list(&server).await["total"], 2);
    assert!(suggested(&server, &token, "?forms=all").await.is_empty());
}

#[tokio::test]
async fn a_pdf_that_names_nobody_is_asked_about() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    write_epub(&root.join("a/night.epub"), "The Night Walk", "Ann Author");
    write_pdf(&root.join("b/walk.pdf"), "Night Walk", "", &["Some words"]);
    assert_eq!(server.scan().await.paired, 0);
    assert!(
        suggested(&server, &token, "").await.is_empty(),
        "older apps are not told"
    );
    let found = suggested(&server, &token, "?forms=all").await;
    assert_eq!(found.len(), 1);
    assert_eq!(found[0]["form"], "pdf");
    let no = json!({ "ebook_work_id": found[0]["ebook"]["id"], "audiobook_work_id": found[0]["audiobook"]["id"] });
    let reply = server.post("/api/pairs/refuse", Some(&token), no).await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
    assert!(suggested(&server, &token, "?forms=all").await.is_empty());
}

mod common;

use axum::http::StatusCode;
use books_server::inside::catch_up;
use common::{write_epub_of, TestServer};
use serde_json::{json, Value};

async fn ask(server: &TestServer, token: &str, query: &str) -> Value {
    let reply = server
        .get(&format!("/api/search/inside?{query}"), token)
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{query}: {:?}", reply.json());
    reply.json()
}

fn titles(found: &Value) -> Vec<&str> {
    found["results"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["work"]["title"].as_str().unwrap())
        .collect()
}

fn book(server: &TestServer, title: &str, chapters: &[&str]) {
    write_epub_of(
        &server.library().join(format!("Someone/{title}/book.epub")),
        title,
        "Someone",
        &chapters.iter().map(|c| c.to_string()).collect::<Vec<_>>(),
    );
}

#[tokio::test]
async fn words_are_found_in_all_books() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let filler = "Nothing much was said about it. ".repeat(120);
    book(
        &server,
        "The Sea",
        &[
            "Call me <i>Ish</i>mael. Some years ago I went to sea.",
            &format!("{filler}\nThen the café burnt, and a white\nwhale rose."),
        ],
    );
    book(
        &server,
        "The Farm",
        &["A cow stood by a whale of a barn, and the barn was red."],
    );
    server.scan().await;

    // Nothing is taken in yet, and that is said.
    let found = ask(&server, &token, "q=whale").await;
    assert_eq!(found["waiting"], 2);
    assert_eq!(found["results"], json!([]));
    assert_eq!(catch_up(&server.state).await.unwrap(), 2);
    assert_eq!(catch_up(&server.state).await.unwrap(), 0);

    let found = ask(&server, &token, "q=whale").await;
    assert_eq!(found["waiting"], 0);
    assert_eq!(found["more"], false);
    let mut both = titles(&found);
    both.sort_unstable();
    assert_eq!(both, ["The Farm", "The Sea"]);

    // All the words, wherever on the page; accents and case do not matter.
    let found = ask(&server, &token, "q=WHITE+cafe+").await;
    assert_eq!(titles(&found), ["The Sea"]);
    let hit = &found["results"][0];
    assert_eq!(hit["kind"], "epub");
    assert_eq!(hit["count"], 1);
    let place = &hit["places"][0];
    assert_eq!(place["href"], "c1.xhtml");
    assert_eq!(place["chapter"], "Chapter 2");
    assert!(place["fraction"].as_f64().unwrap() > 0.9);
    let text: Vec<u16> = place["text"].as_str().unwrap().encode_utf16().collect();
    let marked: Vec<String> = place["marks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| {
            let (at, len) = (m[0].as_u64().unwrap(), m[1].as_u64().unwrap());
            String::from_utf16(&text[at as usize..(at + len) as usize]).unwrap()
        })
        .collect();
    assert_eq!(marked, ["café", "white"]);
    // The offset is where the first of them is in the chapter's text.
    let edition = hit["edition_id"].as_str().unwrap();
    let whole = books_server::booktext::load(&server.state, edition)
        .await
        .unwrap()
        .unwrap();
    let section = &whole.sections[whole.section("c1.xhtml").unwrap()];
    let at = section.byte_at(place["offset"].as_u64().unwrap() as usize);
    assert!(section.text[at..].starts_with("café"));

    // Words in quotes follow one another.
    assert_eq!(
        titles(&ask(&server, &token, "q=%22white+whale%22").await),
        ["The Sea"]
    );
    assert!(titles(&ask(&server, &token, "q=%22whale+white%22").await).is_empty());
    assert_eq!(
        titles(&ask(&server, &token, "q=call+me+ishm").await),
        ["The Sea"]
    );
    assert!(titles(&ask(&server, &token, "q=").await).is_empty());
    assert!(titles(&ask(&server, &token, "q=%22%22%29+OR+%28*").await).is_empty());

    // One book only.
    let farm = ask(&server, &token, "q=barn").await["results"][0]["work"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let found = ask(&server, &token, &format!("q=whale&work_id={farm}&each=50")).await;
    assert_eq!(titles(&found), ["The Farm"]);
    assert!(
        ask(&server, &token, "q=whale&work_id=nobody").await["results"]
            .as_array()
            .unwrap()
            .is_empty()
    );

    let reply = server.get("/api/search/inside?q=whale", "wrong").await;
    assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn changed_and_removed_books_are_followed() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    book(&server, "One", &["An apple."]);
    book(&server, "Two", &["A pear."]);
    server.scan().await;
    catch_up(&server.state).await.unwrap();
    assert_eq!(titles(&ask(&server, &token, "q=apple").await), ["One"]);

    book(&server, "One", &["A plum, and more words than there were."]);
    std::fs::remove_file(server.library().join("Someone/Two/book.epub")).unwrap();
    server.scan().await;
    // Gone from the answers at once, before the index has caught up.
    assert!(titles(&ask(&server, &token, "q=pear").await).is_empty());
    assert_eq!(catch_up(&server.state).await.unwrap(), 1);
    assert!(titles(&ask(&server, &token, "q=apple").await).is_empty());
    assert_eq!(titles(&ask(&server, &token, "q=plum").await), ["One"]);
}

#[tokio::test]
async fn a_damaged_index_is_made_again() {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    book(&server, "One", &["An apple."]);
    server.scan().await;
    std::fs::write(
        server.state.config.config_dir.join("search.db"),
        "this is not a database at all, whatever its name says".repeat(100),
    )
    .unwrap();
    assert_eq!(catch_up(&server.state).await.unwrap(), 1);
    assert_eq!(titles(&ask(&server, &token, "q=apple").await), ["One"]);
}

mod common;

use std::fs;

use axum::http::{Method, StatusCode};
use common::{copy_fixture, fill_library, write_epub, TestServer};
use serde_json::{json, Value};

async fn library() -> (TestServer, String) {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let root = server.library();
    fill_library(&root);
    write_epub(
        &root.join("Émile Zola/Germinal/book.epub"),
        "Germinal",
        "Émile Zola",
    );
    write_epub(
        &root.join("Herman Melville/Moby-Dick/book.epub"),
        "Moby-Dick; or, The Whale",
        "Herman Melville",
    );
    // An audiobook with a narrator and a description, from a sidecar file.
    copy_fixture(
        "track1.mp3",
        &root.join("Ursula K. Le Guin/The Dispossessed/01.mp3"),
    );
    copy_fixture(
        "track2.mp3",
        &root.join("Ursula K. Le Guin/The Dispossessed/02.mp3"),
    );
    fs::write(
        root.join("Ursula K. Le Guin/The Dispossessed/metadata.json"),
        json!({
            "title": "The Dispossessed", "authors": ["Ursula K. Le Guin"],
            "narrators": ["Don Leslie"], "series": ["Hainish Cycle #6"],
            "description": "A physicist leaves his anarchist moon for the rich planet it circles.",
        })
        .to_string(),
    )
    .unwrap();
    server.scan().await;
    (server, token)
}

async fn search(server: &TestServer, token: &str, query: &str) -> Value {
    let reply = server.get(&format!("/api/search?{query}"), token).await;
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

#[tokio::test]
async fn every_field_is_searched() {
    let (server, token) = library().await;

    // Title, with punctuation or without, and while still typing.
    for q in ["q=moby+dick", "q=Moby-Dick", "q=mob+dic", "q=WHALE"] {
        let found = search(&server, &token, q).await;
        assert_eq!(titles(&found), ["Moby-Dick; or, The Whale"], "{q}");
        assert_eq!(found["results"][0]["matched"], json!(["title"]));
        assert_eq!(found["total"], 1);
    }
    // Author, with or without the accent.
    for q in ["q=zola", "q=emile", "q=%C3%89mile+Zola"] {
        let found = search(&server, &token, q).await;
        assert_eq!(titles(&found), ["Germinal"], "{q}");
        assert_eq!(found["results"][0]["matched"], json!(["authors"]));
    }
    // Series, narrator, description.
    let found = search(&server, &token, "q=hainish").await;
    assert_eq!(titles(&found), ["The Dispossessed"]);
    assert_eq!(found["results"][0]["matched"], json!(["series"]));
    let found = search(&server, &token, "q=don+leslie").await;
    assert_eq!(titles(&found), ["The Dispossessed"]);
    assert_eq!(found["results"][0]["matched"], json!(["narrators"]));
    let found = search(&server, &token, "q=anarchist+moon").await;
    assert_eq!(titles(&found), ["The Dispossessed"]);
    assert_eq!(found["results"][0]["matched"], json!(["description"]));
    assert!(found["results"][0]["snippet"]
        .as_str()
        .unwrap()
        .contains("anarchist moon"));
    // Words from different fields together.
    let found = search(&server, &token, "q=guin+dispossessed+leslie").await;
    assert_eq!(titles(&found), ["The Dispossessed"]);
    assert_eq!(
        found["results"][0]["matched"],
        json!(["title", "authors", "narrators"])
    );
    // Every word must be there.
    assert_eq!(search(&server, &token, "q=moby+zola").await["total"], 0);

    // A word in the title outranks the same word in a description.
    let found = search(&server, &token, "q=test").await;
    assert_eq!(found["results"][0]["work"]["title"], "The Test Audiobook");
    // The whole work comes back, editions included.
    assert_eq!(
        found["results"][0]["work"]["editions"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    // Filter and paging.
    let audio = search(&server, &token, "q=the&kind=audio").await;
    let mut found = titles(&audio);
    found.sort();
    assert_eq!(found, ["The Dispossessed", "The Test Audiobook"]);
    let page = search(&server, &token, "q=the&kind=audio&limit=1&offset=1").await;
    assert_eq!(page["total"], 2);
    assert_eq!(page["results"].as_array().unwrap().len(), 1);

    // Nothing to look for, and things that are not words.
    for q in [
        "",
        "q=",
        "q=+",
        "q=%22",
        "q=*",
        "q=NEAR(",
        "q=a+AND",
        "q=%27%3B--",
    ] {
        let found = search(&server, &token, q).await;
        assert!(found["results"].is_array(), "{q}");
    }
    let bad = server.get("/api/search?q=x&kind=vinyl", &token).await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    let anonymous = server
        .call(Method::GET, "/api/search?q=moby", None, None)
        .await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_index_follows_the_library() {
    let (server, token) = library().await;
    let found = search(&server, &token, "q=germinal").await;
    let work = found["results"][0]["work"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    // A correction by hand is found at once, and the old words are not.
    let reply = server
        .call(
            Method::PATCH,
            &format!("/api/works/{work}"),
            Some(&token),
            Some(json!({ "title": "Germinal (Les Rougon-Macquart)", "series": "Rougon-Macquart" })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.json());
    assert_eq!(search(&server, &token, "q=rougon").await["total"], 1);
    let reply = server
        .call(
            Method::PATCH,
            &format!("/api/works/{work}"),
            Some(&token),
            Some(json!({ "title": "Germinal", "series": null })),
        )
        .await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(search(&server, &token, "q=rougon").await["total"], 0);

    // A book that leaves the disk leaves the results; one that arrives is found.
    fs::remove_dir_all(server.library().join("Émile Zola")).unwrap();
    write_epub(
        &server.library().join("Jane Austen/Emma/book.epub"),
        "Emma",
        "Jane Austen",
    );
    server.scan().await;
    assert_eq!(search(&server, &token, "q=germinal").await["total"], 0);
    assert_eq!(titles(&search(&server, &token, "q=austen").await), ["Emma"]);

    // A narrator goes when the audiobook's details change.
    fs::write(
        server.library().join("Ursula K. Le Guin/The Dispossessed/metadata.json"),
        json!({ "title": "The Dispossessed", "authors": ["Ursula K. Le Guin"], "narrators": ["Tim Treloar"] })
            .to_string(),
    )
    .unwrap();
    let scanned = books_server::scanner::scan(&server.state, true)
        .await
        .unwrap();
    assert_eq!(scanned.errors, 0);
    assert_eq!(search(&server, &token, "q=treloar").await["total"], 1);
    assert_eq!(search(&server, &token, "q=don+leslie").await["total"], 0);
}

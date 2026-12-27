mod common;

use axum::{
    body::Body,
    http::{Method, Request, StatusCode},
};
use common::{Reply, TestServer};
use serde_json::{json, Value};

/// A TTF with nothing in it but what it is called.
fn font(family: &str, weight: u16, italic: bool, axis: Option<(u16, u16)>) -> Vec<u8> {
    let text: Vec<u8> = family.encode_utf16().flat_map(u16::to_be_bytes).collect();
    let be = |values: &[u16]| -> Vec<u8> { values.iter().flat_map(|v| v.to_be_bytes()).collect() };
    let mut name = be(&[0, 1, 18, 3, 1, 0x409, 1, text.len() as u16, 0]);
    name.extend(&text);
    let mut os2 = vec![0; 78];
    os2[4..6].copy_from_slice(&weight.to_be_bytes());
    os2[62..64].copy_from_slice(&u16::from(italic).to_be_bytes());
    let mut tables = vec![(*b"name", name), (*b"OS/2", os2)];
    if let Some((least, most)) = axis {
        let mut fvar = be(&[1, 0, 16, 2, 1, 20, 0, 0]);
        fvar.extend(b"wght");
        fvar.extend(be(&[least, 0, 400, 0, most, 0, 0, 256]));
        tables.push((*b"fvar", fvar));
    }
    let mut out = vec![0, 1, 0, 0];
    out.extend(be(&[tables.len() as u16, 0, 0, 0]));
    let mut at = 12 + tables.len() * 16;
    for (tag, data) in &tables {
        out.extend(tag);
        out.extend([0; 4]);
        out.extend((at as u32).to_be_bytes());
        out.extend((data.len() as u32).to_be_bytes());
        at += data.len();
    }
    for (_, data) in tables {
        out.extend(data);
    }
    out
}

async fn add(server: &TestServer, token: &str, name: &str, bytes: Vec<u8>) -> Reply {
    server
        .send(
            Request::builder()
                .method(Method::POST)
                .uri(format!("/api/fonts?name={name}"))
                .header("authorization", format!("Bearer {token}"))
                .body(Body::from(bytes))
                .unwrap(),
        )
        .await
}

async fn list(server: &TestServer, token: &str) -> Vec<Value> {
    let reply = server.get("/api/fonts", token).await;
    assert_eq!(reply.status, StatusCode::OK);
    reply.json()["fonts"].as_array().unwrap().clone()
}

#[tokio::test]
async fn fonts_are_kept_for_their_owner() {
    let server = TestServer::new().await;
    let admin = server.setup_admin().await;
    let made = server
        .post(
            "/api/users",
            Some(&admin),
            json!({ "username": "ann", "password": "correct horse" }),
        )
        .await;
    assert!(made.status.is_success(), "{:?}", made.json());
    let ann = server.login("ann", "correct horse", "Phone").await;

    let bold = font("My “Serif\"", 700, true, None);
    let reply = add(&server, &ann, "x.ttf", bold.clone()).await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
    let one = reply.json();
    assert_eq!(one["family"], "My “Serif");
    assert_eq!(one["weight"], 700);
    assert_eq!(one["italic"], true);
    assert_eq!(one["format"], "ttf");
    let reply = add(
        &server,
        &ann,
        "x.ttf",
        font("Wide", 400, false, Some((200, 900))),
    )
    .await;
    assert_eq!(reply.json()["weights"], "200 900");
    let reply = add(
        &server,
        &ann,
        "Packed-Light.woff2",
        b"wOF2 and so on".to_vec(),
    )
    .await;
    assert_eq!(reply.json()["family"], "Packed");
    assert_eq!(reply.json()["weight"], 300);
    assert_eq!(list(&server, &ann).await.len(), 3);
    assert!(list(&server, &admin).await.is_empty());

    // The same file again is the same font.
    let again = add(&server, &ann, "y.ttf", bold.clone()).await;
    assert_eq!(again.status, StatusCode::OK);
    assert_eq!(again.json()["id"], one["id"]);
    assert_eq!(list(&server, &ann).await.len(), 3);

    let address = format!("/api/fonts/{}", one["id"].as_str().unwrap());
    let file = server.get(&address, &ann).await;
    assert_eq!(file.status, StatusCode::OK);
    assert_eq!(file.headers["content-type"], "font/ttf");
    assert_eq!(file.bytes, bold);
    assert_eq!(
        server.get(&address, &admin).await.status,
        StatusCode::NOT_FOUND
    );

    let not_a_font = add(&server, &ann, "book.pdf", b"%PDF-1.4".to_vec()).await;
    assert_eq!(not_a_font.status, StatusCode::BAD_REQUEST);

    let gone = server
        .call(Method::DELETE, &address, Some(&admin), None)
        .await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);
    let gone = server
        .call(Method::DELETE, &address, Some(&ann), None)
        .await;
    assert_eq!(gone.status, StatusCode::NO_CONTENT);
    assert_eq!(
        server.get(&address, &ann).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(list(&server, &ann).await.len(), 2);
    let files = std::fs::read_dir(server.state.config.config_dir.join("fonts"))
        .unwrap()
        .count();
    assert_eq!(files, 2);

    // The rest goes with the account.
    let id = made.json()["id"].as_str().unwrap().to_string();
    let gone = server
        .call(
            Method::DELETE,
            &format!("/api/users/{id}"),
            Some(&admin),
            None,
        )
        .await;
    assert_eq!(gone.status, StatusCode::NO_CONTENT);
    let files = std::fs::read_dir(server.state.config.config_dir.join("fonts"))
        .unwrap()
        .count();
    assert_eq!(files, 0);
}

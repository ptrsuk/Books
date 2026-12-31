//! People, places and the story so far, with a pretend service in place of
//! a real one.

mod common;

use std::{
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    extract::State,
    http::{HeaderMap, Method, StatusCode},
    routing::{get, post},
    Json, Router,
};
use books_server::ai::prepare;
use common::{write_epub_of, TestServer};
use serde_json::{json, Value};

/// What the pretend service was asked, and with which key.
#[derive(Clone, Default)]
struct Fake {
    asked: Arc<Mutex<Vec<(String, Value)>>>,
    /// Answer the next questions with this status instead.
    trouble: Arc<Mutex<Vec<u16>>>,
    /// Milliseconds it takes over an answer.
    slow: Arc<Mutex<u64>>,
}

impl Fake {
    fn prompts(&self) -> Vec<String> {
        let asked = self.asked.lock().unwrap();
        asked
            .iter()
            .map(|(_, body)| {
                body["messages"][1]["content"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string()
            })
            .collect()
    }
}

async fn chat(
    State(fake): State<Fake>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> (StatusCode, Json<Value>) {
    let key = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let prompt = body["messages"][1]["content"].as_str().unwrap().to_string();
    fake.asked.lock().unwrap().push((key.clone(), body.clone()));
    if let Some(status) = fake.trouble.lock().unwrap().pop() {
        let said = json!({ "error": { "message": format!("no use, {key}") } });
        return (StatusCode::from_u16(status).unwrap(), Json(said));
    }
    let slow = *fake.slow.lock().unwrap();
    tokio::time::sleep(Duration::from_millis(slow)).await;
    let answer = if body.get("response_format").is_some() {
        // Whoever is in the passage, out of a few, and one who never is.
        let book = prompt.rsplit_once("</book>").unwrap().0;
        let book = book.rsplit_once("<book>").unwrap().1;
        let names: Vec<Value> = ["Marta Quill", "Tobin", "Captain Vane", "Zebulon"]
            .iter()
            .filter(|n| book.contains(*n) || **n == "Zebulon")
            .map(|n| json!({ "known": "", "name": n, "kind": "person", "also": [], "note": format!("Seen with {n}."), "ties": [] }))
            .collect();
        json!({ "summary": "Things happen to Marta. Captain Vane is behind it.", "names": names })
            .to_string()
    } else {
        "She hid it [1]. Vane did it [77].".to_string()
    };
    (
        StatusCode::OK,
        Json(json!({
            "choices": [{ "message": { "content": answer }, "finish_reason": "stop" }],
            "usage": { "prompt_tokens": 1000, "completion_tokens": 100, "total_tokens": 1100 }
        })),
    )
}

async fn pretend() -> (Fake, String) {
    let fake = Fake::default();
    let app = Router::new()
        .route(
            "/v1/models",
            get(|| async { Json(json!({ "data": [{ "id": "small-1" }, { "id": "embed-1" }] })) }),
        )
        .route("/v1/chat/completions", post(chat))
        .with_state(fake.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/v1", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (fake, address)
}

fn chapter(name: &str, n: usize) -> String {
    (0..60)
        .map(|i| format!("On day {i} of part {n} {name} walked along the shore and thought about the weather and the sea.\n"))
        .collect()
}

/// A server with a book whose third chapter brings in Captain Vane.
async fn with_book() -> (TestServer, String, String) {
    let server = TestServer::new().await;
    let token = server.setup_admin().await;
    let chapters = [
        chapter("Marta Quill", 0) + "Marta Quill hid the silver key under the lamp.",
        chapter("Tobin", 1),
        chapter("Captain Vane", 2) + "Captain Vane had taken the silver key.",
    ];
    write_epub_of(
        &server.library().join("lamp.epub"),
        "The Lamp",
        "Ann Author",
        &chapters,
    );
    server.scan().await;
    let works = server.get("/api/works", &token).await.json();
    let edition = works["works"][0]["editions"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    (server, token, edition)
}

fn draft(address: &str) -> Value {
    json!({ "provider": "custom", "base_url": address, "api_key": "sk-hush", "model": "small-1",
            "price_in": 1.0, "price_out": 10.0 })
}

async fn put(server: &TestServer, token: &str, body: Value) -> common::Reply {
    server
        .call(Method::PUT, "/api/ai", Some(token), Some(body))
        .await
}

async fn until(server: &TestServer, token: &str, edition: &str, state: &str) -> Value {
    for _ in 0..200 {
        let reply = server
            .get(&format!("/api/editions/{edition}/ai"), token)
            .await
            .json();
        if reply["book"]["state"] == state {
            return reply["book"].clone();
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    panic!("never {state}");
}

#[tokio::test]
async fn it_is_off_until_set_up_and_keeps_its_key() {
    let (_, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    let about = server.get("/api/ai", &token).await.json();
    assert_eq!(
        (&about["on"], &about["allowed"]),
        (&json!(false), &json!(false))
    );
    let ask = format!("/api/editions/{edition}/ai/ask");
    let question = json!({ "kind": "recent", "at": { "percent": 0.5 } });
    let refused = server.post(&ask, Some(&token), question.clone()).await;
    assert_eq!(refused.status, StatusCode::CONFLICT);

    let models = server
        .post("/api/ai/models", Some(&token), draft(&address))
        .await
        .json();
    assert_eq!(models["models"].as_array().unwrap().len(), 1);
    assert_eq!(models["models"][0]["recommended"], true);

    let saved = put(&server, &token, draft(&address)).await;
    assert_eq!(saved.status, StatusCode::OK, "{:?}", saved.json());
    let shown = String::from_utf8(saved.bytes.clone()).unwrap();
    assert!(!shown.contains("sk-hush"));
    assert_eq!(saved.json()["settings"]["has_key"], true);
    // Changing something else keeps the key; another address does not get it.
    let mut other = draft(&address);
    other.as_object_mut().unwrap().remove("api_key");
    let kept = put(&server, &token, other.clone()).await.json();
    assert_eq!(kept["settings"]["has_key"], true);
    other["base_url"] = json!("http://elsewhere.invalid/v1");
    let gone = put(&server, &token, other).await.json();
    assert_eq!(gone["settings"]["has_key"], false);

    // Others see that it is there, and no more.
    put(&server, &token, draft(&address)).await;
    server
        .post(
            "/api/users",
            Some(&token),
            json!({ "username": "bo", "password": "battery staple" }),
        )
        .await;
    let other = server.login("bo", "battery staple", "Phone").await;
    let about = server.get("/api/ai", &other).await.json();
    assert_eq!(
        (&about["on"], &about["allowed"]),
        (&json!(true), &json!(true))
    );
    assert!(about.get("settings").is_none());
    assert_eq!(
        put(&server, &other, draft(&address)).await.status,
        StatusCode::FORBIDDEN
    );
    let mut admins = draft(&address);
    admins["everyone"] = json!(false);
    put(&server, &token, admins).await;
    let refused = server.post(&ask, Some(&other), question).await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);

    let off = put(&server, &token, json!({ "provider": null }))
        .await
        .json();
    assert_eq!(
        (&off["on"], &off["settings"]),
        (&json!(false), &Value::Null)
    );
}

#[tokio::test]
async fn trouble_is_told_without_the_key() {
    let (fake, address) = pretend().await;
    let (server, token, _) = with_book().await;
    *fake.trouble.lock().unwrap() = vec![401];
    let reply = server
        .post("/api/ai/test", Some(&token), draft(&address))
        .await;
    assert_eq!(reply.status, StatusCode::BAD_GATEWAY);
    let said = reply.json()["error"]["message"]
        .as_str()
        .unwrap()
        .to_string();
    assert!(
        said.contains("did not accept the key") && !said.contains("sk-hush"),
        "{said}"
    );
    // A model that knows none of the extras is asked again without them.
    *fake.trouble.lock().unwrap() = vec![400];
    server
        .post("/api/ai/test", Some(&token), draft(&address))
        .await;
    let asked = fake.asked.lock().unwrap();
    assert!(asked.last().unwrap().1.get("response_format").is_none());
}

#[tokio::test]
async fn a_book_is_read_ahead_and_nothing_is_given_away() {
    let (fake, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    put(&server, &token, draft(&address)).await;
    tokio::spawn(prepare::background_loop(server.state.clone()));
    let path = format!("/api/editions/{edition}/ai");
    let before = server.get(&path, &token).await.json();
    assert_eq!(before["book"], Value::Null);
    assert!(before["estimate"]["cost"].as_f64().unwrap() > 0.0);
    server.post(&path, Some(&token), json!({})).await;
    let book = until(&server, &token, &edition, "done").await;
    assert_eq!(book["done"], book["total"]);
    assert!((book["cost"].as_f64().unwrap() - 0.002 * book["done"].as_f64().unwrap()).abs() < 1e-9);

    let notes = server.get(&format!("{path}/notes"), &token).await.json();
    let parts = notes["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 3);
    // The model said more than the passage held; that was taken out.
    assert_eq!(parts[0]["summary"], "Things happen to Marta.");
    assert_eq!(
        parts[2]["summary"],
        "Things happen to Marta. Captain Vane is behind it."
    );
    let names: Vec<&str> = notes["names"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| n["names"][0]["text"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["Marta Quill", "Tobin", "Captain Vane"]);
    assert_eq!(notes["names"][2]["names"][0]["part"], 2);
    assert_eq!(notes["names"][0]["seen"].as_array().unwrap().len(), 61);
    assert_eq!(notes["names"][0]["seen_from"], json!(vec![0; 61]));

    // A question from the end of the second chapter.
    fake.asked.lock().unwrap().clear();
    let ask = json!({ "kind": "question", "text": "Who took the silver key?",
                      "at": { "href": "c1.xhtml", "progression": 1.0 } });
    let ask_path = format!("{path}/ask");
    let reply = server
        .post(&ask_path, Some(&token), ask.clone())
        .await
        .json();
    assert_eq!(reply["answer"], "She hid it [1].", "{reply}");
    let place = &reply["places"][0];
    assert!(place["href"].as_str().unwrap().ends_with("c0.xhtml"));
    let prompts = fake.prompts();
    assert_eq!(prompts.len(), 1);
    assert!(prompts[0].contains("hid the silver key"));
    assert!(!prompts[0].contains("Vane"), "{}", prompts[0]);
    // The same question again costs nothing.
    server.post(&ask_path, Some(&token), ask).await;
    assert_eq!(fake.prompts().len(), 1);

    let gone = server.call(Method::DELETE, &path, Some(&token), None).await;
    assert_eq!(gone.status, StatusCode::NO_CONTENT);
    let none = server.get(&format!("{path}/notes"), &token).await;
    assert_eq!(none.status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn it_tells_the_plan_and_what_was_used_for_what() {
    let (_, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    let about = put(&server, &token, draft(&address)).await.json();
    assert_eq!(about["plan"], "paid");
    tokio::spawn(prepare::background_loop(server.state.clone()));
    let path = format!("/api/editions/{edition}/ai");
    let estimate = server.get(&path, &token).await.json()["estimate"].clone();
    assert_eq!(estimate["requests"], 3, "{estimate}");
    server.post(&path, Some(&token), json!({})).await;
    let book = until(&server, &token, &edition, "done").await;
    assert_eq!(
        (&book["requests"], &book["tokens_in"], &book["plan"]),
        (&json!(3), &json!(3000), &json!("paid"))
    );
    let ask = format!("{path}/ask");
    let question =
        json!({ "kind": "question", "text": "Who hid the key?", "at": { "percent": 0.5 } });
    let answer = server
        .post(&ask, Some(&token), question.clone())
        .await
        .json();
    assert_eq!(answer["used"]["tokens_in"], 1000, "{answer}");
    assert!((answer["used"]["cost"].as_f64().unwrap() - 0.002).abs() < 1e-9);
    // Given before, it takes nothing.
    let again = server.post(&ask, Some(&token), question).await.json();
    assert!(again.get("used").is_none());

    let usage = server.get("/api/ai/usage", &token).await.json();
    let of = |list: &Value, key: &str, name: &str| {
        let list = list.as_array().unwrap();
        list.iter().find(|e| e[key] == name).cloned().unwrap()
    };
    assert_eq!(usage["month"]["requests"], 4, "{usage}");
    assert_eq!(usage["today"], usage["month"]);
    assert_eq!(of(&usage["by"], "what", "book")["requests"], 3);
    assert_eq!(of(&usage["by"], "what", "question")["tokens_out"], 100);
    assert_eq!(of(&usage["models"], "model", "small-1")["plan"], "paid");
    assert_eq!(usage["months"][0]["requests"], 4);
    assert_eq!(usage["account"], Value::Null);
}

#[tokio::test]
async fn nothing_is_charged_or_limited_on_a_free_plan() {
    let (_, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    let ask = format!("/api/editions/{edition}/ai/ask");
    let question =
        |text: &str| json!({ "kind": "question", "text": text, "at": { "percent": 0.5 } });
    // The month's money is spent, and then the model is a free one.
    let mut tight = draft(&address);
    tight["month_limit"] = json!(0.001);
    put(&server, &token, tight.clone()).await;
    server.post(&ask, Some(&token), question("Who?")).await;
    let refused = server.post(&ask, Some(&token), question("Where?")).await;
    assert_eq!(refused.status, StatusCode::BAD_GATEWAY);
    tight["price_in"] = json!(0);
    tight["price_out"] = json!(0);
    assert_eq!(put(&server, &token, tight).await.json()["plan"], "free");
    let answer = server
        .post(&ask, Some(&token), question("Where?"))
        .await
        .json();
    assert_eq!(
        (&answer["used"]["plan"], &answer["used"]["cost"]),
        (&json!("free"), &json!(0.0))
    );
    assert!((cost(&server, &token).await - 0.002).abs() < 1e-9);

    // Google has both, and its key does not tell which.
    let mut google = json!({ "provider": "google", "api_key": "sk-hush", "model": "gemini-3.1-flash-lite",
                             "price_in": 0.25, "price_out": 1.5 });
    let about = put(&server, &token, google.clone()).await.json();
    assert_eq!(about["plan"], "unknown");
    google["plan"] = json!("free");
    let about = put(&server, &token, google.clone()).await.json();
    assert_eq!(about["plan"], "free");
    let path = format!("/api/editions/{edition}/ai");
    let estimate = server.get(&path, &token).await.json()["estimate"].clone();
    assert_eq!(estimate["cost"], 0.0);
    // An app from before this was asked does not undo it; another key does.
    google.as_object_mut().unwrap().remove("plan");
    let about = put(&server, &token, google.clone()).await.json();
    assert_eq!(about["plan"], "free");
    google["api_key"] = json!("sk-other");
    let about = put(&server, &token, google.clone()).await.json();
    assert_eq!(about["plan"], "unknown");
    google["plan"] = json!("gold");
    let refused = put(&server, &token, google).await;
    assert_eq!(refused.status, StatusCode::BAD_REQUEST);
}

async fn cost(server: &TestServer, token: &str) -> f64 {
    let about = server.get("/api/ai", token).await.json();
    about["settings"]["spent"]["cost"].as_f64().unwrap()
}

#[tokio::test]
async fn questions_left_or_asked_together_count_towards_the_limit() {
    let (fake, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    let mut tight = draft(&address);
    tight["month_limit"] = json!(0.003);
    put(&server, &token, tight).await;
    *fake.slow.lock().unwrap() = 300;
    let ask = format!("/api/editions/{edition}/ai/ask");
    let question =
        |text: &str| json!({ "kind": "question", "text": text, "at": { "percent": 0.5 } });
    let (one, two) = tokio::join!(
        server.post(&ask, Some(&token), question("Who hid the key?")),
        server.post(&ask, Some(&token), question("Where is the lamp?")),
    );
    let mut said = [one.status, two.status];
    said.sort();
    assert_eq!(said, [StatusCode::OK, StatusCode::BAD_GATEWAY]);
    assert_eq!(fake.prompts().len(), 1);
    assert!((cost(&server, &token).await - 0.002).abs() < 1e-9);

    // Somebody asks and closes the panel at once.
    let left = server.post(&ask, Some(&token), question("Who is Tobin?"));
    assert!(tokio::time::timeout(Duration::from_millis(100), left)
        .await
        .is_err());
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(fake.prompts().len(), 2);
    assert!((cost(&server, &token).await - 0.004).abs() < 1e-9);
}

#[tokio::test]
async fn turning_it_off_stops_a_book_that_is_being_read() {
    let (fake, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    put(&server, &token, draft(&address)).await;
    *fake.slow.lock().unwrap() = 300;
    tokio::spawn(prepare::background_loop(server.state.clone()));
    let path = format!("/api/editions/{edition}/ai");
    server.post(&path, Some(&token), json!({})).await;
    while fake.prompts().is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    put(&server, &token, json!({ "provider": null })).await;
    until(&server, &token, &edition, "queued").await;
    assert_eq!(fake.prompts().len(), 1);
    // Another model takes over where the first one stopped.
    let mut other = draft(&address);
    other["model"] = json!("small-2");
    put(&server, &token, other).await;
    let book = until(&server, &token, &edition, "done").await;
    assert_eq!(
        (&book["model"], fake.prompts().len()),
        (&json!("small-2"), 3)
    );
}

#[tokio::test]
async fn it_stops_at_the_limit_and_goes_on_after() {
    let (fake, address) = pretend().await;
    let (server, token, edition) = with_book().await;
    let mut tight = draft(&address);
    tight["month_limit"] = json!(0.003);
    put(&server, &token, tight).await;
    tokio::spawn(prepare::background_loop(server.state.clone()));
    let path = format!("/api/editions/{edition}/ai");
    server.post(&path, Some(&token), json!({})).await;
    let mut book = Value::Null;
    for _ in 0..200 {
        book = until(&server, &token, &edition, "queued").await;
        if book["problem"].is_string() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(
        (&book["done"], fake.prompts().len()),
        (&json!(2), 2),
        "{book}"
    );
    assert!(book["problem"].as_str().unwrap().contains("limit"));
    let more = json!({ "kind": "recent", "at": { "percent": 0.9 } });
    let refused = server
        .post(&format!("{path}/ask"), Some(&token), more)
        .await;
    assert_eq!(refused.status, StatusCode::BAD_GATEWAY);
    put(&server, &token, draft(&address)).await;
    until(&server, &token, &edition, "done").await;
    // What was read before the stop was not read again.
    assert_eq!(fake.prompts().len(), 3);
}

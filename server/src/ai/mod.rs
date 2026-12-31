//! People, places and the story so far, from a language model of the
//! administrator's choosing. Off until one is set up under Settings; then
//! the text of a book goes to that service and nowhere else, only for books
//! somebody asks about. See `docs/ai.md`.

pub mod asking;
pub mod cast;
pub mod place;
pub mod prepare;
pub mod provider;

use std::{
    collections::HashMap,
    hash::{Hash, Hasher},
    sync::{Arc, Mutex, OnceLock},
    time::Instant,
};

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Notify;

use self::{
    asking::{Known, Turn},
    place::{At, Link, Source},
    provider::{Ask, Kind, Provider, Trouble, Used},
};
use crate::{
    auth::{AdminUser, AuthUser},
    booktext::{BookText, Both, Spot},
    error::{ApiError, ApiResult},
    now_ms, stamp, AppState,
};

const ANSWERS: usize = 100;
const PACKAGES: usize = 6;

#[derive(Default)]
pub struct AiState {
    http: OnceLock<reqwest::Client>,
    /// Wakes the loop that reads ahead.
    pub wake: Notify,
    /// Answers given lately, by what was asked.
    answers: Mutex<Vec<(u64, String)>>,
    /// Notes put together lately, by edition and state.
    packages: Mutex<Vec<(String, Arc<Value>)>>,
    /// Held while notes are put together, so that several who ask at once
    /// wait for one piece of work.
    packing: tokio::sync::Mutex<()>,
    /// Dollars that questions on their way may come to.
    pending: Mutex<f64>,
}

/// Money set aside for a question until what it did cost is written down.
struct Reserved<'a>(&'a Mutex<f64>, f64);

impl Drop for Reserved<'_> {
    fn drop(&mut self) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) -= self.1;
    }
}

impl AiState {
    fn http(&self) -> Result<&reqwest::Client, Trouble> {
        if let Some(client) = self.http.get() {
            return Ok(client);
        }
        let client = provider::client().map_err(|e| Trouble::Lasting(e.to_string()))?;
        Ok(self.http.get_or_init(|| client))
    }
}

fn keep<K: PartialEq, V>(list: &Mutex<Vec<(K, V)>>, key: K, value: V, most: usize) {
    let mut list = list.lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|(k, _)| *k != key);
    list.push((key, value));
    if list.len() > most {
        list.remove(0);
    }
}

fn kept<K: PartialEq, V: Clone>(list: &Mutex<Vec<(K, V)>>, key: &K) -> Option<V> {
    let list = list.lock().unwrap_or_else(|e| e.into_inner());
    list.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
}

// ------------------------------------------------------------- the settings

#[derive(sqlx::FromRow)]
struct Row {
    provider: String,
    base_url: Option<String>,
    api_key: Option<String>,
    model: String,
    price_in: Option<f64>,
    price_out: Option<f64>,
    month_limit: Option<f64>,
    everyone: bool,
    plan: Option<String>,
}

/// How the service is paid for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    /// A free allowance: nothing is charged, and there are only so many
    /// requests a day.
    Free,
    /// By use.
    Paid,
    /// A computer of one's own.
    Home,
    /// Nobody said, and the service does not tell.
    Unknown,
}

impl Plan {
    fn of(kind: Kind, said: Option<&str>, price: Option<(f64, f64)>) -> Self {
        match (kind, said, price) {
            (Kind::Ollama, ..) => Self::Home,
            // No subscription of theirs covers this.
            (Kind::Anthropic | Kind::OpenAi, ..) => Self::Paid,
            (Kind::Google, Some("free"), _) => Self::Free,
            (Kind::Google, Some("paid"), _) => Self::Paid,
            (Kind::Google, ..) => Self::Unknown,
            (_, _, Some((input, output))) if input == 0.0 && output == 0.0 => Self::Free,
            (Kind::OpenRouter, ..) | (_, _, Some(_)) => Self::Paid,
            (Kind::Custom, _, None) => Self::Unknown,
        }
    }

    fn id(self) -> &'static str {
        match self {
            Self::Free => "free",
            Self::Paid => "paid",
            Self::Home => "home",
            Self::Unknown => "unknown",
        }
    }

    fn is_charged(self) -> bool {
        matches!(self, Self::Paid | Self::Unknown)
    }
}

/// What a question to the service is for.
#[derive(Clone)]
pub(crate) enum What {
    /// Reading this edition ahead.
    Book(String),
    Question,
    Test,
}

impl What {
    fn id(&self) -> &'static str {
        match self {
            Self::Book(_) => "book",
            Self::Question => "question",
            Self::Test => "test",
        }
    }
}

/// An answer, and what it took.
pub(crate) struct Said {
    pub text: String,
    took: Took,
}

#[derive(Debug, Clone, Copy, Serialize)]
struct Took {
    plan: Plan,
    tokens_in: u64,
    tokens_out: u64,
    /// Dollars.
    cost: f64,
}

#[derive(Clone)]
pub struct Settings {
    pub provider: Provider,
    plan: Plan,
    price: Option<(f64, f64)>,
    month_limit: Option<f64>,
    everyone: bool,
}

async fn row(state: &AppState) -> sqlx::Result<Option<Row>> {
    sqlx::query_as(
        "SELECT provider, base_url, api_key, model, price_in, price_out, month_limit, everyone, plan
         FROM ai_settings",
    )
    .fetch_optional(&state.db)
    .await
}

/// The service to ask, or `None` when this is off.
pub async fn settings(state: &AppState) -> sqlx::Result<Option<Settings>> {
    let Some(row) = row(state).await? else {
        return Ok(None);
    };
    let provider = Kind::parse(&row.provider).and_then(|kind| {
        Provider::new(
            kind,
            row.base_url.as_deref(),
            row.api_key.as_deref(),
            &row.model,
        )
        .ok()
    });
    let price = row.price_in.zip(row.price_out);
    Ok(provider.map(|provider| Settings {
        plan: Plan::of(provider.kind, row.plan.as_deref(), price),
        provider,
        price,
        month_limit: row.month_limit,
        everyone: row.everyone,
    }))
}

impl Settings {
    /// What it comes to at the price of the model.
    fn worth(&self, used: Used) -> f64 {
        used.charged.unwrap_or_else(|| {
            let (input, output) = self.price.unwrap_or_default();
            (used.input as f64 * input + used.output as f64 * output) / 1e6
        })
    }

    /// What a question may come to, before it is asked.
    fn guess(&self, question: &Ask) -> f64 {
        match self.price {
            Some((input, output)) => {
                let letters = question.system.len() + question.prompt.len();
                (letters as f64 / 3.0 * input + question.room as f64 * output) / 1e6
            }
            None => 0.02,
        }
    }
}

fn month() -> String {
    stamp(now_ms(), false)[..7].to_string()
}

fn today() -> String {
    stamp(now_ms(), false)[..10].to_string()
}

#[derive(Debug, Clone, Copy, Default, Serialize, sqlx::FromRow)]
struct Sum {
    requests: i64,
    tokens_in: i64,
    tokens_out: i64,
    /// Dollars charged.
    cost: f64,
    /// Dollars it would come to at the price of the model.
    worth: f64,
}

impl Sum {
    fn add(&mut self, other: &Self) {
        self.requests += other.requests;
        self.tokens_in += other.tokens_in;
        self.tokens_out += other.tokens_out;
        self.cost += other.cost;
        self.worth += other.worth;
    }
}

#[derive(Serialize, sqlx::FromRow)]
struct Spent {
    month: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    sum: Sum,
}

async fn spent(state: &AppState) -> sqlx::Result<Spent> {
    let sum = sqlx::query_as(
        "SELECT COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(tokens_in), 0) AS tokens_in,
                COALESCE(SUM(tokens_out), 0) AS tokens_out, TOTAL(cost) AS cost, TOTAL(worth) AS worth
         FROM ai_use WHERE substr(day, 1, 7) = ?",
    )
    .bind(month())
    .fetch_one(&state.db)
    .await?;
    Ok(Spent {
        month: month(),
        sum,
    })
}

/// Ask the service something, within the month's limit, and write down what
/// it cost. Goes on to the end when whoever asked has left: the service
/// charges for the answer all the same.
pub(crate) async fn ask(
    state: &AppState,
    settings: &Settings,
    question: Ask,
    what: What,
) -> Result<Said, Trouble> {
    let (state, settings) = (state.clone(), settings.clone());
    tokio::spawn(async move { ask_and_count(&state, &settings, question, what).await })
        .await
        .unwrap_or_else(|e| Err(Trouble::Passing(format!("the question broke off: {e}"))))
}

async fn ask_and_count(
    state: &AppState,
    settings: &Settings,
    question: Ask,
    what: What,
) -> Result<Said, Trouble> {
    let trouble = |e: sqlx::Error| Trouble::Passing(format!("the database: {e}"));
    let mut _reserved = None;
    // Where nothing is charged there is nothing to limit.
    if let Some(limit) = settings.month_limit.filter(|_| settings.plan.is_charged()) {
        // Set aside first and looked at after, so that questions asked at
        // the same moment see each other.
        let guess = settings.guess(&question);
        let others = {
            let mut pending = state.ai.pending.lock().unwrap_or_else(|e| e.into_inner());
            let others = *pending;
            *pending += guess;
            others
        };
        _reserved = Some(Reserved(&state.ai.pending, guess));
        if spent(state).await.map_err(trouble)?.sum.cost + others >= limit {
            return Err(Trouble::Busy(
                format!("this month's limit of ${limit:.2} is reached"),
                std::time::Duration::from_secs(3600),
            ));
        }
    }
    let answer = settings.provider.ask(state.ai.http()?, question).await;
    let used = match &answer {
        Ok(answer) => answer.used,
        Err(Trouble::Useless(_, used)) => *used,
        Err(_) => Used::default(),
    };
    let worth = settings.worth(used);
    let cost = if settings.plan.is_charged() {
        worth
    } else {
        0.0
    };
    if used != Used::default() {
        let written = async {
            sqlx::query(
                "INSERT INTO ai_use (day, provider, model, plan, what, requests, tokens_in,
                                     tokens_out, cost, worth)
                 VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
                 ON CONFLICT(day, provider, model, plan, what) DO UPDATE SET
                    requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in,
                    tokens_out = tokens_out + excluded.tokens_out, cost = cost + excluded.cost,
                    worth = worth + excluded.worth",
            )
            .bind(today())
            .bind(settings.provider.kind.id())
            .bind(&settings.provider.model)
            .bind(settings.plan.id())
            .bind(what.id())
            .bind(used.input as i64)
            .bind(used.output as i64)
            .bind(cost)
            .bind(worth)
            .execute(&state.db)
            .await?;
            if let What::Book(book) = &what {
                sqlx::query(
                    "UPDATE ai_book SET requests = requests + 1, tokens_in = tokens_in + ?,
                        tokens_out = tokens_out + ?, cost = cost + ?, plan = ? WHERE edition_id = ?",
                )
                .bind(used.input as i64)
                .bind(used.output as i64)
                .bind(cost)
                .bind(settings.plan.id())
                .bind(book)
                .execute(&state.db)
                .await?;
            }
            Ok::<_, sqlx::Error>(())
        };
        written.await.map_err(trouble)?;
    }
    // The service itself said which plan it is, where nobody had.
    if matches!(answer, Err(Trouble::FreeSpent(..))) && !matches!(what, What::Test) {
        sqlx::query("UPDATE ai_settings SET plan = 'free' WHERE provider = ? AND plan IS NULL")
            .bind(settings.provider.kind.id())
            .execute(&state.db)
            .await
            .map_err(trouble)?;
    }
    answer.map(|a| Said {
        text: a.text,
        took: Took {
            plan: settings.plan,
            tokens_in: used.input,
            tokens_out: used.output,
            cost,
        },
    })
}

impl From<Trouble> for ApiError {
    fn from(trouble: Trouble) -> Self {
        Self::Unavailable(trouble.to_string())
    }
}

#[derive(Serialize)]
struct About {
    /// Whether a service is set up.
    on: bool,
    /// Whether this person may ask questions and have books read ahead.
    allowed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    /// Where the text goes: `openrouter.ai`.
    #[serde(skip_serializing_if = "Option::is_none")]
    host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan: Option<Plan>,
    /// Administrators only.
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<SettingsOut>,
}

#[derive(Serialize)]
struct SettingsOut {
    provider: String,
    base_url: Option<String>,
    /// The key itself is never handed out.
    has_key: bool,
    model: String,
    price_in: Option<f64>,
    price_out: Option<f64>,
    month_limit: Option<f64>,
    everyone: bool,
    spent: Spent,
}

async fn about(state: &AppState, user: &AuthUser) -> ApiResult<About> {
    let set = settings(state).await?;
    let row = if user.is_admin {
        row(state).await?
    } else {
        None
    };
    let settings = match row {
        Some(row) => Some(SettingsOut {
            provider: row.provider,
            base_url: row.base_url,
            has_key: row.api_key.is_some(),
            model: row.model,
            price_in: row.price_in,
            price_out: row.price_out,
            month_limit: row.month_limit,
            everyone: row.everyone,
            spent: spent(state).await?,
        }),
        None => None,
    };
    Ok(About {
        on: set.is_some(),
        allowed: set.as_ref().is_some_and(|s| s.everyone || user.is_admin),
        model: set.as_ref().map(|s| s.provider.model.clone()),
        host: set.as_ref().map(|s| s.provider.host()),
        plan: set.as_ref().map(|s| s.plan),
        settings,
    })
}

async fn get_about(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<About>> {
    Ok(Json(about(&state, &user).await?))
}

#[derive(Deserialize)]
struct Draft {
    /// `null` turns it off and forgets the key.
    provider: Option<String>,
    base_url: Option<String>,
    /// Left out: the one that is stored, if the service is the same.
    api_key: Option<String>,
    #[serde(default)]
    model: String,
    price_in: Option<f64>,
    price_out: Option<f64>,
    month_limit: Option<f64>,
    #[serde(default = "yes")]
    everyone: bool,
    /// `free` or `paid`, for a service that has both. Left out, what was said
    /// before stands, for the same key.
    plan: Option<String>,
}

fn yes() -> bool {
    true
}

impl Draft {
    /// The service meant, and the key to use with it.
    async fn provider(&self, state: &AppState) -> ApiResult<(Provider, Option<String>)> {
        let kind = self
            .provider
            .as_deref()
            .and_then(Kind::parse)
            .ok_or_else(|| ApiError::bad_request("that is not a service this server knows"))?;
        let key = match &self.api_key {
            Some(key) => Some(key.trim().to_string()).filter(|k| !k.is_empty()),
            // A stored key goes only where it was meant to go.
            None => row(state).await?.and_then(|row| {
                let there = |url: &Option<String>| {
                    Provider::new(kind, url.as_deref(), Some("x"), "")
                        .map(|p| p.host())
                        .ok()
                };
                let same =
                    row.provider == kind.id() && there(&row.base_url) == there(&self.base_url);
                row.api_key.filter(|_| same)
            }),
        };
        let provider = Provider::new(kind, self.base_url.as_deref(), key.as_deref(), &self.model)
            .map_err(ApiError::BadRequest)?;
        Ok((provider, key))
    }
}

async fn put_settings(
    State(state): State<AppState>,
    AdminUser(user): AdminUser,
    Json(draft): Json<Draft>,
) -> ApiResult<Json<About>> {
    if draft.provider.is_none() {
        sqlx::query("DELETE FROM ai_settings")
            .execute(&state.db)
            .await?;
        return Ok(Json(about(&state, &user).await?));
    }
    let (provider, key) = draft.provider(&state).await?;
    if provider.model.is_empty() {
        return Err(ApiError::bad_request("choose a model"));
    }
    for number in [draft.price_in, draft.price_out, draft.month_limit] {
        if number.is_some_and(|n| !n.is_finite() || !(0.0..=100_000.0).contains(&n)) {
            return Err(ApiError::bad_request(
                "prices and the limit cannot be less than nothing",
            ));
        }
    }
    if draft
        .plan
        .as_deref()
        .is_some_and(|p| !matches!(p, "free" | "paid"))
    {
        return Err(ApiError::bad_request("the plan is free or paid"));
    }
    let plan = match (&draft.plan, provider.kind) {
        (_, kind) if kind != Kind::Google => None,
        (Some(plan), _) => Some(plan.clone()),
        (None, kind) => row(&state)
            .await?
            .filter(|row| row.provider == kind.id() && row.api_key == key)
            .and_then(|row| row.plan),
    };
    let priced = draft.price_in.is_some() && draft.price_out.is_some();
    if draft.month_limit.is_some() && !priced && provider.kind != Kind::OpenRouter {
        return Err(ApiError::bad_request(
            "a limit needs the price of the model, to count with",
        ));
    }
    sqlx::query(
        "INSERT INTO ai_settings (id, provider, base_url, api_key, model, price_in, price_out,
                                  month_limit, everyone, plan, updated_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, base_url = excluded.base_url,
            api_key = excluded.api_key, model = excluded.model, price_in = excluded.price_in,
            price_out = excluded.price_out, month_limit = excluded.month_limit,
            everyone = excluded.everyone, plan = excluded.plan, updated_at = excluded.updated_at",
    )
    .bind(provider.kind.id())
    .bind(
        draft
            .base_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty() && provider.kind.needs_address()),
    )
    .bind(&key)
    .bind(&provider.model)
    .bind(draft.price_in)
    .bind(draft.price_out)
    .bind(draft.month_limit)
    .bind(draft.everyone)
    .bind(&plan)
    .bind(now_ms())
    .execute(&state.db)
    .await?;
    // Books that waited, for a limit or an answer, are tried again at once.
    sqlx::query("UPDATE ai_book SET not_before = 0, problem = NULL WHERE state = 'queued'")
        .execute(&state.db)
        .await?;
    state.ai.wake.notify_one();
    Ok(Json(about(&state, &user).await?))
}

async fn list_models(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(draft): Json<Draft>,
) -> ApiResult<Json<Value>> {
    let (provider, _) = draft.provider(&state).await?;
    let models = provider.models(state.ai.http()?).await?;
    Ok(Json(json!({ "models": models })))
}

/// Ask a model something small of the kind it will be asked, so that what
/// does not work shows here and not halfway through a book.
async fn test(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(draft): Json<Draft>,
) -> ApiResult<Json<Value>> {
    const TEXT: &str = "Old Marta Quill kept the lighthouse at Farrow Point. Every evening her grandson Tobin carried the oil up the ninety steps, and every evening she told him he was late.";
    let (provider, _) = draft.provider(&state).await?;
    if provider.model.is_empty() {
        return Err(ApiError::bad_request("choose a model"));
    }
    let price = draft.price_in.zip(draft.price_out);
    let settings = Settings {
        plan: Plan::of(provider.kind, draft.plan.as_deref(), price),
        provider,
        price,
        month_limit: None,
        everyone: false,
    };
    let began = Instant::now();
    let cast = cast::Cast::default();
    let question = Ask {
        system: cast::READER,
        prompt: cast::part_prompt("The Lamp", &cast, &[], TEXT),
        schema: Some(cast::part_schema()),
        room: 800,
    };
    let said = ask(&state, &settings, question, What::Test).await?;
    let (summary, names) = cast::read_part(&said.text, &cast, TEXT, &cast::Guard::default())
        .filter(|(summary, names)| !summary.is_empty() && !names.is_empty())
        .ok_or_else(|| {
            ApiError::Unavailable(format!(
                "{} answered, but not in a way that can be used; try another model",
                settings.provider.model
            ))
        })?;
    let names: Vec<&str> = names.iter().filter_map(|n| n.name.as_deref()).collect();
    Ok(Json(json!({
        "summary": summary,
        "names": names,
        "ms": began.elapsed().as_millis() as u64,
        "used": said.took,
    })))
}

#[derive(sqlx::FromRow)]
struct UseRow {
    day: String,
    provider: String,
    model: String,
    plan: String,
    what: String,
    #[sqlx(flatten)]
    sum: Sum,
}

fn gather<K: PartialEq>(list: &mut Vec<(K, Sum)>, key: K, sum: &Sum) {
    match list.iter_mut().find(|(k, _)| *k == key) {
        Some((_, all)) => all.add(sum),
        None => list.push((key, *sum)),
    }
}

/// How much was used, when, and what for: as Burrow counted it, and as the
/// service says, if it does.
async fn usage(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Value>> {
    let rows: Vec<UseRow> = sqlx::query_as(
        "SELECT day, provider, model, plan, what, requests, tokens_in, tokens_out, cost, worth
         FROM ai_use WHERE substr(day, 1, 7) = ? ORDER BY day",
    )
    .bind(month())
    .fetch_all(&state.db)
    .await?;
    let months: Vec<Spent> = sqlx::query_as(
        "SELECT substr(day, 1, 7) AS month, SUM(requests) AS requests, SUM(tokens_in) AS tokens_in,
                SUM(tokens_out) AS tokens_out, TOTAL(cost) AS cost, TOTAL(worth) AS worth
         FROM ai_use GROUP BY 1 ORDER BY 1 DESC LIMIT 12",
    )
    .fetch_all(&state.db)
    .await?;
    let day = today();
    let (mut now, mut all) = (Sum::default(), Sum::default());
    let (mut whats, mut models) = (Vec::new(), Vec::new());
    for row in &rows {
        all.add(&row.sum);
        if row.day == day {
            now.add(&row.sum);
        }
        gather(&mut whats, &row.what, &row.sum);
        if row.what != "before" {
            gather(
                &mut models,
                (&row.provider, &row.model, &row.plan),
                &row.sum,
            );
        }
    }
    let with = |sum: &Sum, key: Value| {
        let mut value = json!(sum);
        if let (Some(value), Value::Object(key)) = (value.as_object_mut(), key) {
            value.extend(key);
        }
        value
    };
    let account = match settings(&state).await? {
        Some(settings) => settings.provider.account(state.ai.http()?).await,
        None => None,
    };
    Ok(Json(json!({
        "today": now,
        "month": all,
        "by": whats.iter().map(|(what, sum)| with(sum, json!({ "what": what }))).collect::<Vec<_>>(),
        "models": models
            .iter()
            .map(|((provider, model, plan), sum)| {
                with(sum, json!({ "provider": provider, "model": model, "plan": plan }))
            })
            .collect::<Vec<_>>(),
        "months": months,
        "account": account,
    })))
}

// ---------------------------------------------------------------- the books

#[derive(Serialize, sqlx::FromRow)]
struct BookOut {
    edition_id: String,
    state: String,
    done: i64,
    total: i64,
    problem: Option<String>,
    model: String,
    cost: f64,
    requests: i64,
    tokens_in: i64,
    tokens_out: i64,
    /// The plan it was read on, as far as it was counted.
    plan: Option<String>,
    updated_at: i64,
}

async fn book_row(state: &AppState, edition: &str) -> sqlx::Result<Option<BookOut>> {
    sqlx::query_as(
        "SELECT edition_id, state, done, total, problem, model, cost, requests, tokens_in,
                tokens_out, plan, updated_at
         FROM ai_book WHERE edition_id = ?",
    )
    .bind(edition)
    .fetch_optional(&state.db)
    .await
}

#[derive(Serialize)]
struct Estimate {
    /// A free plan allows only so many a day.
    requests: u64,
    tokens_in: u64,
    tokens_out: u64,
    /// Dollars; missing when the price of the model is not known.
    #[serde(skip_serializing_if = "Option::is_none")]
    cost: Option<f64>,
}

#[derive(Serialize)]
struct BookAbout {
    /// How far reading ahead is; `null` when nobody asked for it.
    book: Option<BookOut>,
    #[serde(skip_serializing_if = "Option::is_none")]
    estimate: Option<Estimate>,
}

async fn book_about(state: &AppState, edition: &str) -> ApiResult<BookAbout> {
    let source = place::source(state, edition).await?;
    let book = book_row(state, &source.edition).await?;
    let estimate = match (&book, settings(state).await?) {
        (None, Some(settings)) => {
            let text = source.text.clone();
            let (requests, tokens_in, tokens_out) =
                tokio::task::spawn_blocking(move || prepare::estimate(&text))
                    .await
                    .map_err(anyhow::Error::from)?;
            let price = if settings.plan.is_charged() {
                settings.price
            } else {
                Some((0.0, 0.0))
            };
            Some(Estimate {
                requests,
                tokens_in,
                tokens_out,
                cost: price.map(|(i, o)| (tokens_in as f64 * i + tokens_out as f64 * o) / 1e6),
            })
        }
        _ => None,
    };
    Ok(BookAbout { book, estimate })
}

async fn get_book(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(edition): Path<String>,
) -> ApiResult<Json<BookAbout>> {
    Ok(Json(book_about(&state, &edition).await?))
}

/// The settings, for somebody who may use them.
async fn allowed(state: &AppState, user: &AuthUser) -> ApiResult<Settings> {
    let settings = settings(state)
        .await?
        .ok_or_else(|| ApiError::Conflict("no AI service is set up on this server".into()))?;
    if !settings.everyone && !user.is_admin {
        return Err(ApiError::Forbidden(
            "only administrators may use this here".into(),
        ));
    }
    Ok(settings)
}

async fn prepare_book(
    State(state): State<AppState>,
    user: AuthUser,
    Path(edition): Path<String>,
) -> ApiResult<Json<BookAbout>> {
    let settings = allowed(&state, &user).await?;
    let source = place::source(&state, &edition).await?;
    // One that failed goes on from where it was.
    sqlx::query(
        "INSERT INTO ai_book (edition_id, state, model, requested_by, created_at, updated_at)
         VALUES (?, 'queued', ?, ?, ?, ?)
         ON CONFLICT(edition_id) DO UPDATE SET state = 'queued', problem = NULL, not_before = 0,
            updated_at = excluded.updated_at WHERE state IN ('failed', 'queued')",
    )
    .bind(&source.edition)
    .bind(&settings.provider.model)
    .bind(&user.user_id)
    .bind(now_ms())
    .bind(now_ms())
    .execute(&state.db)
    .await?;
    state.ai.wake.notify_one();
    Ok(Json(book_about(&state, &edition).await?))
}

/// Stop reading a book ahead, and forget what was found.
async fn forget_book(
    State(state): State<AppState>,
    user: AuthUser,
    Path(edition): Path<String>,
) -> ApiResult<StatusCode> {
    let source = place::source(&state, &edition).await?;
    let asked: Option<Option<String>> =
        sqlx::query_scalar("SELECT requested_by FROM ai_book WHERE edition_id = ?")
            .bind(&source.edition)
            .fetch_optional(&state.db)
            .await?;
    let asked = asked.ok_or(ApiError::NotFound)?;
    if !user.is_admin && asked.as_deref() != Some(&user.user_id) {
        return Err(ApiError::Forbidden(
            "only an administrator, or whoever asked for it, can remove this".into(),
        ));
    }
    sqlx::query("DELETE FROM ai_book WHERE edition_id = ?")
        .bind(&source.edition)
        .execute(&state.db)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Everything found in a book, in the places of the edition asked for. It
/// tells all of it, the end too: the apps show only what lies before the
/// page somebody is on, which is why every item says where it belongs.
async fn notes(
    State(state): State<AppState>,
    _user: AuthUser,
    Path(edition): Path<String>,
) -> ApiResult<Json<Arc<Value>>> {
    let source = place::source(&state, &edition).await?;
    let book = book_row(&state, &source.edition)
        .await?
        .ok_or(ApiError::NotFound)?;
    // Prepared anew, or lined up anew, is another key.
    let key = format!(
        "{edition} {} {} {} {} {}",
        source.edition, source.version, book.done, book.state, book.updated_at
    );
    if let Some(found) = kept(&state.ai.packages, &key) {
        return Ok(Json(found));
    }
    let _packing = state.ai.packing.lock().await;
    if let Some(found) = kept(&state.ai.packages, &key) {
        return Ok(Json(found));
    }
    let parts = prepare::parts(&state, &source.edition).await?;
    let made = tokio::task::spawn_blocking(move || package(&source, &book, &parts))
        .await
        .map_err(anyhow::Error::from)?;
    let made = Arc::new(made);
    keep(&state.ai.packages, key, made.clone(), PACKAGES);
    Ok(Json(made))
}

/// Places of one file in another, from some that are known to agree.
struct Bridge {
    /// Characters from the beginning, here and there.
    known: Vec<(f64, f64)>,
    from: Vec<usize>,
    to: Arc<BookText>,
}

fn begins(book: &BookText) -> Vec<usize> {
    let mut all = 0;
    book.sections
        .iter()
        .map(|s| {
            let begin = all;
            all += s.units;
            begin
        })
        .collect()
}

impl Bridge {
    fn new(from: &BookText, to: Arc<BookText>, spots: impl Iterator<Item = Spot>) -> Self {
        let (starts, ends) = (begins(from), begins(&to));
        let far = |starts: &[usize], spot: Spot| (starts[spot.section] + spot.offset) as f64;
        let mut known = vec![(0.0, 0.0)];
        let both = Both::new(from, &to);
        for spot in spots {
            let there = place::across(&both, spot);
            let pair = (far(&starts, spot), far(&ends, there));
            // Never backwards.
            if known.last().is_some_and(|l| pair.0 > l.0 && pair.1 >= l.1) {
                known.push(pair);
            }
        }
        known.push((from.units() as f64, to.units() as f64));
        Self {
            known,
            from: starts,
            to,
        }
    }

    fn cross(&self, spot: Spot) -> Spot {
        let at = (self.from[spot.section] + spot.offset) as f64;
        let after = self
            .known
            .partition_point(|k| k.0 <= at)
            .clamp(1, self.known.len() - 1);
        let (a, b) = (self.known[after - 1], self.known[after]);
        let share = if b.0 > a.0 {
            (at - a.0) / (b.0 - a.0)
        } else {
            0.0
        };
        let there = a.1 + share.min(1.0) * (b.1 - a.1);
        self.to.spot_at(there / self.to.units().max(1) as f64)
    }
}

fn package(source: &Source, book: &BookOut, parts: &[prepare::PartRow]) -> Value {
    let cast = prepare::cast_of(parts);
    let seen = cast::seen(&source.text, &cast.all);
    let bridge = match &source.link {
        Link::Twin(own) => Some(Bridge::new(
            &source.text,
            own.clone(),
            parts.iter().map(prepare::PartRow::end),
        )),
        _ => None,
    };
    let sections: Vec<&str> = match &source.link {
        Link::Same => source
            .text
            .sections
            .iter()
            .map(|s| s.href.as_str())
            .collect(),
        Link::Twin(own) => own.sections.iter().map(|s| s.href.as_str()).collect(),
        Link::Audio(_) => Vec::new(),
    };
    // Two numbers to a place: the section and the characters into it, or for
    // an audiobook 0 and milliseconds.
    let place = |spot: Spot| -> Option<(usize, i64)> {
        match (&source.link, &bridge) {
            (Link::Audio(_), _) => source.heard(spot).map(|ms| (0, ms)),
            (_, Some(bridge)) => {
                let spot = bridge.cross(spot);
                Some((spot.section, spot.offset as i64))
            }
            _ => Some((spot.section, spot.offset as i64)),
        }
    };
    let mut last = (0, 0);
    let ends: Vec<Value> = parts
        .iter()
        .map(|part| {
            // A chapter that is not read out ends where the one before did.
            let start = place(part.start()).unwrap_or(last).max(last);
            last = place(part.end()).unwrap_or(last).max(start);
            json!({ "start": start, "end": last, "summary": part.summary })
        })
        .collect();
    let names: Vec<Value> = cast
        .all
        .iter()
        .zip(&seen)
        .map(|(name, seen)| {
            let mut value = json!(name);
            let mut places: Vec<((usize, i64), usize)> = seen
                .iter()
                .filter_map(|(section, offset, part)| {
                    let spot = Spot {
                        section: *section,
                        offset: *offset,
                    };
                    Some((place(spot)?, *part))
                })
                .collect();
            places.sort_unstable();
            places.dedup_by_key(|(place, _)| *place);
            value["seen"] = places.iter().map(|(place, _)| json!(place)).collect();
            // That "the stranger" is Tom Hale must not show before it is told.
            value["seen_from"] = places.iter().map(|(_, part)| json!(part)).collect();
            value
        })
        .collect();
    json!({
        "source": source.edition,
        "audio": matches!(source.link, Link::Audio(_)),
        "model": book.model,
        "state": book.state,
        "done": book.done,
        "total": book.total,
        "sections": sections,
        "parts": ends,
        "names": names,
    })
}

// ------------------------------------------------------------ the questions

#[derive(Deserialize)]
struct AskIn {
    kind: asking::Kind,
    /// The page the reader is on: its end, or the word pointed at.
    at: At,
    /// Where the chapter begins.
    from: Option<At>,
    /// The question, or the name pointed at.
    #[serde(default)]
    text: String,
    #[serde(default)]
    before: Vec<Turn>,
}

#[derive(Serialize)]
struct PlaceOut {
    number: usize,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    href: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    offset: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    progression: Option<f64>,
    percent: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    audio_ms: Option<i64>,
}

#[derive(Serialize)]
struct AskOut {
    answer: String,
    /// The passages the answer points to, as `[1]`.
    places: Vec<PlaceOut>,
    /// What it took; missing for an answer given before, which took nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    used: Option<Took>,
}

const NOT_YET: &str = "The pages you have read so far do not say.";

async fn ask_book(
    State(state): State<AppState>,
    user: AuthUser,
    Path(edition): Path<String>,
    Json(asked): Json<AskIn>,
) -> ApiResult<Json<AskOut>> {
    let settings = allowed(&state, &user).await?;
    let text = asked.text.trim().to_string();
    if matches!(asked.kind, asking::Kind::Who | asking::Kind::Question) && text.is_empty() {
        return Err(ApiError::bad_request("ask something"));
    }
    if text.chars().count() > 1000 || asked.before.len() > 20 {
        return Err(ApiError::TooLarge("that is too long a question".into()));
    }
    let source = place::source(&state, &edition).await?;
    let title: String = sqlx::query_scalar(
        "SELECT w.title FROM work w JOIN edition e ON e.work_id = w.id WHERE e.id = ?",
    )
    .bind(&edition)
    .fetch_one(&state.db)
    .await?;
    let parts = prepare::parts(&state, &source.edition).await?;
    let (question, guard, source) = tokio::task::spawn_blocking(move || {
        let at = source.spot(&asked.at);
        let from = asked.from.as_ref().map(|from| source.spot(from));
        let known = parts.iter().take_while(|p| p.end() <= at).count();
        // Only what lies before the page goes in: later notes are not even
        // looked at.
        let cast = prepare::cast_of(&parts[..known]);
        let known = Known {
            title: &title,
            book: &source.text,
            at,
            parts: &parts[..known],
            names: &cast.all,
        };
        let before: Vec<Turn> = asked
            .before
            .iter()
            .rev()
            .take(3)
            .rev()
            .map(|turn| Turn {
                question: turn.question.chars().take(600).collect(),
                answer: turn.answer.chars().take(1500).collect(),
            })
            .collect();
        let question = known.ask(asked.kind, from, &text, &before);
        let guard = cast::Guard::at(&source.text, at);
        (question, guard, source)
    })
    .await
    .map_err(anyhow::Error::from)?;
    let key = {
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        (&settings.provider.model, &question.prompt).hash(&mut hasher);
        hasher.finish()
    };
    let (answer, used) = match kept(&state.ai.answers, &key) {
        Some(answer) => (answer, None),
        None => {
            let asked = Ask {
                system: question.system,
                prompt: question.prompt,
                schema: None,
                room: question.room,
            };
            let said = ask(&state, &settings, asked, What::Question).await?;
            let answer = guard.clean(&said.text);
            keep(&state.ai.answers, key, answer.clone(), ANSWERS);
            (answer, Some(said.took))
        }
    };
    let (answer, cited) = asking::cited(&answer, question.passages);
    let own_place = |spot: Spot| match &source.link {
        Link::Twin(own) => (
            own.clone(),
            place::across(&Both::new(&source.text, own), spot),
        ),
        _ => (source.text.clone(), spot),
    };
    let places = cited
        .into_iter()
        .map(|passage| {
            let audio = matches!(source.link, Link::Audio(_));
            let (book, spot) = own_place(passage.spot);
            let section = &book.sections[spot.section];
            let text: String = passage.text.chars().take(160).collect();
            PlaceOut {
                number: passage.number,
                text: text.split_whitespace().collect::<Vec<_>>().join(" "),
                href: (!audio).then(|| section.href.clone()),
                offset: (!audio).then_some(spot.offset),
                progression: (!audio).then(|| spot.offset as f64 / section.units.max(1) as f64),
                percent: book.fraction(spot),
                audio_ms: source.heard(passage.spot),
            }
        })
        .collect();
    Ok(Json(AskOut {
        answer: if answer.is_empty() {
            NOT_YET.into()
        } else {
            answer
        },
        places,
        used,
    }))
}

/// The books read ahead or waiting to be, for the settings page.
async fn list_books(State(state): State<AppState>, _admin: AdminUser) -> ApiResult<Json<Value>> {
    let books: Vec<BookOut> = sqlx::query_as(
        "SELECT edition_id, state, done, total, problem, model, cost, requests, tokens_in,
                tokens_out, plan, updated_at
         FROM ai_book ORDER BY updated_at DESC LIMIT 200",
    )
    .fetch_all(&state.db)
    .await?;
    let titles: HashMap<String, (String, String)> = sqlx::query_as::<_, (String, String, String)>(
        "SELECT b.edition_id, w.id, w.title FROM ai_book b JOIN edition e ON e.id = b.edition_id
         JOIN work w ON w.id = e.work_id",
    )
    .fetch_all(&state.db)
    .await?
    .into_iter()
    .map(|(edition, work, title)| (edition, (work, title)))
    .collect();
    let books: Vec<Value> = books
        .into_iter()
        .map(|book| {
            let (work, title) = titles.get(&book.edition_id).cloned().unwrap_or_default();
            let mut value = json!(book);
            value["work_id"] = json!(work);
            value["title"] = json!(title);
            value
        })
        .collect();
    Ok(Json(json!({ "books": books })))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/ai", get(get_about).put(put_settings))
        .route("/ai/models", post(list_models))
        .route("/ai/test", post(test))
        .route("/ai/books", get(list_books))
        .route("/ai/usage", get(usage))
        .route(
            "/editions/{id}/ai",
            get(get_book).post(prepare_book).delete(forget_book),
        )
        .route("/editions/{id}/ai/notes", get(notes))
        .route("/editions/{id}/ai/ask", post(ask_book))
}

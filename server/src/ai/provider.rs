//! Talking to a language model, whoever runs it: a service on the internet
//! with a key, or a computer at home with Ollama. One question, one answer;
//! nothing is kept on either side.

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Services this server knows by name. The rest of the world speaks the
/// same language as OpenAI and goes under `custom`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Google,
    OpenRouter,
    Anthropic,
    OpenAi,
    Ollama,
    Custom,
}

impl Kind {
    pub fn parse(name: &str) -> Option<Self> {
        serde_json::from_value(Value::String(name.into())).ok()
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Google => "google",
            Self::OpenRouter => "openrouter",
            Self::Anthropic => "anthropic",
            Self::OpenAi => "openai",
            Self::Ollama => "ollama",
            Self::Custom => "custom",
        }
    }

    pub fn title(self) -> &'static str {
        match self {
            Self::Google => "Google Gemini",
            Self::OpenRouter => "OpenRouter",
            Self::Anthropic => "Anthropic Claude",
            Self::OpenAi => "OpenAI",
            Self::Ollama => "Ollama",
            Self::Custom => "your own service",
        }
    }

    /// Where it lives, unless the administrator says otherwise.
    fn address(self) -> Option<&'static str> {
        Some(match self {
            Self::Google => "https://generativelanguage.googleapis.com/v1beta/openai",
            Self::OpenRouter => "https://openrouter.ai/api/v1",
            Self::Anthropic => "https://api.anthropic.com/v1",
            Self::OpenAi => "https://api.openai.com/v1",
            Self::Ollama | Self::Custom => return None,
        })
    }

    pub fn needs_key(self) -> bool {
        !matches!(self, Self::Ollama | Self::Custom)
    }

    pub fn needs_address(self) -> bool {
        self.address().is_none()
    }

    /// Models that do this work well for little, the best choice first. Each
    /// is the beginning of a model's name.
    fn favourites(self) -> &'static [&'static str] {
        match self {
            Self::Google => &["gemini-3.1-flash-lite", "gemini-3.5-flash-lite"],
            Self::OpenRouter => &[
                "google/gemini-3.1-flash-lite",
                "anthropic/claude-haiku-5.5",
                "openai/gpt-6-luna",
            ],
            Self::Anthropic => &["claude-haiku-5-5", "claude-haiku", "claude-sonnet"],
            Self::OpenAi => &["gpt-6-luna", "gpt-5.6-luna"],
            Self::Ollama => &["gemma3:12b", "gemma3", "qwen3:8b", "qwen3", "gemma"],
            Self::Custom => &[],
        }
    }
}

/// Dollars per million tokens in and out, as the services listed them in
/// December 2026. Only a suggestion: the settings hold what is counted with.
const PRICES: [(&str, f64, f64); 12] = [
    ("gemini-3.1-flash-lite", 0.25, 1.50),
    ("gemini-3.5-flash-lite", 0.30, 2.50),
    ("gemini-2.5-flash-lite", 0.10, 0.40),
    ("gemini-3-flash-preview", 0.50, 3.00),
    ("gemini-3.6-flash", 1.50, 7.50),
    ("gemini-3.8-flash", 1.50, 7.50),
    ("claude-haiku-5-5", 0.10, 0.50),
    ("claude-haiku-4-5", 1.00, 5.00),
    ("claude-sonnet-5", 2.00, 10.00),
    ("claude-opus-5-6", 4.00, 20.00),
    ("claude-opus-5-5", 4.00, 20.00),
    ("gpt-5.6-luna", 0.20, 1.20),
];

fn listed_price(model: &str) -> Option<(f64, f64)> {
    PRICES
        .iter()
        .find(|(name, ..)| {
            // The name itself or a dated edition of it, not "-pro" or "-image".
            model.strip_prefix(name).is_some_and(|rest| {
                rest.is_empty()
                    || rest
                        .strip_prefix('-')
                        .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
            })
        })
        .map(|(_, input, output)| (*input, *output))
}

#[derive(Debug, Clone)]
pub struct Provider {
    pub kind: Kind,
    base: String,
    key: Option<String>,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub price_in: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub price_out: Option<f64>,
    pub recommended: bool,
}

pub struct Ask {
    pub system: &'static str,
    pub prompt: String,
    /// The shape of the answer, when it must be JSON.
    pub schema: Option<Value>,
    /// Room for the answer, in tokens.
    pub room: u32,
}

#[derive(Debug, Default, Clone, Copy, PartialEq)]
pub struct Used {
    pub input: u64,
    pub output: u64,
    /// What the service itself says it charged, in dollars.
    pub charged: Option<f64>,
}

#[derive(Debug)]
pub struct Answer {
    pub text: String,
    pub used: Used,
}

/// Why there is no answer.
#[derive(Debug, thiserror::Error)]
pub enum Trouble {
    /// Too many questions for now: try again after this long.
    #[error("{0}")]
    Busy(String, Duration),
    /// The same, where the service says the key is on its free plan and that
    /// plan allows no more.
    #[error("{0}")]
    FreeSpent(String, Duration),
    /// It may well work the next time.
    #[error("{0}")]
    Passing(String),
    /// It will not work until something is changed: the key, the model.
    #[error("{0}")]
    Lasting(String),
    /// The model answered, but not with anything of use. Tokens were spent.
    #[error("{0}")]
    Useless(String, Used),
}

/// What the service itself says of a key, where it can be asked. Dollars.
#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Account {
    pub used_today: f64,
    pub used_month: f64,
    /// The most this key may use, and what is left of that.
    pub limit: Option<f64>,
    pub left: Option<f64>,
    /// Requests to free models today, and how many a day are allowed.
    pub free_used: Option<u64>,
    pub free_limit: Option<u64>,
}

/// A refusal because a free plan is used up, as Google words it.
#[derive(Debug, PartialEq)]
struct FreeQuota {
    of_the_day: bool,
    allowed: Option<u64>,
}

fn free_quota(body: &Value) -> Option<FreeQuota> {
    let error = body.get(0).unwrap_or(body).get("error")?;
    let is_free = |text: &str| text.contains("FreeTier") || text.contains("free_tier");
    let violations = error["details"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|detail| detail["violations"].as_array())
        .flatten();
    // Of several, the day's is the one that matters: the minute's is soon over.
    let mut found: Option<FreeQuota> = None;
    for each in violations {
        let id = each["quotaId"].as_str().unwrap_or_default();
        if !is_free(id) && !is_free(each["quotaMetric"].as_str().unwrap_or_default()) {
            continue;
        }
        let of_the_day = id.contains("PerDay");
        if found.is_none() || of_the_day {
            found = Some(FreeQuota {
                of_the_day,
                // Tokens are counted as well, and are not what people think of.
                allowed: each["quotaValue"]
                    .as_str()
                    .and_then(|v| v.parse().ok())
                    .filter(|_| id.contains("Requests")),
            });
        }
    }
    found.or_else(|| {
        is_free(error["message"].as_str()?).then_some(FreeQuota {
            of_the_day: false,
            allowed: None,
        })
    })
}

/// How long Google asks to wait: `{"retryDelay": "28s"}` among the details.
fn retry_delay(body: &Value) -> Option<u64> {
    let error = body.get(0).unwrap_or(body).get("error")?;
    let delay = error["details"]
        .as_array()?
        .iter()
        .find_map(|d| d["retryDelay"].as_str())?;
    Some(delay.trim_end_matches('s').parse::<f64>().ok()?.ceil() as u64)
}

/// How much is asked of the service beyond the bare question. Models differ
/// in what they accept, so one that refuses is asked again more plainly.
#[derive(Clone, Copy, PartialEq)]
enum Manner {
    Full,
    Plain,
}

pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        // A model at home may first have to be loaded from disk.
        .timeout(Duration::from_secs(600))
        // A key must not travel on to wherever a redirect points.
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("burrow-server")
        .build()
}

impl Provider {
    pub fn new(
        kind: Kind,
        address: Option<&str>,
        key: Option<&str>,
        model: &str,
    ) -> Result<Self, String> {
        let given = address.map(str::trim).filter(|a| !a.is_empty());
        let base = match (given, kind.address()) {
            (Some(address), _) if kind.needs_address() => address.to_string(),
            (_, Some(known)) => known.to_string(),
            _ => return Err("give the address the service is at".into()),
        };
        let mut base = base.trim_end_matches('/').to_string();
        if !base.contains("://") {
            base = format!("http://{base}");
        }
        let url = reqwest::Url::parse(&base).map_err(|_| "that is not an address".to_string())?;
        if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none() {
            return Err("the address must begin with http:// or https://".into());
        }
        if kind == Kind::Ollama {
            // People paste either of the two addresses Ollama documents.
            for tail in ["/v1", "/api"] {
                base = base.strip_suffix(tail).unwrap_or(&base).to_string();
            }
        }
        let key = key
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .map(String::from);
        if kind.needs_key() && key.is_none() {
            return Err(format!("{} needs a key", kind.title()));
        }
        Ok(Self {
            kind,
            base,
            key,
            model: model.trim().to_string(),
        })
    }

    /// Where questions go, for telling people: `openrouter.ai`.
    pub fn host(&self) -> String {
        reqwest::Url::parse(&self.base)
            .ok()
            .and_then(|url| url.host_str().map(String::from))
            .unwrap_or_default()
    }

    fn signed(&self, request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match (&self.key, self.kind) {
            (Some(key), Kind::Anthropic) => request
                .header("x-api-key", key)
                .header("anthropic-version", "2026-10-21"),
            (Some(key), _) => request.bearer_auth(key),
            (None, _) => request,
        }
    }

    /// What went wrong, for a person to read. Never holds the key, which
    /// some services repeat in what they say.
    fn tidy(&self, message: &str) -> String {
        let mut message = message.split_whitespace().collect::<Vec<_>>().join(" ");
        if let Some(key) = &self.key {
            message = message.replace(key.as_str(), "•••");
        }
        if message.chars().count() > 300 {
            message = message.chars().take(300).collect::<String>() + "…";
        }
        message
    }

    fn unreachable(&self, error: &reqwest::Error) -> Trouble {
        Trouble::Passing(if error.is_timeout() {
            format!("{} took too long to answer", self.host())
        } else if error.is_connect() {
            format!("nothing answers at {}", self.host())
        } else {
            format!("{} broke off", self.host())
        })
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<Value, (u16, Trouble)> {
        let response = self
            .signed(request)
            .send()
            .await
            .map_err(|e| (0, self.unreachable(&e)))?;
        let status = response.status().as_u16();
        let wait = response
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()?.parse::<u64>().ok());
        let body = response
            .bytes()
            .await
            .map_err(|e| (0, self.unreachable(&e)))?;
        let value: Option<Value> = serde_json::from_slice(&body).ok();
        if (200..300).contains(&status) {
            return value.ok_or_else(|| {
                (
                    status,
                    Trouble::Lasting(format!(
                        "what is at {} is not a service of this kind",
                        self.host()
                    )),
                )
            });
        }
        // `{"error": {"message": …}}`, `[{"error": …}]` or `{"error": "…"}`.
        let said = value
            .as_ref()
            .map(|v| v.get(0).unwrap_or(v))
            .and_then(|v| v.get("error"))
            .and_then(|e| e.as_str().or_else(|| e.get("message")?.as_str()))
            .map(|m| self.tidy(m));
        let name = self.kind.title();
        let wait = wait.or_else(|| retry_delay(value.as_ref()?));
        if let (429, Some(quota)) = (status, value.as_ref().and_then(free_quota)) {
            let trouble = if quota.of_the_day {
                let allowed = quota
                    .allowed
                    .map(|n| format!(" ({n} requests a day for this model)"))
                    .unwrap_or_default();
                Trouble::FreeSpent(
                    format!("the free plan of {name} is used up for today{allowed}; it starts again at midnight in California"),
                    Duration::from_secs(3600),
                )
            } else {
                Trouble::FreeSpent(
                    format!("the free plan of {name} allows no more questions for now"),
                    Duration::from_secs(wait.unwrap_or(30).clamp(1, 3600)),
                )
            };
            return Err((status, trouble));
        }
        let trouble = match status {
            401 | 403 => Trouble::Lasting(format!(
                "{name} did not accept the key{}",
                said.map(|s| format!(": {s}")).unwrap_or_default()
            )),
            402 => Trouble::Lasting(format!(
                "there is no credit left at {name}{}",
                said.map(|s| format!(": {s}")).unwrap_or_default()
            )),
            404 => {
                Trouble::Lasting(said.unwrap_or_else(|| format!("{} was not found", self.model)))
            }
            429 => Trouble::Busy(
                format!("{name} allows no more questions for now"),
                Duration::from_secs(wait.unwrap_or(30).clamp(1, 3600)),
            ),
            529 | 500.. => Trouble::Passing(format!("{name} has trouble of its own ({status})")),
            _ => Trouble::Lasting(said.unwrap_or_else(|| format!("{name} answered {status}"))),
        };
        Err((status, trouble))
    }

    pub async fn models(&self, http: &reqwest::Client) -> Result<Vec<Model>, Trouble> {
        let path = match self.kind {
            Kind::Ollama => "/api/tags",
            Kind::Anthropic => "/models?limit=1000",
            _ => "/models",
        };
        let request = http
            .get(format!("{}{path}", self.base))
            .timeout(Duration::from_secs(20));
        let list = self.send(request).await.map_err(|(_, trouble)| trouble)?;
        let rows = list
            .get("data")
            .or_else(|| list.get("models"))
            .and_then(Value::as_array)
            .ok_or_else(|| Trouble::Lasting(format!("{} lists no models", self.host())))?;
        let text = |row: &Value, key: &str| row.get(key).and_then(Value::as_str).map(String::from);
        let mut models: Vec<Model> = rows
            .iter()
            .filter_map(|row| {
                let id = text(row, "id").or_else(|| text(row, "name"))?;
                let id = id.trim_start_matches("models/").to_string();
                if !writes(&id, row) {
                    return None;
                }
                let per_million = |key: &str| {
                    let price = row
                        .get("pricing")?
                        .get(key)?
                        .as_str()?
                        .parse::<f64>()
                        .ok()?;
                    // Some have no fixed price and say so with a minus.
                    (price >= 0.0).then_some((price * 1e6 * 1e4).round() / 1e4)
                };
                let (price_in, price_out) = match self.kind {
                    Kind::Ollama => (Some(0.0), Some(0.0)),
                    Kind::OpenRouter => (per_million("prompt"), per_million("completion")),
                    _ => listed_price(&id).unzip(),
                };
                Some(Model {
                    name: text(row, "display_name")
                        .or_else(|| text(row, "name"))
                        .map(|n| n.trim_start_matches("models/").to_string())
                        .unwrap_or_else(|| id.clone()),
                    id,
                    price_in,
                    price_out,
                    recommended: false,
                })
            })
            .collect();
        models.sort_by(|a, b| a.id.cmp(&b.id));
        let best = self.kind.favourites().iter().find_map(|wanted| {
            models
                .iter()
                .position(|m| m.id == *wanted)
                .or_else(|| models.iter().position(|m| m.id.starts_with(wanted)))
        });
        if let Some(best) = best.or(if models.len() == 1 { Some(0) } else { None }) {
            models[best].recommended = true;
        }
        Ok(models)
    }

    /// What the service says was used with this key. Only OpenRouter tells
    /// that to the key itself.
    pub async fn account(&self, http: &reqwest::Client) -> Option<Account> {
        if self.kind != Kind::OpenRouter {
            return None;
        }
        let request = http
            .get(format!("{}/key", self.base))
            .timeout(Duration::from_secs(10));
        let found = self.send(request).await.ok()?;
        read_account(&found)
    }

    fn request(&self, ask: &Ask, manner: Manner) -> (String, Value) {
        let full = manner == Manner::Full;
        let turns = json!([
            { "role": "system", "content": ask.system },
            { "role": "user", "content": ask.prompt },
        ]);
        match self.kind {
            Kind::Anthropic => {
                let mut body = json!({
                    "model": self.model,
                    // Thinking counts towards this too.
                    "max_tokens": ask.room * 3 + 4000,
                    "system": ask.system,
                    "messages": [{ "role": "user", "content": ask.prompt }],
                });
                if full {
                    let mut output = json!({ "effort": "low" });
                    if let Some(schema) = &ask.schema {
                        output["format"] = json!({ "type": "json_schema", "schema": schema });
                    }
                    body["output_config"] = output;
                }
                (format!("{}/messages", self.base), body)
            }
            Kind::Ollama => {
                let mut body = json!({
                    "model": self.model,
                    "messages": turns,
                    "stream": false,
                    // Its own default is too small for a chapter, and what does
                    // not fit is cut off without a word.
                    "options": { "num_ctx": 16384, "num_predict": ask.room, "temperature": 0.2 },
                });
                if full {
                    body["think"] = json!(false);
                    if let Some(schema) = &ask.schema {
                        body["format"] = schema.clone();
                    }
                }
                (format!("{}/api/chat", self.base), body)
            }
            _ => {
                let mut body = json!({ "model": self.model, "messages": turns });
                let room = match self.kind {
                    // Thinking counts towards this too.
                    Kind::Custom => ask.room,
                    _ => ask.room * 3 + 4000,
                };
                let limit = match self.kind {
                    Kind::OpenAi => "max_completion_tokens",
                    _ => "max_tokens",
                };
                body[limit] = json!(room);
                if self.kind == Kind::OpenRouter {
                    body["usage"] = json!({ "include": true });
                }
                if full {
                    if self.kind != Kind::Custom {
                        body["reasoning_effort"] = json!("low");
                    }
                    if let Some(schema) = &ask.schema {
                        body["response_format"] = json!({
                            "type": "json_schema",
                            "json_schema": { "name": "answer", "strict": true, "schema": schema },
                        });
                    }
                }
                (format!("{}/chat/completions", self.base), body)
            }
        }
    }

    pub async fn ask(&self, http: &reqwest::Client, ask: Ask) -> Result<Answer, Trouble> {
        let (url, body) = self.request(&ask, Manner::Full);
        let reply = match self.send(http.post(&url).json(&body)).await {
            // An older or smaller model that does not know one of the extras.
            Err((400 | 422, _)) => {
                let (url, body) = self.request(&ask, Manner::Plain);
                self.send(http.post(&url).json(&body)).await
            }
            other => other,
        }
        .map_err(|(_, trouble)| trouble)?;
        self.read(&reply)
    }

    fn read(&self, reply: &Value) -> Result<Answer, Trouble> {
        let count = |path: &str| reply.pointer(path).and_then(Value::as_u64).unwrap_or(0);
        let (text, used, ended) = match self.kind {
            Kind::Anthropic => {
                let text = reply["content"]
                    .as_array()
                    .map(|blocks| {
                        blocks
                            .iter()
                            .filter(|b| b["type"] == "text")
                            .filter_map(|b| b["text"].as_str())
                            .collect::<String>()
                    })
                    .unwrap_or_default();
                let used = Used {
                    input: count("/usage/input_tokens"),
                    output: count("/usage/output_tokens"),
                    charged: None,
                };
                (text, used, reply["stop_reason"].as_str())
            }
            Kind::Ollama => {
                let used = Used {
                    input: count("/prompt_eval_count"),
                    output: count("/eval_count"),
                    charged: None,
                };
                let text = reply["message"]["content"].as_str().unwrap_or_default();
                (text.to_string(), used, reply["done_reason"].as_str())
            }
            _ => {
                let choice = &reply["choices"][0];
                let used = Used {
                    input: count("/usage/prompt_tokens"),
                    // Google counts thinking only in the total.
                    output: count("/usage/completion_tokens").max(
                        count("/usage/total_tokens").saturating_sub(count("/usage/prompt_tokens")),
                    ),
                    charged: reply["usage"]["cost"].as_f64(),
                };
                let text = choice["message"]["content"].as_str().unwrap_or_default();
                (text.to_string(), used, choice["finish_reason"].as_str())
            }
        };
        // Some models think aloud first.
        let text = match text.rsplit_once("</think>") {
            Some((_, after)) => after.trim().to_string(),
            None => text.trim().to_string(),
        };
        let useless = |why: &str| {
            Err(Trouble::Useless(
                format!("{} {why}", self.kind.title()),
                used,
            ))
        };
        match ended {
            Some("refusal" | "content_filter") => useless("declined to answer about this passage"),
            Some("schema_enforcement_failed") => useless("did not answer in the shape asked for"),
            Some("max_tokens" | "length") => useless("did not finish its answer"),
            _ if text.is_empty() => useless("answered nothing"),
            _ => Ok(Answer { text, used }),
        }
    }
}

fn read_account(found: &Value) -> Option<Account> {
    let data = found.get("data")?;
    let free = &data["free_model_daily_requests"];
    Some(Account {
        used_today: data["usage_daily"].as_f64()?,
        used_month: data["usage_monthly"].as_f64()?,
        limit: data["limit"].as_f64(),
        left: data["limit_remaining"].as_f64(),
        free_used: free["used"].as_u64(),
        free_limit: free["limit"].as_u64(),
    })
}

/// Whether a model writes text, as far as its entry tells: the lists hold
/// models for pictures, speech and embeddings too.
fn writes(id: &str, row: &Value) -> bool {
    if let Some(gives) = row
        .pointer("/architecture/output_modalities")
        .and_then(Value::as_array)
    {
        return gives.iter().any(|m| m == "text") && !id.starts_with('~') && !id.contains(":batch");
    }
    const OTHERS: [&str; 18] = [
        "embed",
        "image",
        "imagen",
        "veo",
        "tts",
        "audio",
        "live",
        "whisper",
        "dall-e",
        "sora",
        "moderation",
        "realtime",
        "transcribe",
        "speech",
        "robotics",
        "computer-use",
        "aqa",
        "lyria",
    ];
    !OTHERS.iter().any(|other| id.contains(other))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(kind: Kind) -> Provider {
        Provider::new(kind, Some("http://box:11434/v1/"), Some("sk-secret"), "m").unwrap()
    }

    #[test]
    fn addresses() {
        assert_eq!(at(Kind::Ollama).base, "http://box:11434");
        assert_eq!(at(Kind::Custom).base, "http://box:11434/v1");
        // A known service is always at its own address, whatever was given.
        assert_eq!(at(Kind::Anthropic).host(), "api.anthropic.com");
        let bare = Provider::new(Kind::Ollama, Some("nas:11434"), None, "m").unwrap();
        assert_eq!(bare.base, "http://nas:11434");
        assert!(Provider::new(Kind::Ollama, None, None, "m").is_err());
        assert!(Provider::new(Kind::Custom, Some("file:///etc"), None, "m").is_err());
        assert!(Provider::new(Kind::OpenAi, None, Some(" "), "m").is_err());
    }

    #[test]
    fn a_key_is_never_repeated() {
        let said = at(Kind::Google).tidy("Incorrect key\n sk-secret given");
        assert_eq!(said, "Incorrect key ••• given");
    }

    #[test]
    fn answers_of_each_kind() {
        let claude = json!({
            "content": [{ "type": "thinking", "thinking": "" }, { "type": "text", "text": " Hi " }],
            "stop_reason": "end_turn", "usage": { "input_tokens": 5, "output_tokens": 2 }
        });
        let answer = at(Kind::Anthropic).read(&claude).unwrap();
        assert_eq!((answer.text.as_str(), answer.used.input), ("Hi", 5));
        let refused = json!({ "content": [], "stop_reason": "refusal", "usage": {} });
        assert!(at(Kind::Anthropic).read(&refused).is_err());
        let google = json!({
            "choices": [{ "message": { "content": "Hi" }, "finish_reason": "stop" }],
            "usage": { "prompt_tokens": 5, "completion_tokens": 2, "total_tokens": 27 }
        });
        assert_eq!(at(Kind::Google).read(&google).unwrap().used.output, 22);
        let ollama = json!({
            "message": { "content": "<think>hm</think>\nHi" }, "done_reason": "stop",
            "prompt_eval_count": 5, "eval_count": 9
        });
        assert_eq!(at(Kind::Ollama).read(&ollama).unwrap().text, "Hi");
    }

    #[test]
    fn a_free_plan_that_is_used_up_is_told_apart() {
        let said = |id: &str| {
            json!([{ "error": { "code": 429, "message": "You exceeded your current quota", "details": [
                { "violations": [
                    { "quotaId": "GenerateContentInputTokensPerModelPerMinute-FreeTier", "quotaValue": "250000" },
                    { "quotaId": id, "quotaValue": "20" },
                ] },
                { "retryDelay": "28.4s" },
            ] } }])
        };
        let day = said("GenerateRequestsPerDayPerProjectPerModel-FreeTier");
        assert_eq!(
            free_quota(&day),
            Some(FreeQuota {
                of_the_day: true,
                allowed: Some(20)
            })
        );
        assert_eq!(retry_delay(&day), Some(29));
        let minute = json!({ "error": { "message": "Quota exceeded for metric: generate_content_free_tier_requests, limit: 5" } });
        assert_eq!(free_quota(&minute).map(|q| q.of_the_day), Some(false));
        let paid = json!({ "error": { "message": "slow down", "details": [
            { "violations": [{ "quotaId": "GenerateRequestsPerMinutePerProjectPerModel-PaidTier1" }] }
        ] } });
        assert_eq!(free_quota(&paid), None);
    }

    #[test]
    fn what_openrouter_says_of_a_key() {
        let found = json!({ "data": { "usage": 3.0, "usage_daily": 0.25, "usage_monthly": 1.5, "limit": 10,
            "limit_remaining": 8.5, "free_model_daily_requests": { "used": 3, "limit": 50, "remaining": 47 } } });
        let account = read_account(&found).unwrap();
        assert_eq!((account.used_month, account.left), (1.5, Some(8.5)));
        assert_eq!((account.free_used, account.free_limit), (Some(3), Some(50)));
        let unlimited = json!({ "data": { "usage_daily": 0, "usage_monthly": 0, "limit": null } });
        assert_eq!(read_account(&unlimited), Some(Account::default()));
        assert_eq!(read_account(&json!({ "error": "no" })), None);
    }

    #[test]
    fn prices_are_of_that_very_model() {
        assert_eq!(listed_price("gemini-3.1-flash-lite"), Some((0.25, 1.5)));
        assert_eq!(listed_price("claude-sonnet-5-6"), Some((2.0, 10.0)));
        assert_eq!(listed_price("gemini-3.1-flash-lite-image"), None);
        assert_eq!(listed_price("gpt-5.6-luna-pro"), None);
    }
}

//! Fonts people bring themselves, for their own books on all their devices.
//! The files are kept in the data folder under `fonts/`.

use std::path::PathBuf;

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::StatusCode,
    response::Response,
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    auth::AuthUser,
    error::{ApiError, ApiResult},
    library::serve_file,
    new_id, now_ms, AppState,
};

const LARGEST: usize = 20 * 1_048_576;
/// A family has about four files.
const MOST: i64 = 60;

#[derive(Serialize, sqlx::FromRow)]
struct Font {
    id: String,
    family: String,
    /// 400 is regular, 700 bold.
    weight: i64,
    italic: bool,
    /// The weights a variable font covers, `200 900`.
    weights: Option<String>,
    /// `ttf`, `otf`, `woff` or `woff2`.
    format: String,
    size: i64,
    created_at: i64,
}

const COLUMNS: &str = "id, family, weight, italic, weights, format, size, created_at";

fn file_of(state: &AppState, id: &str, format: &str) -> PathBuf {
    state
        .config
        .config_dir
        .join("fonts")
        .join(format!("{id}.{format}"))
}

// ------------------------------------------------------- what a font is called

#[derive(Debug, PartialEq, Default)]
struct About {
    family: Option<String>,
    weight: Option<i64>,
    italic: Option<bool>,
    weights: Option<String>,
}

fn format_of(bytes: &[u8]) -> Option<&'static str> {
    match bytes.get(..4)? {
        [0, 1, 0, 0] | b"true" => Some("ttf"),
        b"OTTO" => Some("otf"),
        b"wOFF" => Some("woff"),
        b"wOF2" => Some("woff2"),
        _ => None,
    }
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(bytes.get(at..at + 2)?.try_into().ok()?))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(at..at + 4)?.try_into().ok()?) as usize)
}

/// One table of a TTF or OTF file.
fn table<'a>(bytes: &'a [u8], name: &[u8; 4]) -> Option<&'a [u8]> {
    let count = u16_at(bytes, 4)? as usize;
    (0..count).find_map(|i| {
        let at = 12 + i * 16;
        (bytes.get(at..at + 4)? == name).then_some(())?;
        let start = u32_at(bytes, at + 8)?;
        bytes.get(start..start.checked_add(u32_at(bytes, at + 12)?)?)
    })
}

/// What a TTF or OTF file says of itself. Anything missing or odd is left out.
fn about(bytes: &[u8]) -> About {
    let mut out = About::default();
    if let Some(names) = table(bytes, b"name") {
        // Number 16 is the family of all its weights, 1 the older kind that
        // counts "Light" as a family of its own. English first.
        let mut best = 0;
        let count = u16_at(names, 2).unwrap_or(0) as usize;
        let strings = u16_at(names, 4).unwrap_or(0) as usize;
        for i in 0..count {
            let field = |n: usize| u16_at(names, 6 + i * 12 + n * 2);
            let (Some(platform), Some(language), Some(id), Some(len), Some(at)) =
                (field(0), field(2), field(3), field(4), field(5))
            else {
                break;
            };
            let worth = match (id, platform, language) {
                (16, 3, 0x409) => 6,
                (16, 3 | 0, _) => 5,
                (1, 3, 0x409) => 4,
                (1, 3 | 0, _) => 3,
                (1, 1, 0) => 2,
                _ => continue,
            };
            let start = strings + at as usize;
            let Some(raw) = names.get(start..start + len as usize) else {
                continue;
            };
            let name: String = if platform == 1 {
                raw.iter().map(|b| *b as char).collect()
            } else {
                let units = raw
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|b| u16::from_be_bytes(*b));
                char::decode_utf16(units).filter_map(Result::ok).collect()
            };
            if worth > best && !tidy(&name).is_empty() {
                best = worth;
                out.family = Some(tidy(&name));
            }
        }
    }
    if let Some(os2) = table(bytes, b"OS/2") {
        out.weight = u16_at(os2, 4)
            .map(i64::from)
            .filter(|w| (1..=1000).contains(w));
        out.italic = u16_at(os2, 62).map(|flags| flags & 0b10_0000_0001 != 0);
    }
    if let Some(axes) = table(bytes, b"fvar") {
        let start = u16_at(axes, 4).unwrap_or(0) as usize;
        let count = u16_at(axes, 8).unwrap_or(0) as usize;
        let size = u16_at(axes, 10).unwrap_or(20) as usize;
        for i in 0..count {
            let at = start + i * size;
            if axes.get(at..at + 4) == Some(b"wght") {
                if let (Some(least), Some(most)) = (u16_at(axes, at + 4), u16_at(axes, at + 12)) {
                    if 0 < least && least < most && most <= 1000 {
                        out.weights = Some(format!("{least} {most}"));
                    }
                }
            }
        }
    }
    out
}

/// A family name fit to be put in a style sheet between quotes.
fn tidy(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .filter(|c| {
            !matches!(
                c,
                '"' | '\'' | '\\' | '<' | '>' | '{' | '}' | ';' | ',' | '&'
            )
        })
        .collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    clean
        .chars()
        .take(60)
        .collect::<String>()
        .trim()
        .to_string()
}

/// The same from a file's name, `Alegreya-BoldItalic.woff2`, for the kinds
/// that are packed.
fn about_name(file: &str) -> About {
    let base = file.rsplit(['/', '\\']).next().unwrap_or(file);
    let base = base.rsplit_once('.').map_or(base, |(name, _)| name);
    // The longer names first: "extrabold" has "bold" in it.
    const WEIGHTS: [(&str, i64); 15] = [
        ("extralight", 200),
        ("ultralight", 200),
        ("semibold", 600),
        ("demibold", 600),
        ("extrabold", 800),
        ("ultrabold", 800),
        ("hairline", 100),
        ("thin", 100),
        ("light", 300),
        ("regular", 400),
        ("medium", 500),
        ("black", 900),
        ("heavy", 900),
        ("bold", 700),
        ("book", 400),
    ];
    let (name, style) = match base.split_once(['-', '_', '[']) {
        Some((name, style)) if !name.trim().is_empty() => (name, style.to_lowercase()),
        _ => {
            // "Alegreya Bold Italic": the words of style at the end.
            let plain = |word: &str| {
                let word = word.to_lowercase();
                word == "italic" || word == "oblique" || WEIGHTS.iter().any(|(w, _)| *w == word)
            };
            let mut at = base.len();
            while let Some(space) = base[..at].trim_end().rfind(' ') {
                if !plain(base[space..at].trim()) {
                    break;
                }
                at = space;
            }
            (&base[..at], base[at..].to_lowercase())
        }
    };
    // "OpenSans" is written "Open Sans".
    let mut family = String::new();
    let mut before = ' ';
    for c in name.chars() {
        if c.is_uppercase() && before.is_lowercase() {
            family.push(' ');
        }
        family.push(c);
        before = c;
    }
    About {
        family: Some(tidy(&family)).filter(|n| !n.is_empty()),
        weight: WEIGHTS
            .iter()
            .find(|(word, _)| style.contains(word))
            .map(|(_, weight)| *weight),
        italic: Some(style.contains("italic") || style.contains("oblique")),
        // As Google Fonts names its variable fonts: `Literata[opsz,wght]`.
        weights: style.contains("wght").then(|| "100 900".into()),
    }
}

// ----------------------------------------------------------------- the API

async fn list(State(state): State<AppState>, user: AuthUser) -> ApiResult<Json<serde_json::Value>> {
    let fonts: Vec<Font> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM font WHERE user_id = ? ORDER BY family COLLATE NOCASE, italic, weight, id"
    )))
    .bind(&user.user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(Json(serde_json::json!({ "fonts": fonts })))
}

#[derive(Deserialize)]
struct AddQuery {
    /// The file's name; what a packed font is called is taken from it.
    name: Option<String>,
}

/// Adds the font in the request's body. The same file again changes nothing.
async fn add(
    State(state): State<AppState>,
    user: AuthUser,
    Query(q): Query<AddQuery>,
    bytes: Bytes,
) -> ApiResult<(StatusCode, Json<Font>)> {
    let Some(format) = format_of(&bytes) else {
        return Err(ApiError::bad_request(
            "this is not a font file (TTF, OTF, WOFF or WOFF2)",
        ));
    };
    let sha256 = hex::encode(Sha256::digest(&bytes));
    let known: Option<Font> = sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM font WHERE user_id = ? AND sha256 = ?"
    )))
    .bind(&user.user_id)
    .bind(&sha256)
    .fetch_optional(&state.db)
    .await?;
    if let Some(font) = known {
        // Back again if the file was lost, as after restoring a backup.
        write(&state, &font.id, &font.format, bytes).await?;
        return Ok((StatusCode::OK, Json(font)));
    }
    let (have,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM font WHERE user_id = ?")
        .bind(&user.user_id)
        .fetch_one(&state.db)
        .await?;
    if have >= MOST {
        return Err(ApiError::bad_request(format!(
            "there are {MOST} fonts already; remove one first"
        )));
    }
    let says = about(&bytes);
    let named = about_name(q.name.as_deref().unwrap_or("My font"));
    let font = Font {
        id: new_id(),
        family: says
            .family
            .or(named.family)
            .unwrap_or_else(|| "My font".into()),
        weight: says.weight.or(named.weight).unwrap_or(400),
        italic: says.italic.or(named.italic).unwrap_or(false),
        weights: says
            .weights
            .or(named.weights.filter(|_| format.starts_with('w'))),
        format: format.into(),
        size: bytes.len() as i64,
        created_at: now_ms(),
    };
    write(&state, &font.id, format, bytes).await?;
    sqlx::query(
        "INSERT INTO font (id, user_id, family, weight, italic, weights, format, size, sha256, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, sha256) DO NOTHING",
    )
    .bind(&font.id)
    .bind(&user.user_id)
    .bind(&font.family)
    .bind(font.weight)
    .bind(font.italic)
    .bind(&font.weights)
    .bind(&font.format)
    .bind(font.size)
    .bind(&sha256)
    .bind(font.created_at)
    .execute(&state.db)
    .await?;
    Ok((StatusCode::CREATED, Json(font)))
}

async fn write(state: &AppState, id: &str, format: &str, bytes: Bytes) -> ApiResult<()> {
    let path = file_of(state, id, format);
    let put = async {
        if let Some(dir) = path.parent() {
            tokio::fs::create_dir_all(dir).await?;
        }
        let half = path.with_extension("part");
        tokio::fs::write(&half, &bytes).await?;
        tokio::fs::rename(&half, &path).await
    };
    put.await
        .map_err(|e| ApiError::Internal(anyhow::anyhow!("writing the font: {e}")))
}

/// Where somebody's fonts are kept, to be removed with their account.
pub(crate) async fn files_of(state: &AppState, user: &str) -> sqlx::Result<Vec<PathBuf>> {
    let fonts: Vec<(String, String)> =
        sqlx::query_as("SELECT id, format FROM font WHERE user_id = ?")
            .bind(user)
            .fetch_all(&state.db)
            .await?;
    Ok(fonts
        .iter()
        .map(|(id, format)| file_of(state, id, format))
        .collect())
}

async fn mine(state: &AppState, user: &AuthUser, id: &str) -> ApiResult<Font> {
    sqlx::query_as(sqlx::AssertSqlSafe(format!(
        "SELECT {COLUMNS} FROM font WHERE id = ? AND user_id = ?"
    )))
    .bind(id)
    .bind(&user.user_id)
    .fetch_optional(&state.db)
    .await?
    .ok_or(ApiError::NotFound)
}

async fn file(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
    request: Request,
) -> ApiResult<Response> {
    let font = mine(&state, &user, &id).await?;
    let mime = format!("font/{}", font.format);
    serve_file(&file_of(&state, &font.id, &font.format), &mime, request).await
}

async fn remove(
    State(state): State<AppState>,
    user: AuthUser,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    let font = mine(&state, &user, &id).await?;
    sqlx::query("DELETE FROM font WHERE id = ?")
        .bind(&font.id)
        .execute(&state.db)
        .await?;
    let _ = tokio::fs::remove_file(file_of(&state, &font.id, &font.format)).await;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/fonts",
            get(list).post(add).layer(DefaultBodyLimit::max(LARGEST)),
        )
        .route("/fonts/{id}", get(file).delete(remove))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_packed_font_is_named_by_its_file() {
        let of = |name: &str| {
            let a = about_name(name);
            (a.family.unwrap(), a.weight, a.italic.unwrap())
        };
        assert_eq!(
            of("OpenSans-ExtraBoldItalic.woff2"),
            ("Open Sans".into(), Some(800), true)
        );
        assert_eq!(of("Blackadder.woff"), ("Blackadder".into(), None, false));
        assert_eq!(
            of("Alegreya Sans Bold Italic.woff2"),
            ("Alegreya Sans".into(), Some(700), true)
        );
        assert_eq!(
            about_name("Literata[opsz,wght].woff2").weights.as_deref(),
            Some("100 900")
        );
        assert_eq!(
            of("C:\\fonts\\EB Garamond_Medium.woff2"),
            ("EB Garamond".into(), Some(500), false)
        );
        assert_eq!(of("-.woff2").0, "-");
    }

    #[test]
    fn family_names_are_safe_in_a_style_sheet() {
        assert_eq!(tidy("My \"Font\";}\n </style>"), "My Font /style");
        assert_eq!(tidy(&"x".repeat(100)).len(), 60);
    }

    #[test]
    fn broken_files_say_nothing() {
        assert_eq!(format_of(b"%PDF"), None);
        assert_eq!(format_of(b"wO"), None);
        assert_eq!(about(b"OTTO"), About::default());
        let mut bytes =
            b"OTTO\0\x01\0\0\0\0\0\0name\0\0\0\0\xff\xff\xff\xff\xff\xff\xff\xff".to_vec();
        assert_eq!(about(&bytes), About::default());
        bytes.truncate(20);
        assert_eq!(about(&bytes), About::default());
    }
}

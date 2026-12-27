//! Ebooks and audiobooks that are probably the same book.
//!
//! A scan joins the pairs nothing is in doubt about
//! (`scanner::pair_across_library`). This is for the rest: an audiobook that
//! names no author, a title with the series in front, a different subtitle.
//! An administrator sees the likely ones and says yes (which joins them, with
//! `POST /api/works/{id}/merge`) or no (which is remembered).

use std::collections::{HashMap, HashSet};

use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};

use crate::{
    auth::AdminUser,
    error::{ApiError, ApiResult},
    library::{works_by_ids, WorkOut},
    scanner::naming,
    AppState,
};

/// The most ebooks suggested for one audiobook.
const PER_AUDIOBOOK: usize = 3;
/// The most suggestions in one answer.
const MOST: usize = 200;

/// A title taken apart for comparing.
#[derive(Debug, Default)]
struct Title {
    main: Vec<String>,
    sub: Vec<String>,
    /// Numbers in the title: a volume, or part of the name ("Catch-22").
    numbers: HashSet<String>,
}

/// Words that say what sort of file it is, not which book.
const NOISE: [&str; 21] = [
    "the",
    "a",
    "an",
    "and",
    "of",
    "or",
    "by",
    "unabridged",
    "abridged",
    "audiobook",
    "audio",
    "ebook",
    "epub",
    "pdf",
    "book",
    "volume",
    "vol",
    "part",
    "novel",
    "edition",
    "retail",
];

/// Lower case, without the accents common in Latin scripts: "Misérables"
/// and "Miserables" are one word.
fn plain(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.to_lowercase().chars() {
        match c {
            'à'..='å' | 'ā' | 'ă' | 'ą' => out.push('a'),
            'ç' | 'ć' | 'č' => out.push('c'),
            'è'..='ë' | 'ē' | 'ė' | 'ę' | 'ě' => out.push('e'),
            'ì'..='ï' | 'ī' | 'ı' => out.push('i'),
            'ñ' | 'ń' | 'ň' => out.push('n'),
            'ò'..='ö' | 'ø' | 'ō' | 'ő' => out.push('o'),
            'ù'..='ü' | 'ū' | 'ů' | 'ű' => out.push('u'),
            'ý' | 'ÿ' => out.push('y'),
            'š' | 'ś' => out.push('s'),
            'ž' | 'ź' | 'ż' => out.push('z'),
            'ł' => out.push('l'),
            'æ' => out.push_str("ae"),
            'œ' => out.push_str("oe"),
            'ß' => out.push_str("ss"),
            // Dropped, so that "Philosopher's" and "Philosophers" agree.
            '\'' | '\u{2019}' => {}
            c => out.push(c),
        }
    }
    out
}

fn words(text: &str) -> Vec<String> {
    plain(text)
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// `known` are the names of authors and series on either side: files are
/// often called "Author - Series 2 - Title", and those say nothing about
/// which of an author's books it is.
fn take_apart(title: &str, known: &HashSet<String>) -> Title {
    let (main, sub) = naming::split_title(title);
    let mut numbers = HashSet::new();
    let mut keep = |text: &str, known: &HashSet<String>| -> Vec<String> {
        let mut kept = Vec::new();
        for word in words(text) {
            if word.chars().all(|c| c.is_ascii_digit()) {
                let number = word.trim_start_matches('0');
                numbers.insert(number.to_string());
            } else if !NOISE.contains(&word.as_str())
                && !known.contains(&word)
                && !kept.contains(&word)
            {
                kept.push(word);
            }
        }
        kept
    };
    let mut out = Title {
        main: keep(&main, known),
        sub: keep(&sub, known),
        numbers: HashSet::new(),
    };
    if out.main.is_empty() && out.sub.is_empty() {
        // Nothing left: the book is named after its series, or is a number.
        let none = HashSet::new();
        out.main = keep(&main, &none);
        out.sub = keep(&sub, &none);
        if out.main.is_empty() {
            out.main = words(title);
        }
    }
    out.numbers = numbers;
    out
}

/// One letter apart, for words long enough that this is a spelling.
fn alike(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    let (short, long) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    if short.len() < 5 || long.len() - short.len() > 1 {
        return false;
    }
    let same_start = short.iter().zip(&long).take_while(|(x, y)| x == y).count();
    let rest = short.len() - same_start;
    if short.len() == long.len() {
        short[same_start + 1..] == long[same_start + 1..]
    } else {
        short[short.len() - rest..] == long[long.len() - rest..]
    }
}

/// How much of two sets of words is shared, 0 to 1, long words counting more.
fn shared(a: &[&String], b: &[&String]) -> f64 {
    let weight = |list: &[&String]| list.iter().map(|w| w.chars().count()).sum::<usize>() as f64;
    let all = weight(a) + weight(b);
    if all == 0.0 {
        return 0.0;
    }
    let hit = |from: &[&String], to: &[&String]| -> f64 {
        from.iter()
            .filter(|w| to.iter().any(|x| alike(w, x)))
            .map(|w| w.chars().count())
            .sum::<usize>() as f64
    };
    (hit(a, b) + hit(b, a)) / all
}

fn titles_agree(a: &Title, b: &Title) -> f64 {
    let main_a: Vec<&String> = a.main.iter().collect();
    let main_b: Vec<&String> = b.main.iter().collect();
    let sub_a: Vec<&String> = a.sub.iter().collect();
    let sub_b: Vec<&String> = b.sub.iter().collect();
    let full_a: Vec<&String> = a.main.iter().chain(&a.sub).collect();
    let full_b: Vec<&String> = b.main.iter().chain(&b.sub).collect();
    // Two different subtitles under one main title are often two volumes.
    let main = shared(&main_a, &main_b);
    let main = if !sub_a.is_empty() && !sub_b.is_empty() && shared(&sub_a, &sub_b) < 0.5 {
        main * 0.8
    } else {
        main
    };
    [
        main,
        shared(&full_a, &full_b),
        // "Mistborn: The Final Empire" and "The Final Empire".
        shared(&sub_a, &main_b) * 0.95,
        shared(&main_a, &sub_b) * 0.95,
        shared(&full_a, &main_b),
        shared(&main_a, &full_b),
    ]
    .into_iter()
    .fold(0.0, f64::max)
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Authors {
    Same,
    /// The same surname, with first names that do not settle it.
    Surname,
    /// At least one side names nobody.
    Unknown,
    Different,
}

fn authors_agree(a: &[String], b: &[String]) -> Authors {
    let named = |list: &[String]| -> Vec<String> {
        list.iter()
            .map(|n| plain(n))
            .filter(|n| !["", "unknown", "unknown author", "various"].contains(&n.trim()))
            .collect()
    };
    let (a, b) = (named(a), named(b));
    if a.is_empty() || b.is_empty() {
        return Authors::Unknown;
    }
    let any = |same: &dyn Fn(&str, &str) -> bool| a.iter().any(|x| b.iter().any(|y| same(x, y)));
    if any(&naming::same_person) {
        return Authors::Same;
    }
    let surname = |name: &str| words(&naming::normalise_person(name)).pop();
    if any(&|x, y| surname(x).is_some() && surname(x) == surname(y)) {
        return Authors::Surname;
    }
    Authors::Different
}

/// One book as this module sees it.
#[derive(Debug, Clone, Default)]
struct Side {
    id: String,
    title: String,
    authors: Vec<String>,
    series: Option<String>,
    series_index: Option<f64>,
    editions: Vec<String>,
}

/// How sure, from 0 to 1, and why, in words for a person. `None` when it is
/// not worth asking about.
fn compare(ebook: &Side, audio: &Side) -> Option<(f64, &'static str)> {
    let known: HashSet<String> = [ebook, audio]
        .iter()
        .flat_map(|s| s.authors.iter().chain(&s.series))
        .flat_map(|name| words(name))
        .collect();
    let (a, b) = (
        take_apart(&ebook.title, &known),
        take_apart(&audio.title, &known),
    );
    // Two volumes of one series are not one book.
    let volume = |side: &Side, title: &Title| -> Option<f64> {
        side.series_index.or_else(|| {
            let mut all = title.numbers.iter();
            match (all.next(), all.next()) {
                (Some(only), None) => only.parse().ok(),
                _ => None,
            }
        })
    };
    if let (Some(x), Some(y)) = (volume(ebook, &a), volume(audio, &b)) {
        if x != y {
            return None;
        }
    }
    let title = titles_agree(&a, &b);
    let authors = authors_agree(&ebook.authors, &audio.authors);
    let exact = title > 0.98;
    let long_enough = a.main.len() + a.sub.len() >= 2;
    Some(match authors {
        Authors::Same if exact => (0.95, "The same title by the same author"),
        Authors::Same if title >= 0.6 => (0.5 + title * 0.4, "A similar title by the same author"),
        Authors::Unknown if exact => (0.8, "The same title, and one of the two names no author"),
        Authors::Unknown if title >= 0.85 => (
            title * 0.7,
            "A similar title, and one of the two names no author",
        ),
        Authors::Surname if exact => (0.75, "The same title, and authors with the same surname"),
        // An audiobook filed under its narrator, say.
        Authors::Different if exact && long_enough => {
            (0.45, "The same title, but a different author is named")
        }
        _ => return None,
    })
}

/// Every pair worth asking about, the surest first.
fn suggest(
    ebooks: &[Side],
    audiobooks: &[Side],
    refused: &HashSet<(String, String)>,
) -> Vec<(usize, usize, f64, &'static str)> {
    // Only books that share the start of a word are compared, so that a
    // library of thousands is looked through in a moment.
    let starts = |side: &Side| -> HashSet<String> {
        words(&side.title)
            .into_iter()
            .filter(|w| !NOISE.contains(&w.as_str()))
            .map(|w| w.chars().take(3).collect())
            .collect()
    };
    let mut index: HashMap<String, Vec<usize>> = HashMap::new();
    for (i, ebook) in ebooks.iter().enumerate() {
        for start in starts(ebook) {
            index.entry(start).or_default().push(i);
        }
    }
    let mut found = Vec::new();
    for (j, audio) in audiobooks.iter().enumerate() {
        let near: HashSet<usize> = starts(audio)
            .iter()
            .filter_map(|start| index.get(start))
            .flatten()
            .copied()
            .collect();
        let mut mine: Vec<(usize, usize, f64, &'static str)> = near
            .into_iter()
            .filter(|&i| {
                !ebooks[i].editions.iter().any(|e| {
                    audio
                        .editions
                        .iter()
                        .any(|a| refused.contains(&(e.clone(), a.clone())))
                })
            })
            .filter_map(|i| compare(&ebooks[i], audio).map(|(sure, why)| (i, j, sure, why)))
            .collect();
        mine.sort_by(|x, y| y.2.total_cmp(&x.2).then(x.0.cmp(&y.0)));
        // A clear winner stands alone.
        let best = mine.first().map_or(0.0, |m| m.2);
        mine.retain(|m| m.2 >= best - 0.25);
        mine.truncate(PER_AUDIOBOOK);
        found.extend(mine);
    }
    found.sort_by(|x, y| y.2.total_cmp(&x.2).then((x.1, x.0).cmp(&(y.1, y.0))));
    found.truncate(MOST);
    found
}

/// The pairs somebody said no to, as (ebook edition, audiobook edition).
pub(crate) async fn refused(
    db: impl sqlx::SqliteExecutor<'_>,
) -> sqlx::Result<HashSet<(String, String)>> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT ebook_edition_id, audio_edition_id FROM not_a_pair")
            .fetch_all(db)
            .await?;
    Ok(rows.into_iter().collect())
}

/// Remember that the ebooks of one work and the audiobooks of another (or of
/// the same one, about to be split) are different books.
pub(crate) async fn refuse(
    db: impl sqlx::SqliteExecutor<'_>,
    ebooks: &[String],
    audiobooks: &[String],
    now: i64,
) -> sqlx::Result<()> {
    sqlx::query(
        "INSERT OR IGNORE INTO not_a_pair (ebook_edition_id, audio_edition_id, created_at)
         SELECT e.value, a.value, ? FROM json_each(?) e, json_each(?) a",
    )
    .bind(now)
    .bind(serde_json::to_string(ebooks).unwrap_or_else(|_| "[]".into()))
    .bind(serde_json::to_string(audiobooks).unwrap_or_else(|_| "[]".into()))
    .execute(db)
    .await?;
    Ok(())
}

/// Somebody joined these after all: forget any earlier no.
pub(crate) async fn forget_refusals(
    db: impl sqlx::SqliteExecutor<'_>,
    work_id: &str,
) -> sqlx::Result<()> {
    sqlx::query(
        "DELETE FROM not_a_pair
         WHERE ebook_edition_id IN (SELECT id FROM edition WHERE work_id = ?1)
           AND audio_edition_id IN (SELECT id FROM edition WHERE work_id = ?1)",
    )
    .bind(work_id)
    .execute(db)
    .await?;
    Ok(())
}

#[derive(Serialize)]
struct Suggestion {
    ebook: WorkOut,
    /// The other form: an audiobook, or a PDF of the same book.
    audiobook: WorkOut,
    /// `audio` or `pdf`.
    form: &'static str,
    /// 0 to 1.
    confidence: f64,
    /// A sentence for a person.
    reason: &'static str,
}

#[derive(Serialize)]
struct Suggestions {
    suggestions: Vec<Suggestion>,
}

#[derive(Deserialize)]
struct SuggestionsQuery {
    /// `all` to be told of EPUBs and PDFs as well. Apps from before this was
    /// asked would call the PDF an audiobook.
    forms: Option<String>,
}

/// Ebooks and audiobooks in separate works that are probably one book
/// (administrators), the surest first.
async fn suggestions(
    State(state): State<AppState>,
    _admin: AdminUser,
    Query(asked): Query<SuggestionsQuery>,
) -> ApiResult<Json<Suggestions>> {
    type Row = (
        String,
        String,
        String,
        Option<String>,
        Option<f64>,
        i64,
        i64,
        i64,
        String,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT w.id, w.title, w.authors, w.series, w.series_index,
                SUM(e.kind = 'epub'), SUM(e.kind = 'pdf'), SUM(e.kind = 'audio'),
                json_group_array(e.id)
         FROM work w JOIN edition e ON e.work_id = w.id
         WHERE e.missing_since IS NULL
         GROUP BY w.id ORDER BY w.sort_title, w.id",
    )
    .fetch_all(&state.db)
    .await?;
    let (mut ebooks, mut audiobooks) = (Vec::new(), Vec::new());
    let (mut epubs, mut pdfs) = (Vec::new(), Vec::new());
    for (id, title, authors, series, series_index, epub, pdf, audio, editions) in rows {
        let side = Side {
            id,
            title,
            authors: serde_json::from_str(&authors).unwrap_or_default(),
            series,
            series_index,
            editions: serde_json::from_str(&editions).unwrap_or_default(),
        };
        match (epub > 0, pdf > 0) {
            (true, false) => epubs.push(side.clone()),
            (false, true) => pdfs.push(side.clone()),
            _ => {}
        }
        match (epub + pdf > 0, audio > 0) {
            (true, false) => ebooks.push(side),
            (false, true) => audiobooks.push(side),
            _ => {}
        }
    }
    let refused = refused(&state.db).await?;
    let named = |a: &[Side], b: &[Side], form: &'static str| -> Vec<_> {
        suggest(a, b, &refused)
            .into_iter()
            .map(|(i, j, sure, why)| (a[i].id.clone(), b[j].id.clone(), form, sure, why))
            .collect()
    };
    let mut found = named(&ebooks, &audiobooks, "audio");
    if asked.forms.as_deref() == Some("all") {
        found.extend(named(&epubs, &pdfs, "pdf"));
        found.sort_by(|x, y| y.3.total_cmp(&x.3));
    }
    let mut out = Vec::with_capacity(found.len());
    let ids: Vec<String> = found
        .iter()
        .flat_map(|(a, b, ..)| [a.clone(), b.clone()])
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let works: HashMap<String, WorkOut> = works_by_ids(&state, &ids)
        .await?
        .into_iter()
        .map(|w| (w.id.clone(), w))
        .collect();
    for (ebook, other, form, confidence, reason) in found {
        // Gone in between: a scan may be running.
        let (Some(ebook), Some(audiobook)) = (works.get(&ebook), works.get(&other)) else {
            continue;
        };
        out.push(Suggestion {
            ebook: ebook.clone(),
            audiobook: audiobook.clone(),
            form,
            confidence: (confidence * 100.0).round() / 100.0,
            reason,
        });
    }
    Ok(Json(Suggestions { suggestions: out }))
}

#[derive(Deserialize)]
struct RefuseIn {
    ebook_work_id: String,
    audiobook_work_id: String,
}

/// "No, these are different books" (administrators): the two are not
/// suggested again, and no scan joins them. Joining them by hand still works.
async fn refuse_pair(
    State(state): State<AppState>,
    _admin: AdminUser,
    Json(body): Json<RefuseIn>,
) -> ApiResult<StatusCode> {
    let editions = |work_id: String, audio: bool| {
        let db = state.db.clone();
        async move {
            let rows: Vec<(String,)> =
                sqlx::query_as("SELECT id FROM edition WHERE work_id = ? AND (kind = 'audio') = ?")
                    .bind(work_id)
                    .bind(audio)
                    .fetch_all(&db)
                    .await?;
            Ok::<_, sqlx::Error>(rows.into_iter().map(|r| r.0).collect::<Vec<_>>())
        }
    };
    let ebooks = editions(body.ebook_work_id, false).await?;
    let mut audiobooks = editions(body.audiobook_work_id.clone(), true).await?;
    if audiobooks.is_empty() {
        // An EPUB and a PDF of it: the PDF takes the audiobook's place.
        audiobooks = editions(body.audiobook_work_id, false).await?;
    }
    if ebooks.is_empty() || audiobooks.is_empty() {
        return Err(ApiError::bad_request(
            "ebook_work_id must be a book and audiobook_work_id an audiobook",
        ));
    }
    refuse(&state.db, &ebooks, &audiobooks, crate::now_ms()).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/pairs/suggestions", get(suggestions))
        .route("/pairs/refuse", post(refuse_pair))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn side(title: &str, author: &str) -> Side {
        Side {
            id: title.into(),
            title: title.into(),
            authors: if author.is_empty() {
                vec![]
            } else {
                vec![author.into()]
            },
            editions: vec![format!("{title}/{author}")],
            ..Side::default()
        }
    }

    fn sure(a: (&str, &str), b: (&str, &str)) -> f64 {
        compare(&side(a.0, a.1), &side(b.0, b.1)).map_or(0.0, |(sure, _)| sure)
    }

    #[test]
    fn likely_pairs_are_found() {
        let cases = [
            // No author on the audiobook, or the author in its title.
            (("Dune", "Frank Herbert"), ("Dune (Unabridged)", "")),
            (("Dune", "Frank Herbert"), ("Frank Herbert - Dune", "")),
            (
                ("Dune", "Frank Herbert"),
                ("Frank Herbert - 01 - Dune", "Frank Herbert"),
            ),
            // The series in front.
            (
                ("Mistborn: The Final Empire", "Brandon Sanderson"),
                ("The Final Empire", "Brandon Sanderson"),
            ),
            (
                ("The Final Empire", "Brandon Sanderson"),
                ("Mistborn 1 - The Final Empire", "Brandon Sanderson"),
            ),
            // Spelling, accents and apostrophes.
            (
                ("Les Misérables", "Victor Hugo"),
                ("Les Miserables", "Victor Hugo"),
            ),
            (
                ("Harry Potter and the Philosopher's Stone", "J.K. Rowling"),
                (
                    "Harry Potter and the Philosophers Stone, Book 1",
                    "J. K. Rowling",
                ),
            ),
            // The British and the American title.
            (
                ("Harry Potter and the Philosopher's Stone", "J.K. Rowling"),
                ("Harry Potter and the Sorcerer's Stone", "J.K. Rowling"),
            ),
            // Filed under its narrator.
            (
                ("Pride and Prejudice", "Jane Austen"),
                ("Pride and Prejudice", "Rosamund Pike"),
            ),
            (("1984", "George Orwell"), ("1984", "")),
        ];
        for (a, b) in cases {
            assert!(sure(a, b) >= 0.45, "{a:?} and {b:?}: {}", sure(a, b));
        }
    }

    #[test]
    fn different_books_are_not_suggested() {
        let cases = [
            (("Dune", "Frank Herbert"), ("Dune Messiah", "Frank Herbert")),
            (
                ("Harry Potter and the Chamber of Secrets", "J.K. Rowling"),
                ("Harry Potter and the Prisoner of Azkaban", "J.K. Rowling"),
            ),
            (
                ("Persuasion", "Jane Austen"),
                ("Persuasion", "Robert Cialdini"),
            ),
            (
                ("Foundation 1", "Isaac Asimov"),
                ("Foundation 2", "Isaac Asimov"),
            ),
            (("Emma", "Jane Austen"), ("Persuasion", "Jane Austen")),
            (("1984", "George Orwell"), ("Animal Farm", "George Orwell")),
            (("The Stand", ""), ("The Shining", "")),
        ];
        for (a, b) in cases {
            assert_eq!(sure(a, b), 0.0, "{a:?} and {b:?}");
        }
    }

    #[test]
    fn volumes_are_told_apart_by_their_number() {
        let volume = |title: &str, index: f64| Side {
            series: Some("The Expanse".into()),
            series_index: Some(index),
            ..side(title, "James S. A. Corey")
        };
        assert!(compare(&volume("The Expanse", 1.0), &volume("The Expanse", 1.0)).is_some());
        assert!(compare(&volume("The Expanse", 1.0), &volume("The Expanse", 2.0)).is_none());
    }

    #[test]
    fn a_clear_winner_stands_alone_and_a_no_is_kept() {
        let ebooks = [
            side("Pride and Prejudice", "Jane Austen"),
            side("Pride and Prejudice", "Seth Grahame-Smith"),
        ];
        let audio = [side("Pride and Prejudice", "Austen, Jane")];
        let found = suggest(&ebooks, &audio, &HashSet::new());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, 0);
        let no = HashSet::from([(ebooks[0].editions[0].clone(), audio[0].editions[0].clone())]);
        assert!(suggest(&ebooks, &audio, &no).iter().all(|m| m.0 != 0));
    }

    #[test]
    fn a_large_library_is_quick() {
        let books: Vec<Side> = (0..5000)
            .map(|i| {
                side(
                    &format!("The {} of {}", spelled(i), spelled(i * 7)),
                    "A Writer",
                )
            })
            .collect();
        let audio: Vec<Side> = books.iter().take(1000).cloned().collect();
        let start = std::time::Instant::now();
        assert!(!suggest(&books, &audio, &HashSet::new()).is_empty());
        assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
    }

    /// A different made-up word for every number.
    fn spelled(mut n: usize) -> String {
        let mut out = String::new();
        for _ in 0..4 {
            out.push(b"bdfgklmnprstvz"[n % 14] as char);
            n /= 14;
            out.push(b"aeiou"[n % 5] as char);
        }
        out
    }
}

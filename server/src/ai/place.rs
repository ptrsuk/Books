//! Which text a question is about, and where in it the reader is: the
//! edition's own text, that of its twin (the EPUB beside a PDF), or the
//! book an audiobook is lined up with.

use std::sync::Arc;

use serde::Deserialize;

use crate::{
    align,
    booktext::{self, BookText, Both, Spot},
    error::{ApiError, ApiResult},
    AppState,
};

/// A place as a reading app knows it.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct At {
    pub href: Option<String>,
    /// Characters into the chapter; or how far through it, from 0 to 1.
    pub offset: Option<usize>,
    pub progression: Option<f64>,
    /// How far through the whole book, when nothing better is known.
    pub percent: Option<f64>,
    pub audio_ms: Option<i64>,
}

pub enum Link {
    Same,
    /// The text asked from, when the notes belong to another file.
    Twin(Arc<BookText>),
    Audio(Box<align::Map>),
}

pub struct Source {
    /// The edition whose text is used, and which notes are kept under.
    pub edition: String,
    pub text: Arc<BookText>,
    pub link: Link,
    /// When the lining up it goes by was made; 0 without one.
    pub version: i64,
}

fn spot_in(text: &BookText, at: &At) -> Spot {
    let section = at.href.as_deref().and_then(|href| text.section(href));
    match section {
        Some(section) => {
            let units = text.sections[section].units;
            let through = at.progression.unwrap_or(0.0).clamp(0.0, 1.0);
            Spot {
                section,
                offset: at
                    .offset
                    .unwrap_or((through * units as f64) as usize)
                    .min(units),
            }
        }
        None => text.spot_at(at.percent.unwrap_or(0.0)),
    }
}

/// The place in another file of the book. When its words are not found, a
/// little before where they should be, so as not to run ahead.
pub fn across(both: &Both, spot: Spot) -> Spot {
    both.find(spot)
        .unwrap_or_else(|| both.to.spot_at((both.from.fraction(spot) - 0.01).max(0.0)))
}

impl Source {
    /// The place in the text that a place in the edition asked from is.
    pub fn spot(&self, at: &At) -> Spot {
        match &self.link {
            Link::Same => spot_in(&self.text, at),
            Link::Twin(own) => across(&Both::new(own, &self.text), spot_in(own, at)),
            Link::Audio(map) => {
                let place = map.at_time(at.audio_ms.unwrap_or(0));
                match place.href {
                    Some(href) => spot_in(
                        &self.text,
                        &At {
                            href: Some(href),
                            progression: place.progression,
                            ..At::default()
                        },
                    ),
                    // Before anything that was lined up.
                    None => Spot {
                        section: 0,
                        offset: 0,
                    },
                }
            }
        }
    }

    /// When a place in the text is spoken.
    pub fn heard(&self, spot: Spot) -> Option<i64> {
        let Link::Audio(map) = &self.link else {
            return None;
        };
        let section = self.text.sections.get(spot.section)?;
        let through = spot.offset as f64 / section.units.max(1) as f64;
        map.at_place(&section.href, through)?.audio_ms
    }
}

/// Find the text for an edition. Prefers one that was read ahead.
pub async fn source(state: &AppState, edition: &str) -> ApiResult<Source> {
    let (kind, work): (String, String) =
        sqlx::query_as("SELECT kind, work_id FROM edition WHERE id = ? AND missing_since IS NULL")
            .bind(edition)
            .fetch_optional(&state.db)
            .await?
            .ok_or(ApiError::NotFound)?;
    if kind == "audio" {
        let row: Option<(String, Vec<u8>, i64)> = sqlx::query_as(
            "SELECT a.ebook_edition_id, a.map, a.updated_at FROM alignment a
             JOIN edition e ON e.id = a.ebook_edition_id AND e.missing_since IS NULL
             LEFT JOIN ai_book b ON b.edition_id = a.ebook_edition_id
             WHERE a.audio_edition_id = ? AND NOT a.differs AND a.format = 'books-align-1'
             ORDER BY COALESCE(b.done, 0) DESC LIMIT 1",
        )
        .bind(edition)
        .fetch_optional(&state.db)
        .await?;
        let (book, map, version) = row.ok_or_else(|| {
            ApiError::Conflict(
                "this audiobook is not lined up with its book, so there is no text to go by".into(),
            )
        })?;
        let map: align::Map = serde_json::from_slice(&map)
            .map_err(|e| ApiError::Internal(anyhow::anyhow!("a stored map: {e}")))?;
        let text = booktext::load(state, &book)
            .await?
            .ok_or(ApiError::NotFound)?;
        return Ok(Source {
            edition: book,
            text,
            link: Link::Audio(Box::new(map)),
            version,
        });
    }
    let own = booktext::load(state, edition).await?;
    let ready: Vec<String> = sqlx::query_scalar(
        "SELECT e.id FROM edition e JOIN ai_book b ON b.edition_id = e.id
         WHERE e.work_id = ? AND e.missing_since IS NULL AND e.kind IN ('epub', 'pdf')
         ORDER BY b.done DESC",
    )
    .bind(&work)
    .fetch_all(&state.db)
    .await?;
    if let Some(other) = ready
        .first()
        .filter(|_| !ready.iter().any(|id| id == edition))
    {
        if let (Some(own), Some(text)) = (&own, booktext::load(state, other).await?) {
            return Ok(Source {
                edition: other.clone(),
                text,
                link: Link::Twin(own.clone()),
                version: 0,
            });
        }
    }
    let text =
        own.ok_or_else(|| ApiError::Conflict("this book has no text that can be read".into()))?;
    Ok(Source {
        edition: edition.to_string(),
        text,
        link: Link::Same,
        version: 0,
    })
}

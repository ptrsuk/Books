//! Questions somebody asks while reading. Each is answered from the pages
//! up to theirs and nothing else.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use super::{
    cast::{Name, READER},
    prepare::PartRow,
};
use crate::booktext::{BookText, Spot};

/// Characters of the page being read, and of a chapter, that go along.
const RECENT: usize = 5_000;
const CHAPTER: usize = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// Who or what is this?
    Who,
    /// What just happened?
    Recent,
    /// This chapter so far.
    Chapter,
    /// The story so far.
    Story,
    /// Previously on…: a short reminder after some days away.
    Recap,
    Question,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Turn {
    pub question: String,
    pub answer: String,
}

/// What is known up to the reader's page.
pub struct Known<'a> {
    pub title: &'a str,
    pub book: &'a BookText,
    pub at: Spot,
    /// The stretches whose end the reader is past.
    pub parts: &'a [PartRow],
    pub names: &'a [Name],
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Passage {
    /// As the answer calls it: `[3]`.
    pub number: usize,
    #[serde(skip)]
    pub spot: Spot,
    pub text: String,
}

pub struct Question {
    pub system: &'static str,
    pub prompt: String,
    pub passages: Vec<Passage>,
    pub room: u32,
}

/// Move back so many characters, to the beginning of a line if one is near.
fn back(book: &BookText, at: Spot, units: usize) -> Spot {
    let mut left = units;
    let mut section = at.section.min(book.sections.len().saturating_sub(1));
    let mut offset = at.offset;
    loop {
        if offset >= left {
            let mut from = Spot {
                section,
                offset: offset - left,
            };
            if from.offset > 0 {
                let text = &book.sections[section].text;
                let start = book.sections[section].byte_at(from.offset);
                let near: String = text[start..].chars().take(400).collect();
                let skip = near
                    .find('\n')
                    .or_else(|| near.find(". ").map(|a| a + 1))
                    .or_else(|| near.find(' '));
                if let Some(skip) = skip {
                    from.offset += near[..=skip].encode_utf16().count();
                }
            }
            return if from <= at { from } else { at };
        }
        if section == 0 {
            return Spot {
                section: 0,
                offset: 0,
            };
        }
        left -= offset;
        section -= 1;
        offset = book.sections[section].units;
    }
}

impl Known<'_> {
    /// The story as far as it was written up, and how far that goes.
    fn story(&self) -> (String, Spot) {
        let from = self.parts.iter().rposition(|p| p.digest.is_some());
        let mut out = String::new();
        if let Some(digest) = from.and_then(|at| self.parts[at].digest.as_deref()) {
            out.push_str(digest);
            out.push('\n');
        }
        for part in &self.parts[from.map_or(0, |at| at + 1)..] {
            if !part.summary.is_empty() {
                out.push_str(&format!("- {}\n", part.summary));
            }
        }
        let end = self.parts.last().map_or(
            Spot {
                section: 0,
                offset: 0,
            },
            PartRow::end,
        );
        (out, end)
    }

    /// What was read after the last stretch that was written up, but no more
    /// than so many characters of it.
    fn since(&self, end: Spot, most: usize) -> String {
        let from = back(self.book, self.at, most).max(end);
        self.book.between(from.min(self.at), self.at)
    }

    fn notes_on(&self, names: &[&Name]) -> String {
        let mut out = String::new();
        let last = self.parts.len().saturating_sub(1);
        for name in names {
            out.push_str(&format!("{}: ", name.name_by(last)));
            let notes: Vec<&str> = name
                .notes
                .iter()
                .filter(|n| n.part <= last)
                .map(|n| n.text.as_str())
                .collect();
            // The first says who they are, the last ones what became of them.
            let skip = notes.len().saturating_sub(6).max(2);
            let picked = notes
                .iter()
                .enumerate()
                .filter(|(i, _)| *i < 2 || *i >= skip);
            out.push_str(&picked.map(|(_, n)| *n).collect::<Vec<_>>().join(" "));
            for tie in name.ties.iter().filter(|t| t.part <= last) {
                if let Some(other) = self.names.get(tie.to).filter(|n| n.known_by(last)) {
                    out.push_str(&format!(" {} is {}.", other.name_by(last), tie.how));
                }
            }
            out.push('\n');
        }
        out
    }

    /// Those of the cast whom a text speaks of.
    fn named_in(&self, text: &str) -> Vec<&Name> {
        if self.parts.is_empty() {
            return Vec::new();
        }
        let last = self.parts.len() - 1;
        let words: HashSet<String> = terms(text).into_iter().collect();
        self.names
            .iter()
            .filter(|n| n.known_by(last))
            .filter(|n| {
                n.called.iter().filter(|c| c.part <= last).any(|c| {
                    let own = terms(&c.text);
                    !own.is_empty() && own.iter().all(|w| words.contains(w))
                })
            })
            .take(8)
            .collect()
    }

    pub fn ask(&self, kind: Kind, from: Option<Spot>, text: &str, before: &[Turn]) -> Question {
        let mut prompt = format!("The book is “{}”.\n", self.title);
        let mut passages = Vec::new();
        let mut room = 700;
        match kind {
            Kind::Recent => {
                let from = back(self.book, self.at, RECENT);
                let (story, _) = self.story();
                if !story.is_empty() {
                    prompt.push_str(&format!(
                        "\nEarlier in the book, for context only:\n{}\n",
                        tail(&story, 1500)
                    ));
                }
                prompt.push_str(&format!(
                    "\nThe last pages the reader has read:\n<book>\n{}\n</book>\n\nTell the reader what just happened in these last pages, in three to five sentences, in the language of the book. End with where things stand at the very last lines.",
                    self.book.between(from, self.at)
                ));
            }
            Kind::Chapter => {
                let begin = from.unwrap_or(Spot {
                    section: self.at.section,
                    offset: 0,
                });
                let begin = begin.min(self.at);
                let near = back(self.book, self.at, CHAPTER).max(begin);
                let earlier: Vec<&str> = self
                    .parts
                    .iter()
                    .filter(|p| p.start() >= begin && p.end() <= near && !p.summary.is_empty())
                    .map(|p| p.summary.as_str())
                    .collect();
                if !earlier.is_empty() {
                    prompt.push_str(&format!(
                        "\nHow the chapter began:\n- {}\n",
                        earlier.join("\n- ")
                    ));
                }
                prompt.push_str(&format!(
                    "\nThe chapter up to the reader's page:\n<book>\n{}\n</book>\n\nTell the reader what has happened in this chapter so far, in order, in four to eight sentences, in the language of the book.",
                    self.book.between(near, self.at)
                ));
            }
            Kind::Story | Kind::Recap => {
                let (story, end) = self.story();
                let rest = self.since(end, if kind == Kind::Recap { 3_000 } else { 8_000 });
                if !story.is_empty() {
                    prompt.push_str(&format!("\nNotes on the story so far:\n{story}\n"));
                }
                prompt.push_str(&format!(
                    "\nThe last pages the reader has read:\n<book>\n{rest}\n</book>\n\n"
                ));
                prompt.push_str(if kind == Kind::Recap {
                    "The reader comes back after some days away. Remind them of the story in four to six sentences, in the language of the book: who it is about, what matters now, and what was happening on the very last page they read. Present tense."
                } else {
                    "Tell the reader the story so far, in the language of the book: who the main people are, what has happened in order, and where things stand on the last page read. Three to five short paragraphs, no headings."
                });
                room = if kind == Kind::Recap { 500 } else { 1200 };
            }
            Kind::Who => {
                let people = self.named_in(text);
                if !people.is_empty() {
                    prompt.push_str(&format!(
                        "\nNotes from the pages read so far:\n{}",
                        self.notes_on(&people)
                    ));
                }
                let mut asked = vec![text.to_string()];
                asked.extend(
                    people
                        .iter()
                        .flat_map(|n| n.called.iter().map(|c| c.text.clone())),
                );
                let found = passages_about(self.book, self.at, &asked.join(" "), 7);
                prompt.push_str("\nPassages that may speak of them, in order:\n<book>\n");
                for each in &found {
                    prompt.push_str(&format!("{}\n…\n", each.text));
                }
                let near = back(self.book, self.at, 1500);
                prompt.push_str(&format!("{}\n</book>\n", self.book.between(near, self.at)));
                prompt.push_str(&format!(
                    "\nThe reader points at “{text}” on the page they are on (the last text above) and asks who or what that is. Answer in two or three sentences, in the language of the book: who or what it is, and what they had to do with the story so far. If the text does not tell, say only, in one full sentence that names “{text}”, that the book has not said yet who or what that is, and nothing about anybody else."
                ));
                room = 400;
            }
            Kind::Question => {
                let mut wanted = text.to_string();
                if let Some(last) = before.last() {
                    wanted = format!("{} {wanted}", last.question);
                }
                let people = self.named_in(&wanted);
                let (story, _) = self.story();
                if !story.is_empty() {
                    prompt.push_str(&format!(
                        "\nNotes on the story so far:\n{}\n",
                        tail(&story, 6000)
                    ));
                }
                if !people.is_empty() {
                    prompt.push_str(&format!(
                        "\nNotes on people and places:\n{}",
                        self.notes_on(&people)
                    ));
                    for name in &people {
                        for called in name.called.iter().take(3) {
                            wanted.push(' ');
                            wanted.push_str(&called.text);
                        }
                    }
                }
                passages = passages_about(self.book, self.at, &wanted, 10);
                prompt.push_str("\nPassages from the pages read so far, in order:\n<book>\n");
                for each in &passages {
                    prompt.push_str(&format!("[{}] {}\n\n", each.number, each.text));
                }
                let near = back(self.book, self.at, 1500);
                prompt.push_str(&format!(
                    "The page the reader is on: {}\n</book>\n",
                    self.book.between(near, self.at)
                ));
                for turn in before.iter().rev().take(3).rev() {
                    prompt.push_str(&format!(
                        "\nThe reader asked before: {}\nYou answered: {}\n",
                        turn.question, turn.answer
                    ));
                }
                prompt.push_str(&format!(
                    "\nThe reader asks: {text}\n\nAnswer in the language of the question, in at most 150 words, from the text above only. After each thing you say from a passage, put its number, such as [2]. If the pages read so far do not answer it, say so and stop there: do not guess what comes later, and do not say whether it will be answered."
                ));
            }
        }
        Question {
            system: READER,
            prompt,
            passages,
            room,
        }
    }
}

/// The last so many characters, from the beginning of a line.
fn tail(text: &str, most: usize) -> &str {
    if text.len() <= most {
        return text;
    }
    let mut from = text.len() - most;
    while !text.is_char_boundary(from) {
        from += 1;
    }
    let rest = &text[from..];
    rest.find('\n').map_or(rest, |at| &rest[at + 1..])
}

/// Words to look for: whole ones in most scripts, pairs of characters in
/// those written without spaces.
fn terms(text: &str) -> Vec<String> {
    const COMMON: [&str; 46] = [
        "the", "and", "was", "were", "is", "are", "of", "to", "in", "on", "at", "an", "who",
        "what", "why", "how", "when", "where", "did", "does", "do", "has", "have", "had", "his",
        "her", "him", "she", "he", "it", "they", "them", "that", "this", "with", "for", "from",
        "about", "mr", "mrs", "miss", "so", "be", "by", "as", "me",
    ];
    let mut out = Vec::new();
    for word in text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        let chars: Vec<char> = word.chars().collect();
        if chars.iter().any(|c| ('\u{3040}'..='\u{9fff}').contains(c)) {
            if chars.len() == 1 {
                out.push(word.to_string());
            }
            out.extend(chars.windows(2).map(|p| p.iter().collect::<String>()));
            continue;
        }
        let word = word.to_lowercase();
        if chars.len() > 1 && !COMMON.contains(&word.as_str()) {
            out.push(word);
        }
    }
    out
}

/// The end of a word matters little: "killed" and "kills".
fn stem(word: &str) -> &str {
    for end in ["ing", "ed", "es", "s"] {
        if let Some(short) = word.strip_suffix(end) {
            if short.chars().count() > 3 {
                return short;
            }
        }
    }
    word
}

/// The passages before a place that have most to do with some words, in the
/// order of the book (BM25).
fn passages_about(book: &BookText, upto: Spot, wanted: &str, most: usize) -> Vec<Passage> {
    const SIZE: usize = 900;
    let words = terms(wanted);
    let wanted: HashSet<&str> = words.iter().map(|w| stem(w)).collect();
    if wanted.is_empty() {
        return Vec::new();
    }
    // Paragraphs, joined until they are worth quoting.
    let mut all: Vec<(Spot, String)> = Vec::new();
    for (index, section) in book.sections.iter().enumerate().take(upto.section + 1) {
        let end = if index == upto.section {
            section.byte_at(upto.offset)
        } else {
            section.text.len()
        };
        let mut offset = 0;
        let mut held: Option<(usize, String)> = None;
        for line in section.text[..end].split_inclusive('\n') {
            // A page of a PDF is one line: cut it at sentences.
            for piece in pieces(line, SIZE) {
                let units = piece.encode_utf16().count();
                let (_, text) = held.get_or_insert((offset, String::new()));
                text.push_str(piece);
                offset += units;
                if text.len() >= SIZE {
                    let (at, text) = held.take().unwrap();
                    all.push((
                        Spot {
                            section: index,
                            offset: at,
                        },
                        text,
                    ));
                }
            }
        }
        if let Some((at, text)) = held {
            all.push((
                Spot {
                    section: index,
                    offset: at,
                },
                text,
            ));
        }
    }
    let mut counts: Vec<(HashMap<&str, f64>, f64)> = Vec::with_capacity(all.len());
    let mut holding: HashMap<&str, f64> = HashMap::new();
    let mut length = 0.0;
    for (_, text) in &all {
        let words = terms(text);
        length += words.len() as f64;
        let mut count: HashMap<&str, f64> = HashMap::new();
        for word in &words {
            if let Some(known) = wanted.get(stem(word)) {
                *count.entry(known).or_default() += 1.0;
            }
        }
        for word in count.keys() {
            *holding.entry(word).or_default() += 1.0;
        }
        counts.push((count, words.len() as f64));
    }
    let total = all.len() as f64;
    let usual = (length / total.max(1.0)).max(1.0);
    let mut scored: Vec<(f64, usize)> = counts
        .iter()
        .enumerate()
        .map(|(at, (count, len))| {
            // In a fixed order, so that equal questions make equal prompts.
            let mut each: Vec<f64> = count
                .iter()
                .map(|(word, n)| {
                    let rare = ((total - holding[word] + 0.5) / (holding[word] + 0.5) + 1.0).ln();
                    rare * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * len / usual))
                })
                .collect();
            each.sort_by(f64::total_cmp);
            (each.iter().sum(), at)
        })
        .filter(|(score, _)| *score > 0.0)
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    scored.truncate(most);
    let mut picked: Vec<usize> = scored.into_iter().map(|(_, at)| at).collect();
    picked.sort_unstable();
    picked
        .into_iter()
        .enumerate()
        .map(|(n, at)| Passage {
            number: n + 1,
            spot: all[at].0,
            text: all[at].1.trim().to_string(),
        })
        .collect()
}

fn pieces(line: &str, size: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = line;
    while rest.len() > size * 2 {
        let mut from = size;
        while !rest.is_char_boundary(from) {
            from += 1;
        }
        let cut = rest[from..]
            .find(". ")
            .map(|at| from + at + 2)
            .filter(|at| *at < size * 2)
            .unwrap_or(from);
        out.push(&rest[..cut]);
        rest = &rest[cut..];
    }
    if !rest.is_empty() {
        out.push(rest);
    }
    out
}

/// Which passages an answer points to. Numbers that were never given are
/// taken out of it, and the rest numbered anew from 1.
pub fn cited(answer: &str, passages: Vec<Passage>) -> (String, Vec<Passage>) {
    let mut kept: Vec<Passage> = Vec::new();
    let mut out = String::new();
    let mut rest = answer;
    while let Some(open) = rest.find('[') {
        let (head, tail) = rest.split_at(open);
        out.push_str(head);
        let inside = tail.find(']').map(|close| &tail[1..close]);
        let numbers: Option<Vec<usize>> = inside.and_then(|inside| {
            inside
                .split([',', ' ', ';'])
                .filter(|n| !n.is_empty())
                .map(|n| n.trim_matches(['[', ']']).parse().ok())
                .collect()
        });
        match (inside, numbers) {
            (Some(inside), Some(numbers)) if !numbers.is_empty() => {
                let before = out.len();
                for number in numbers {
                    if let Some(passage) = passages.iter().find(|p| p.number == number) {
                        let at = kept.iter().position(|k| k.spot == passage.spot);
                        let at = at.unwrap_or_else(|| {
                            kept.push(Passage {
                                number: kept.len() + 1,
                                ..passage.clone()
                            });
                            kept.len() - 1
                        });
                        out.push_str(&format!("[{}]", at + 1));
                    }
                }
                rest = &tail[inside.len() + 2..];
                // Nothing stands here now, so no space is wanted before the full stop.
                if out.len() == before && !rest.starts_with(char::is_alphanumeric) {
                    out.truncate(out.trim_end_matches(' ').len());
                }
            }
            _ => {
                out.push('[');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    (out.trim().to_string(), kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::booktext::Section;

    fn book(chapters: &[String]) -> BookText {
        BookText {
            sections: chapters
                .iter()
                .enumerate()
                .map(|(i, t)| Section {
                    href: format!("c{i}.xhtml"),
                    text: t.clone(),
                    units: t.encode_utf16().count(),
                })
                .collect(),
        }
    }

    #[test]
    fn nothing_after_the_page_is_given() {
        let filler = "The rain went on and on over the grey hills.\n".repeat(300);
        let b = book(&[
            format!("{filler}Marta hid the silver key under the stone.\n{filler}"),
            format!("{filler}SECRET the key opens the tower.\n{filler}"),
        ]);
        let at = Spot {
            section: 1,
            offset: 5_000,
        };
        for kind in [
            Kind::Who,
            Kind::Recent,
            Kind::Chapter,
            Kind::Story,
            Kind::Recap,
            Kind::Question,
        ] {
            let known = Known {
                title: "Rain",
                book: &b,
                at,
                parts: &[],
                names: &[],
            };
            let asked = known.ask(kind, None, "Where is the key?", &[]);
            assert!(!asked.prompt.contains("SECRET"), "{kind:?}");
            assert!(asked.prompt.len() < 45_000);
            if kind == Kind::Question {
                assert!(asked.prompt.contains("Marta hid"));
                assert!(asked.passages.iter().all(|p| p.spot < at));
                let key = asked
                    .passages
                    .iter()
                    .find(|p| p.text.contains("Marta"))
                    .unwrap();
                let from = b.sections[0].byte_at(key.spot.offset);
                assert!(b.sections[0].text[from..].starts_with(&key.text[..40]));
            }
        }
    }

    #[test]
    fn numbers_become_places() {
        let given: Vec<Passage> = (1..=4)
            .map(|n| Passage {
                number: n,
                spot: Spot {
                    section: 0,
                    offset: n,
                },
                text: String::new(),
            })
            .collect();
        let (text, kept) = cited(
            "In the rain [7]. Under the stone [3]. She ran [1, 3][9]. An [aside].",
            given,
        );
        assert_eq!(
            text,
            "In the rain. Under the stone [1]. She ran [2][1]. An [aside]."
        );
        assert_eq!(
            kept.iter().map(|p| p.spot.offset).collect::<Vec<_>>(),
            [3, 1]
        );
    }

    #[test]
    fn going_back() {
        let b = book(&["abc def.".into(), "one two\nthree".into()]);
        let start = Spot {
            section: 0,
            offset: 0,
        };
        assert_eq!(
            back(
                &b,
                Spot {
                    section: 1,
                    offset: 3
                },
                100
            ),
            start
        );
        assert_eq!(
            back(
                &b,
                Spot {
                    section: 1,
                    offset: 13
                },
                8
            ),
            Spot {
                section: 1,
                offset: 8
            }
        );
        assert_eq!(back(&BookText::default(), start, 5), start);
    }
}

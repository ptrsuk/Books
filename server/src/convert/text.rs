//! Plain text made into a book: paragraphs out of lines, and chapters out of
//! what looks like their headings.

use encoding_rs::Encoding;

use super::{
    markup::{self, escape, Keep, Page},
    Book, Line,
};

const STYLE: &str = "p{margin:0;text-indent:1.4em}p.open,p.lines{text-indent:0}\
p.lines{margin:1em 0 1em 1.4em}p.gap{margin-top:1em}h2{text-align:center;margin:2em 0 1.5em}";
/// A part of a book without chapters, in characters.
const LONG_PART: usize = 60_000;

fn decode(bytes: &[u8]) -> String {
    let text = match Encoding::for_bom(bytes) {
        Some((encoding, _)) => encoding.decode(bytes).0.into_owned(),
        None => match std::str::from_utf8(bytes) {
            Ok(text) => text.to_string(),
            Err(_) => {
                let mut detector =
                    chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
                detector.feed(bytes, true);
                let encoding = detector.guess(None, chardetng::Utf8Detection::Allow);
                encoding.decode(bytes).0.into_owned()
            }
        },
    };
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace('\u{c}', "\n\n")
}

/// A few lines together, with nothing between them.
struct Block<'a> {
    lines: Vec<&'a str>,
    /// Empty lines above it.
    above: usize,
}

fn blocks(text: &str) -> Vec<Block<'_>> {
    let mut out: Vec<Block> = Vec::new();
    let mut above = 0;
    let mut open = false;
    for line in text.lines() {
        if line.trim().is_empty() {
            above += 1;
            open = false;
            continue;
        }
        if open {
            out.last_mut().unwrap().lines.push(line);
        } else {
            out.push(Block {
                lines: vec![line],
                above,
            });
        }
        open = true;
        above = 0;
    }
    out
}

fn indent(line: &str) -> usize {
    line.chars()
        .take_while(|c| c.is_whitespace())
        .map(|c| if c == '\t' { 4 } else { 1 })
        .sum()
}

fn is_numeral(word: &str) -> bool {
    let word = word.trim_matches(|c: char| !c.is_alphanumeric());
    !word.is_empty()
        && (word.chars().all(|c| c.is_ascii_digit()) || word.chars().all(|c| "IVXLCDM".contains(c)))
}

const COUNTED: [&str; 24] = [
    "chapter",
    "part",
    "book",
    "volume",
    "section",
    "canto",
    "act",
    "scene",
    "stave",
    "letter",
    "chapitre",
    "partie",
    "livre",
    "kapitel",
    "teil",
    "buch",
    "capítulo",
    "capitulo",
    "parte",
    "capitolo",
    "libro",
    "глава",
    "часть",
    "hoofdstuk",
];
const ALONE: [&str; 16] = [
    "prologue",
    "epilogue",
    "preface",
    "foreword",
    "introduction",
    "afterword",
    "conclusion",
    "appendix",
    "prelude",
    "interlude",
    "dedication",
    "acknowledgements",
    "acknowledgments",
    "notes",
    "пролог",
    "эпилог",
];
const NUMBERS: [&str; 22] = [
    "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
    "twelve", "the", "first", "second", "third", "fourth", "fifth", "last", "thirteen", "fourteen",
    "fifteen",
];

/// Whether a few lines are the heading of a chapter, and how deep it is.
fn heading(block: &Block) -> Option<usize> {
    if block.lines.len() > 3 || block.lines.iter().any(|l| l.trim().chars().count() > 80) {
        return None;
    }
    let first = block.lines[0]
        .trim()
        .trim_matches(['*', '_', '=', '#', ' ']);
    let mut words = first.split_whitespace();
    let word = words.next()?.to_lowercase();
    let word = word.trim_matches(|c: char| !c.is_alphanumeric());
    let next = words.next();
    if COUNTED.contains(&word) {
        let counted = next.is_some_and(|n| {
            let plain = n
                .trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase();
            let whole = plain.split('-').next().unwrap_or_default();
            is_numeral(&n.to_uppercase())
                || NUMBERS.contains(&whole)
                || whole.ends_with("teen")
                || whole.ends_with("ty")
        });
        let outer = matches!(
            word,
            "part"
                | "book"
                | "volume"
                | "act"
                | "partie"
                | "livre"
                | "teil"
                | "buch"
                | "parte"
                | "libro"
                | "часть"
        );
        // "Part of it was gone." begins the same way.
        return (counted && !first.ends_with([',', ';'])).then_some(usize::from(!outer));
    }
    if ALONE.contains(&word) && first.chars().count() < 40 && block.lines.len() == 1 {
        return Some(1);
    }
    // 第三章
    if first.starts_with('第')
        && first
            .chars()
            .take(9)
            .any(|c| "章回节節卷話话部篇".contains(c))
        && first.chars().count() < 40
    {
        return Some(1);
    }
    let count = first.chars().count();
    if block.lines.len() == 1 && block.above >= 2 && count < 70 {
        // "IV. The Weir"
        let numbered = first
            .split_whitespace()
            .next()
            .is_some_and(|w| w.ends_with(['.', ':', ')']) && is_numeral(w) && next.is_some());
        let shouted = block.above >= 3
            && first.chars().filter(|c| c.is_alphabetic()).count() >= 4
            && !first.chars().any(char::is_lowercase);
        if (numbered && !first.ends_with(['.', ',', ';'])) || shouted {
            return Some(1);
        }
    }
    // A number by itself, well apart from what is above it.
    (block.lines.len() == 1 && block.above >= 2 && next.is_none() && is_numeral(first)).then_some(1)
}

/// `_like this_` is how plain text says it leans.
fn dress(text: &str) -> String {
    let safe = escape(text);
    if safe.matches('_').count() < 2 {
        return safe;
    }
    let mut out = String::with_capacity(safe.len() + 16);
    let mut open = false;
    let letters: Vec<char> = safe.chars().collect();
    let edge = |c: Option<&char>| c.is_none_or(|c| !c.is_alphanumeric());
    for (i, c) in letters.iter().enumerate() {
        let before = i.checked_sub(1).and_then(|b| letters.get(b));
        if *c != '_' {
            out.push(*c);
        } else if !open && edge(before) && letters[i + 1..].contains(&'_') {
            out.push_str("<em>");
            open = true;
        } else if open && edge(letters.get(i + 1)) {
            out.push_str("</em>");
            open = false;
        } else {
            out.push('_');
        }
    }
    if open {
        out.push_str("</em>");
    }
    out
}

/// How the lines of a text are to be taken.
#[derive(PartialEq, Clone, Copy, Debug)]
enum Way {
    /// Cut to a width, with an empty line between paragraphs.
    Wrapped,
    /// Cut to a width, each paragraph beginning a little to the right.
    Indented,
    /// Every line is a paragraph.
    Lines,
}

fn way(text: &str) -> Way {
    let lines: Vec<&str> = text.lines().collect();
    let full: Vec<&&str> = lines.iter().filter(|l| !l.trim().is_empty()).collect();
    if full.is_empty() {
        return Way::Lines;
    }
    let blank = lines.len() - full.len();
    let mut lengths: Vec<usize> = full.iter().map(|l| l.chars().count()).collect();
    lengths.sort_unstable();
    // Cut to a width, many lines come close to the longest and none goes over.
    let common = lengths[lengths.len() * 95 / 100];
    let near = lengths.iter().filter(|l| **l * 10 >= common * 7).count();
    let cut = common <= 100 && near * 4 > lengths.len();
    if !cut {
        return Way::Lines;
    }
    let indented = full.iter().filter(|l| (1..=8).contains(&indent(l))).count();
    if blank * 25 < full.len() && indented * 40 > full.len() {
        Way::Indented
    } else if blank * 40 < full.len() {
        Way::Lines
    } else {
        Way::Wrapped
    }
}

struct Part {
    title: Option<(String, usize)>,
    html: String,
    letters: usize,
}

pub fn read(bytes: &[u8]) -> anyhow::Result<Book> {
    anyhow::ensure!(
        !bytes.iter().take(4000).any(|b| *b == 0) || Encoding::for_bom(bytes).is_some(),
        "it is not text"
    );
    let text = decode(bytes);
    let way = way(&text);
    let mut book = Book::default();
    // Project Gutenberg says what a book is in its first lines.
    for line in text.lines().take(60) {
        let told = |name: &str| {
            line.strip_prefix(name)
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::to_owned)
        };
        if let Some(title) = told("Title:").filter(|_| book.title.is_none()) {
            book.title = Some(title);
        } else if let Some(author) = told("Author:") {
            book.authors.push(author);
        } else if let Some(language) = told("Language:") {
            book.language = match language.to_lowercase().as_str() {
                "english" => Some("en".into()),
                "french" => Some("fr".into()),
                "german" => Some("de".into()),
                "spanish" => Some("es".into()),
                "italian" => Some("it".into()),
                "russian" => Some("ru".into()),
                "chinese" => Some("zh".into()),
                "japanese" => Some("ja".into()),
                _ => None,
            };
        }
    }

    let new = |title| Part {
        title,
        html: String::new(),
        letters: 0,
    };
    let mut parts = vec![new(None)];
    for block in blocks(&text) {
        if let Some(level) = heading(&block) {
            let title = block
                .lines
                .iter()
                .map(|l| l.trim().trim_matches(['*', '_', '=', '#', ' ']))
                .collect::<Vec<_>>()
                .join(" ");
            let mut part = new(Some((title.clone(), level)));
            part.html = format!("<h2>{}</h2>", escape(&title));
            parts.push(part);
            continue;
        }
        let part = parts.last_mut().unwrap();
        let first = part.letters == 0 || block.above >= 3;
        write_block(&block, way, first, &mut part.html);
        part.letters += block.lines.iter().map(|l| l.chars().count()).sum::<usize>();
    }
    // A list of chapters at the front looks like headings with nothing under
    // them, all of which come again: they are lines of what is before.
    let titles: Vec<String> = parts
        .iter()
        .map(|p| {
            p.title
                .as_ref()
                .map_or(String::new(), |t| t.0.to_lowercase())
        })
        .collect();
    let mut kept: Vec<Part> = Vec::new();
    for (index, part) in parts.into_iter().enumerate() {
        let own = &titles[index];
        let listed = part.letters < 80
            && titles[index + 1..]
                .iter()
                .any(|t| !t.is_empty() && (t.starts_with(own.as_str()) || own.starts_with(t)));
        match kept.last_mut() {
            Some(last) if listed => {
                let html = part.html.replace("<h2>", "<p class=\"open\">");
                last.html.push_str(&html.replace("</h2>", "</p>"));
                last.letters += part.letters;
            }
            _ => kept.push(part),
        }
    }
    let title = book.title.clone().unwrap_or_default();
    let mut index = 0;
    for part in kept {
        if part.html.is_empty() {
            continue;
        }
        let mut first = true;
        for html in pieces(&part.html) {
            let name = format!("part{index:04}.xhtml");
            index += 1;
            if std::mem::take(&mut first) {
                if let Some((title, level)) = &part.title {
                    book.contents.push(Line {
                        title: title.clone(),
                        level: *level,
                        href: name.clone(),
                    });
                }
            }
            let about = Page {
                title: &title,
                language: book.language.as_deref(),
                styles: &["style.css"],
            };
            let page = markup::to_xhtml(&format!("<body>{html}</body>"), &about, &mut |_, _| {
                Keep::Yes
            });
            book.page(name, page);
        }
    }
    // With nothing above them, chapters are not a step in.
    if let Some(least) = book.contents.iter().map(|l| l.level).min() {
        book.contents.iter_mut().for_each(|l| l.level -= least);
    }
    if !book.contents.is_empty() && book.contents[0].href != "part0000.xhtml" {
        book.contents.insert(
            0,
            Line {
                title: "Beginning".into(),
                level: 0,
                href: "part0000.xhtml".into(),
            },
        );
    }
    book.other("style.css", "text/css", STYLE.into());
    Ok(book)
}

/// A very long part in several files, cut between paragraphs.
fn pieces(html: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = html;
    while rest.len() > LONG_PART * 2 {
        let mut near = LONG_PART;
        while !rest.is_char_boundary(near) {
            near += 1;
        }
        let Some(at) = rest[near..].find("</p>") else {
            break;
        };
        let (piece, after) = rest.split_at(near + at + 4);
        out.push(piece);
        rest = after;
    }
    if !rest.is_empty() {
        out.push(rest);
    }
    out
}

fn write_block(block: &Block, way: Way, first: bool, out: &mut String) {
    let mut paragraph = |text: String, begins: bool| {
        let class = match (begins, first && block.above >= 3) {
            (true, true) => " class=\"open gap\"",
            (true, false) => " class=\"open\"",
            _ => "",
        };
        out.push_str(&format!("<p{class}>{}</p>", dress(&text)));
    };
    match way {
        Way::Lines => {
            for (i, line) in block.lines.iter().enumerate() {
                paragraph(line.trim().to_string(), first && i == 0);
            }
        }
        Way::Indented => {
            let mut text = String::new();
            let mut begins = first;
            for line in &block.lines {
                if indent(line) > 0 && !text.is_empty() {
                    paragraph(std::mem::take(&mut text), std::mem::take(&mut begins));
                }
                if !text.is_empty() {
                    text.push(' ');
                }
                text.push_str(line.trim());
            }
            paragraph(text, begins);
        }
        Way::Wrapped => {
            // Lines that end long before the edge were ended on purpose: verse,
            // an address, a list.
            let longest = block
                .lines
                .iter()
                .map(|l| l.trim_end().chars().count())
                .max();
            let short = block.lines.len() > 1
                && (longest.unwrap_or(0) < 52 || block.lines.iter().all(|l| indent(l) >= 2));
            if short {
                let least = block.lines.iter().map(|l| indent(l)).min().unwrap_or(0);
                let lines: Vec<String> = block
                    .lines
                    .iter()
                    .map(|l| {
                        let deep = (indent(l) - least).min(20);
                        format!("{}{}", "\u{a0}".repeat(deep), l.trim())
                    })
                    .collect();
                let text = dress(&lines.join("\n")).replace('\n', "<br/>");
                out.push_str(&format!("<p class=\"lines\">{text}</p>"));
            } else {
                let lines: Vec<&str> = block.lines.iter().map(|l| l.trim()).collect();
                paragraph(lines.join(" "), first);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(book: &Book, at: usize) -> String {
        let page = String::from_utf8(
            book.files
                .iter()
                .filter(|f| f.read)
                .nth(at)
                .unwrap()
                .bytes
                .clone(),
        )
        .unwrap();
        let from = page.find("<body>").unwrap() + 6;
        page[from..page.find("</body>").unwrap()].to_string()
    }

    const LONG: &str = "The boats went out in the morning and came back again in the evening,\nand nobody who stood upon the bank had anything at all to say about it\nuntil the lamps were lit.\n";

    #[test]
    fn a_wrapped_text_becomes_chapters() {
        let text = format!(
            "Title: The Weir\nAuthor: Anna Reed\n\n\nCHAPTER I.\n\nCHAPTER II.\n\n\n\nCHAPTER I.\nThe Bank\n\n{LONG}\n{LONG}\n    One line of verse\n      and a second\n\n{LONG}\n\nCHAPTER II.\n\nIt was _very_ late & snake_case stays.\n{LONG}\n{LONG}"
        );
        let book = read(text.as_bytes()).unwrap();
        assert_eq!(book.title.as_deref(), Some("The Weir"));
        assert_eq!(book.authors, ["Anna Reed"]);
        let titles: Vec<&str> = book.contents.iter().map(|l| l.title.as_str()).collect();
        assert_eq!(titles, ["Beginning", "CHAPTER I. The Bank", "CHAPTER II."]);
        let one = body(&book, 1);
        assert!(one.contains("in the evening, and nobody"), "{one}");
        assert!(
            one.contains("One line of verse<br/>\u{a0}\u{a0}and a second"),
            "{one}"
        );
        assert!(body(&book, 2).contains("It was <em>very</em> late &amp; snake_case stays."));
    }

    #[test]
    fn a_line_for_each_paragraph() {
        let text = "One paragraph that goes on for a good while, longer than any screen is wide, with no end in sight for a hundred letters or more.\nAnother.\n".repeat(30);
        assert_eq!(way(&text), Way::Lines);
        let book = read(text.as_bytes()).unwrap();
        assert!(book.contents.is_empty());
        assert_eq!(body(&book, 0).matches("<p").count(), 60);
    }

    #[test]
    fn paragraphs_told_by_their_first_line() {
        let text = LONG.replacen("The", "  The", 1).repeat(30);
        assert_eq!(way(&text), Way::Indented);
        assert_eq!(
            body(&read(text.as_bytes()).unwrap(), 0)
                .matches("<p")
                .count(),
            30
        );
    }

    #[test]
    fn other_encodings_and_no_text() {
        let text = format!(
            "Глава 1\n\n{}",
            "Было поздно, и река молчала до самого утра.\n".repeat(20)
        );
        for encoding in [encoding_rs::WINDOWS_1251, encoding_rs::UTF_8] {
            let book = read(&encoding.encode(&text).0).unwrap();
            assert!(body(&book, 0).contains("река"), "{encoding:?}");
        }
        assert!(read(b"\0\0\0\x01binary").is_err());
        assert!(super::super::write_epub(
            &read(b" \n ").unwrap(),
            std::io::Cursor::new(Vec::new())
        )
        .is_err());
    }

    #[test]
    fn what_is_a_heading() {
        let of = |line: &'static str| {
            heading(&Block {
                lines: vec![line],
                above: 2,
            })
        };
        for yes in [
            "CHAPTER XII",
            "Chapter Twenty-One: Home",
            "Part 3",
            "IV.",
            "12",
            "Epilogue",
            "第三章 风",
            "Глава 5",
            "II. The Red-Headed League",
        ] {
            assert!(of(yes).is_some(), "{yes}");
        }
        for no in [
            "Part of it was gone.",
            "I went home",
            "Letter from my aunt",
            "He said so.",
            "I. was, he said, late.",
            "Book your seat",
        ] {
            assert!(of(no).is_none(), "{no}");
        }
    }
}

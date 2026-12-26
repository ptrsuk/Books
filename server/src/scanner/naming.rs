//! Names: fallbacks from file paths, sort titles and work matching keys.

use std::path::Path;

/// Tidy a file or folder name into something presentable as a title.
pub fn clean_name(name: &str) -> String {
    let mut s = name.replace('_', " ");
    // Calibre appends its database id: "Title (123)".
    if let Some(open) = s.rfind(" (") {
        let inner = &s[open + 2..];
        if inner.ends_with(')') && inner[..inner.len() - 1].chars().all(|c| c.is_ascii_digit()) {
            s.truncate(open);
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Guess `(title, author)` from where an item sits in the library.
///
/// The expected layout is `Author/Title/files`, but loose files work too.
/// `item` is the book file, or the folder of a multi-file audiobook.
pub fn from_path(root: &Path, item: &Path, item_is_dir: bool) -> (String, Option<String>) {
    let name = if item_is_dir {
        item.file_name()
    } else {
        item.file_stem()
    };
    let title = clean_name(
        &name
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    );
    let parents: Vec<String> = item
        .parent()
        .and_then(|p| p.strip_prefix(root).ok())
        .map(|rel| {
            rel.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect()
        })
        .unwrap_or_default();
    let author = if item_is_dir {
        parents.last().cloned()
    } else if parents.len() >= 2 {
        // Author/Title/book.epub
        Some(parents[parents.len() - 2].clone())
    } else {
        // Author/book.epub, unless the folder is just named after the book.
        parents
            .first()
            .filter(|p| !clean_name(p).eq_ignore_ascii_case(&title))
            .cloned()
    };
    (
        title,
        // Where the app puts what it is given; nobody's name.
        author
            .map(|a| clean_name(&a))
            .filter(|a| !a.is_empty() && a != "Imported"),
    )
}

pub fn sort_title(title: &str) -> String {
    let lower = title.trim().to_lowercase();
    for article in ["the ", "a ", "an "] {
        if let Some(rest) = lower.strip_prefix(article) {
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    lower
}

fn normalise(s: &str) -> String {
    s.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

/// Editions with the same key are editions of the same work.
pub fn match_key(title: &str, authors: &[String]) -> String {
    let author = authors.first().map(|a| normalise(a)).unwrap_or_default();
    format!("{}|{}", normalise(&sort_title(title)), author)
}

/// Whether two differently described files that sit alone together in one
/// folder are the same book: one title begins the other ("Moby-Dick" and
/// "Moby Dick, or The Whale"), and the authors do not disagree.
pub fn same_book(title_a: &str, authors_a: &[String], title_b: &str, authors_b: &[String]) -> bool {
    let (a, b) = (
        normalise(&sort_title(title_a)),
        normalise(&sort_title(title_b)),
    );
    let (short, long) = if a.chars().count() <= b.chars().count() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    if short.chars().count() < 4 || !long.starts_with(short.as_str()) {
        return false;
    }
    match (authors_a.first(), authors_b.first()) {
        (Some(x), Some(y)) => {
            let (x, y) = (normalise(x), normalise(y));
            x == y || x.contains(&y) || y.contains(&x)
        }
        _ => true,
    }
}

/// A title cut down to what an ebook and its audiobook agree on: the main
/// title without bracketed notes, and separately its subtitle if it has one.
/// "Moby-Dick; or, The Whale (Unabridged)" gives ("mobydick", "whale").
pub fn title_parts(title: &str) -> (String, String) {
    let (main, sub) = split_title(title);
    (normalise(&sort_title(&main)), normalise(&sort_title(&sub)))
}

/// The main title as words, lower case, without subtitle or bracketed
/// notes: what to type into a catalogue's search box.
pub fn main_title(title: &str) -> String {
    split_title(title).0.trim().to_string()
}

pub(crate) fn split_title(title: &str) -> (String, String) {
    // Bracketed notes: "(Unabridged)", "[Dramatised]", "(Penguin Classics)".
    let mut plain = String::new();
    let mut depth = 0usize;
    for c in title.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = depth.saturating_sub(1),
            _ if depth == 0 => plain.push(c),
            _ => {}
        }
    }
    let plain = plain.replace('&', " and ");
    let lower = plain.to_lowercase();
    // Where a subtitle starts. " or " only after punctuation, as in the old
    // double titles; a bare "or" is part of many titles.
    let cuts = [
        ": ",
        " - ",
        " \u{2013} ",
        " \u{2014} ",
        "; or",
        ", or ",
        ";",
    ];
    let cut = cuts
        .iter()
        .filter_map(|mark| lower.find(mark).map(|at| (at, mark.len())))
        // The earliest mark, and the longest of those that start there.
        .min_by_key(|(at, length)| (*at, std::cmp::Reverse(*length)));
    let (main, sub) = match cut {
        Some((at, length)) if at > 0 => (&lower[..at], &lower[at + length..]),
        _ => (lower.as_str(), ""),
    };
    let sub = sub.trim_start_matches([',', ' ']);
    (main.to_string(), sub.to_string())
}

/// Whether two names are the same person written differently: "J. R. R.
/// Tolkien", "JRR Tolkien" and "Tolkien, J.R.R." are; "Emily Bronte" and
/// "Charlotte Bronte" are not.
pub fn same_person(a: &str, b: &str) -> bool {
    let words = |name: &str| -> Vec<String> {
        normalise_person(name)
            .to_lowercase()
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .map(str::to_string)
            .collect()
    };
    let (a, b) = (words(a), words(b));
    let (Some(last_a), Some(last_b)) = (a.last(), b.last()) else {
        return false;
    };
    if last_a != last_b {
        return false;
    }
    let (given_a, given_b) = (&a[..a.len() - 1], &b[..b.len() - 1]);
    if given_a.is_empty() || given_b.is_empty() {
        // A surname alone says too little.
        return given_a.is_empty() && given_b.is_empty();
    }
    // A first name written as initials: "j r r", or run together as "jrr"
    // (two or three letters with no vowel among them).
    let is_initials = |given: &[String]| {
        given.iter().all(|w| w.chars().count() == 1)
            || (given.len() == 1
                && (2..=3).contains(&given[0].chars().count())
                && !given[0].chars().any(|c| "aeiouy".contains(c)))
    };
    let initials = |given: &[String]| -> String {
        if is_initials(given) {
            given.concat()
        } else {
            given.iter().filter_map(|w| w.chars().next()).collect()
        }
    };
    if !is_initials(given_a) && !is_initials(given_b) {
        // Two written-out first names must be the same name; middle names
        // come and go.
        return given_a[0] == given_b[0];
    }
    let (ia, ib) = (initials(given_a), initials(given_b));
    ia.starts_with(&ib) || ib.starts_with(&ia)
}

/// Compare strings so that "Track 2" sorts before "Track 10".
pub fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let (a, b) = (a.to_lowercase(), b.to_lowercase());
    let (mut ai, mut bi) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (ai.peek().copied(), bi.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, _) => return Ordering::Less,
            (_, None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let take = |it: &mut std::iter::Peekable<std::str::Chars>| {
                    let mut digits = String::new();
                    while let Some(c) = it.peek().copied().filter(char::is_ascii_digit) {
                        digits.push(c);
                        it.next();
                    }
                    digits.trim_start_matches('0').to_string()
                };
                let (na, nb) = (take(&mut ai), take(&mut bi));
                let ord = na.len().cmp(&nb.len()).then_with(|| na.cmp(&nb));
                if ord != Ordering::Equal {
                    return ord;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                ai.next();
                bi.next();
            }
        }
    }
}

/// Drop edition noise that audiobook tags append to titles.
pub fn clean_title(title: &str) -> String {
    let mut t = title.trim().to_string();
    for suffix in [
        "(unabridged)",
        "[unabridged]",
        "- unabridged",
        "(abridged)",
        "[abridged]",
    ] {
        if t.to_lowercase().ends_with(suffix) {
            t.truncate(t.len() - suffix.len());
            t = t.trim_end().to_string();
        }
    }
    if t.is_empty() {
        title.trim().to_string()
    } else {
        t
    }
}

/// "Pratchett, Terry" -> "Terry Pratchett". Only the unambiguous case of
/// exactly one comma with short names either side is changed.
pub fn normalise_person(name: &str) -> String {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let parts: Vec<&str> = name.split(',').map(str::trim).collect();
    if let [last, first] = parts[..] {
        let short = |s: &str| !s.is_empty() && s.split(' ').count() <= 3;
        // "Tolkien, J.R.R." yes; "Smith, Jr." no.
        let suffix = ["jr", "jr.", "sr", "sr.", "ii", "iii", "phd", "md"];
        if short(last) && short(first) && !suffix.contains(&first.to_lowercase().as_str()) {
            return format!("{first} {last}");
        }
    }
    name
}

/// Reduce an HTML description to plain text with paragraph breaks.
pub fn strip_html(text: &str) -> String {
    if !text.contains('<') && !text.contains('&') {
        return text.trim().to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('<') {
        out.push_str(&rest[..open]);
        let Some(close) = rest[open..].find('>') else {
            // A stray "<" that is not a tag.
            out.push_str(&rest[open..]);
            rest = "";
            break;
        };
        let tag = rest[open + 1..open + close].trim().to_ascii_lowercase();
        let name = tag
            .trim_start_matches('/')
            .split([' ', '/'])
            .next()
            .unwrap_or("");
        if matches!(
            name,
            "p" | "br" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "tr"
        ) {
            out.push('\n');
        }
        rest = &rest[open + close + 1..];
    }
    out.push_str(rest);
    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&rsquo;", "\u{2019}")
        .replace("&lsquo;", "\u{2018}")
        .replace("&rdquo;", "\u{201d}")
        .replace("&ldquo;", "\u{201c}")
        .replace("&mdash;", "\u{2014}")
        .replace("&ndash;", "\u{2013}")
        .replace("&hellip;", "\u{2026}")
        .replace("&amp;", "&");
    let lines: Vec<String> = decoded
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .collect();
    // Collapse runs of blank lines to one paragraph break.
    let mut result = String::new();
    let mut blank = true;
    for line in lines {
        if line.is_empty() {
            if !blank {
                result.push_str("\n\n");
            }
            blank = true;
        } else {
            if !blank {
                result.push('\n');
            }
            result.push_str(&line);
            blank = false;
        }
    }
    result.trim().replace("\n\n\n", "\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn path_fallbacks() {
        let root = PathBuf::from("/library");
        let f = |p: &str, dir| from_path(&root, &root.join(p), dir);
        assert_eq!(f("Loose_Book.epub", false), ("Loose Book".into(), None));
        assert_eq!(
            f("Jane Austen/Emma/Emma.epub", false),
            ("Emma".into(), Some("Jane Austen".into()))
        );
        assert_eq!(
            f("Jane Austen/Emma.epub", false),
            ("Emma".into(), Some("Jane Austen".into()))
        );
        assert_eq!(f("Emma/Emma.epub", false), ("Emma".into(), None));
        assert_eq!(
            f("Jane Austen/Emma (42)", true),
            ("Emma".into(), Some("Jane Austen".into()))
        );
        assert_eq!(f("Emma", true), ("Emma".into(), None));
    }

    #[test]
    fn keys_and_sorting() {
        assert_eq!(sort_title("The Hobbit"), "hobbit");
        assert_eq!(sort_title("A"), "a");
        assert_eq!(
            match_key("The Hobbit", &["J.R.R. Tolkien".into()]),
            match_key("hobbit", &["JRR Tolkien".into()])
        );
        assert_ne!(
            match_key("Emma", &[]),
            match_key("Emma", &["Jane Austen".into()])
        );
    }

    #[test]
    fn same_book_in_one_folder() {
        let melville = vec!["Herman Melville".to_string()];
        assert!(same_book(
            "Moby-Dick",
            &melville,
            "Moby Dick, or The Whale",
            &melville
        ));
        assert!(same_book("The Hobbit", &[], "Hobbit", &melville));
        // A short shared beginning is not enough.
        assert!(!same_book("It", &melville, "Italian Journeys", &melville));
        assert!(!same_book("Emma", &melville, "Persuasion", &melville));
        assert!(!same_book(
            "Moby-Dick",
            &melville,
            "Moby-Dick",
            &["Someone Else".to_string()]
        ));
    }

    #[test]
    fn titles_split_into_main_and_subtitle() {
        let parts = |t: &str| {
            let (main, sub) = title_parts(t);
            format!("{main}|{sub}")
        };
        assert_eq!(parts("Moby-Dick"), "mobydick|");
        assert_eq!(parts("Moby Dick; or, The Whale"), "mobydick|whale");
        assert_eq!(
            parts("Moby Dick, or The Whale (Unabridged)"),
            "mobydick|whale"
        );
        assert_eq!(
            parts("The Hobbit: There and Back Again"),
            "hobbit|thereandbackagain"
        );
        assert_eq!(
            parts("Pride & Prejudice [Dramatised]"),
            "prideandprejudice|"
        );
        assert_eq!(parts("Dune Messiah"), "dunemessiah|");
        assert_eq!(parts("Eats, Shoots or Leaves"), "eatsshootsorleaves|");
        assert_eq!(parts("Discworld 4 - Mort"), "discworld4|mort");
    }

    #[test]
    fn people_written_differently() {
        assert!(same_person("J. R. R. Tolkien", "JRR Tolkien"));
        assert!(same_person("Tolkien, J.R.R.", "J.R.R. Tolkien"));
        assert!(same_person("John Ronald Reuel Tolkien", "J. R. R. Tolkien"));
        assert!(same_person("George R. R. Martin", "George Martin"));
        assert!(same_person("Herman Melville", "herman  melville"));
        assert!(same_person("C. S. Lewis", "CS Lewis"));
        assert!(!same_person("Emily Bronte", "Charlotte Bronte"));
        assert!(!same_person("Ian Rankin", "I. M. Banks"));
        assert!(!same_person("Herman Melville", "Melville"));
        assert!(!same_person("Jane Austen", "Jane Eyre"));
        assert!(!same_person("", "Jane Austen"));
    }

    #[test]
    fn natural_order() {
        let mut names = vec![
            "Track 10.mp3",
            "track 2.mp3",
            "Track 1.mp3",
            "Track 02b.mp3",
        ];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(
            names,
            [
                "Track 1.mp3",
                "track 2.mp3",
                "Track 02b.mp3",
                "Track 10.mp3"
            ]
        );
    }

    #[test]
    fn titles_people_and_descriptions() {
        assert_eq!(clean_title("The Hobbit (Unabridged)"), "The Hobbit");
        assert_eq!(clean_title("Emma [Unabridged] "), "Emma");
        assert_eq!(clean_title("(Unabridged)"), "(Unabridged)");
        assert_eq!(clean_title("Abridged Too Far"), "Abridged Too Far");

        assert_eq!(normalise_person("Pratchett, Terry"), "Terry Pratchett");
        assert_eq!(normalise_person("Tolkien,  J.R.R."), "J.R.R. Tolkien");
        assert_eq!(normalise_person("Le Guin, Ursula K."), "Ursula K. Le Guin");
        assert_eq!(
            normalise_person("Martin Luther King, Jr."),
            "Martin Luther King, Jr."
        );
        assert_eq!(normalise_person("A, B, C"), "A, B, C");
        assert_eq!(normalise_person("Plain Name"), "Plain Name");

        assert_eq!(strip_html("Plain text."), "Plain text.");
        assert_eq!(
            strip_html("<p>One &amp; <b>two</b>.</p>\n<p>Three&nbsp;&lt;3</p>"),
            "One & two.\n\nThree <3"
        );
        assert_eq!(strip_html("a<br/>b<br>c"), "a\nb\nc");
        assert_eq!(strip_html("5 < 6 always"), "5 < 6 always");
    }
}

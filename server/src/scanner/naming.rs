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
        author.map(|a| clean_name(&a)).filter(|a| !a.is_empty()),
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
}

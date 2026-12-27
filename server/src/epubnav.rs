//! Finding one's way around an EPUB without a rendering engine: the reading
//! order, the position count the reading apps use, and conversions between
//! "how far through this chapter" and a path to an element in its markup.
//!
//! The element paths follow the form KOReader's engine writes
//! (`/body/div/p[3]`): one step per element from `<body>` down, with a
//! 1-based index only where several siblings share a name.

use std::{fs::File, io::Read, path::Path};

use anyhow::{anyhow, Context};
use percent_encoding::percent_decode_str;

/// One entry of the reading order.
#[derive(Debug, Clone, PartialEq)]
pub struct SpineItem {
    /// Path from the archive root, URL-encoded as the package file has it.
    /// This is the `href` of a locator.
    pub href: String,
    /// The same path as the archive names it.
    pub entry: String,
    /// Readium positions in this item: one per 1024 stored bytes, at least 1.
    pub positions: u64,
}

fn decode(href: &str) -> String {
    percent_decode_str(href).decode_utf8_lossy().into_owned()
}

/// The `href` of a locator without its fragment, decoded, for comparing.
pub fn plain_href(href: &str) -> String {
    decode(href.split('#').next().unwrap_or_default())
}

/// Join a package-relative reference onto the package file's folder.
fn resolve(folder: &str, href: &str) -> String {
    let mut parts: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    for part in href.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn read_entry(archive: &mut zip::ZipArchive<File>, name: &str) -> anyhow::Result<String> {
    let mut entry = archive
        .by_name(name)
        .with_context(|| format!("no {name} in the archive"))?;
    // A chapter is text; anything huge is not worth holding in memory.
    if entry.size() > 32 * 1024 * 1024 {
        return Err(anyhow!("{name} is too large to read"));
    }
    let mut bytes = Vec::new();
    entry.read_to_end(&mut bytes)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The reading order of an EPUB file.
pub fn spine(path: &Path) -> anyhow::Result<Vec<SpineItem>> {
    let mut archive = zip::ZipArchive::new(File::open(path)?)?;
    let container = read_entry(&mut archive, "META-INF/container.xml")?;
    let package_path = parse(&container)?
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .map(str::to_string)
        .ok_or_else(|| anyhow!("no package file named in the container"))?;
    let folder = match package_path.rsplit_once('/') {
        Some((folder, _)) => folder.to_string(),
        None => String::new(),
    };
    let package = read_entry(&mut archive, &package_path)?;
    let package = parse(&package)?;
    let manifest: std::collections::HashMap<&str, &str> = package
        .descendants()
        .filter(|n| n.has_tag_name("item"))
        .filter_map(|n| Some((n.attribute("id")?, n.attribute("href")?)))
        .collect();
    let mut items = Vec::new();
    for itemref in package.descendants().filter(|n| n.has_tag_name("itemref")) {
        let Some(href) = itemref.attribute("idref").and_then(|id| manifest.get(id)) else {
            continue;
        };
        let href = resolve(&folder, href.split('#').next().unwrap_or_default());
        let entry = decode(&href);
        let stored = match archive.by_name(&entry) {
            Ok(file) => file.compressed_size(),
            Err(_) => continue,
        };
        items.push(SpineItem {
            href,
            entry,
            positions: stored.div_ceil(1024).max(1),
        });
    }
    Ok(items)
}

/// One line of a book's contents: what it is called, how deep it is
/// indented, and where it leads, as a path from the archive root.
pub type ContentsLine = (String, i64, String);

/// The contents page of an EPUB 3 (its navigation document). Empty for a
/// book without one, which has an NCX file instead.
pub fn contents(path: &Path) -> anyhow::Result<Vec<ContentsLine>> {
    let mut archive = zip::ZipArchive::new(File::open(path)?)?;
    let container = read_entry(&mut archive, "META-INF/container.xml")?;
    let package_path = parse(&container)?
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .map(str::to_string)
        .ok_or_else(|| anyhow!("no package file named in the container"))?;
    let folder = package_path.rsplit_once('/').map_or("", |(f, _)| f);
    let package = read_entry(&mut archive, &package_path)?;
    let Some(nav) = parse(&package)?
        .descendants()
        .filter(|n| n.has_tag_name("item"))
        .find(|n| {
            n.attribute("properties")
                .is_some_and(|p| p.split_whitespace().any(|p| p == "nav"))
        })
        .and_then(|n| n.attribute("href"))
        .map(|href| resolve(folder, href))
    else {
        return Ok(Vec::new());
    };
    let markup = tame_entities(&read_entry(&mut archive, &decode(&nav))?);
    let folder = nav.rsplit_once('/').map_or("", |(f, _)| f);
    Ok(contents_of(&parse(&markup)?, folder, &nav))
}

fn contents_of(page: &roxmltree::Document, folder: &str, own: &str) -> Vec<ContentsLine> {
    let navs = || page.descendants().filter(|n| n.has_tag_name("nav"));
    let kind = |n: &roxmltree::Node| {
        n.attributes()
            .find(|a| a.name() == "type")
            .is_some_and(|a| a.value().split_whitespace().any(|k| k == "toc"))
    };
    let Some(nav) = navs().find(kind).or_else(|| navs().next()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    // Every link in the order of the page; its depth is how many lists it is in.
    for link in nav.descendants().filter(|n| n.has_tag_name("a")) {
        let Some(href) = link.attribute("href") else {
            continue;
        };
        let title: String = link
            .descendants()
            .filter(|n| n.is_text())
            .filter_map(|n| n.text())
            .collect();
        let title = title.split_whitespace().collect::<Vec<_>>().join(" ");
        if title.is_empty() || href.contains("://") {
            continue;
        }
        let depth = link
            .ancestors()
            .take_while(|n| *n != nav)
            .filter(|n| n.has_tag_name("ol"))
            .count();
        let (file, fragment) = match href.split_once('#') {
            Some((file, fragment)) => (file, format!("#{fragment}")),
            None => (href, String::new()),
        };
        let file = if file.is_empty() {
            own.to_string()
        } else {
            resolve(folder, file)
        };
        out.push((
            title,
            depth.saturating_sub(1) as i64,
            decode(&file) + &fragment,
        ));
    }
    out
}

/// The markup of one item of the reading order.
pub fn read_item(path: &Path, item: &SpineItem) -> anyhow::Result<String> {
    let mut archive = zip::ZipArchive::new(File::open(path)?)?;
    read_entry(&mut archive, &item.entry)
}

/// XHTML may use the named characters of HTML (`&nbsp;`), which a plain XML
/// reader does not know. Each stands for one character, so swap in one.
fn tame_entities(markup: &str) -> String {
    let mut out = String::with_capacity(markup.len());
    let mut rest = markup;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let end = tail[1..]
            .find(|c: char| !c.is_ascii_alphanumeric())
            .map(|i| i + 1);
        match end {
            Some(end) if end > 1 && tail[end..].starts_with(';') => {
                let name = &tail[1..end];
                if matches!(name, "amp" | "lt" | "gt" | "quot" | "apos") {
                    out.push_str(&tail[..=end]);
                } else {
                    out.push('\u{a0}');
                }
                rest = &tail[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn parse(text: &str) -> anyhow::Result<roxmltree::Document<'_>> {
    let options = roxmltree::ParsingOptions {
        allow_dtd: true,
        ..Default::default()
    };
    roxmltree::Document::parse_with_options(text, options).map_err(|e| anyhow!("{e}"))
}

/// A chapter's markup, read once for several questions.
pub struct Chapter {
    text: String,
}

type Node<'a> = roxmltree::Node<'a, 'a>;

fn is_unread(node: Node) -> bool {
    matches!(node.tag_name().name(), "script" | "style" | "head")
}

/// The text a reader sees under a node, as (text node, length in characters),
/// in reading order. Runs of white space alone are layout, not text.
fn text_runs<'a>(node: Node<'a>, out: &mut Vec<(Node<'a>, usize)>) {
    for child in node.children() {
        if child.is_text() {
            let text = child.text().unwrap_or_default();
            if !text.trim().is_empty() {
                out.push((child, text.chars().count()));
            }
        } else if child.is_element() && !is_unread(child) {
            text_runs(child, out);
        }
    }
}

/// The path step for an element: its name, and its place among the
/// siblings of that name when there are several.
fn step(node: Node) -> String {
    let name = node.tag_name().name();
    let same = |n: &Node| n.is_element() && n.tag_name().name() == name;
    let Some(parent) = node.parent() else {
        return name.to_string();
    };
    if parent.children().filter(same).count() < 2 {
        return name.to_string();
    }
    let index = node.prev_siblings().filter(same).count();
    format!("{name}[{index}]")
}

impl Chapter {
    pub fn new(markup: &str) -> Self {
        Self {
            text: tame_entities(markup),
        }
    }

    fn with_body<T>(&self, f: impl FnOnce(Node) -> Option<T>) -> Option<T> {
        let doc = parse(&self.text).ok()?;
        let body = doc
            .root_element()
            .children()
            .find(|n| n.is_element() && n.tag_name().name() == "body")?;
        f(body)
    }

    /// The path of the element holding the text at this fraction (0 to 1)
    /// of the chapter, such as `/body/div/p[3]`.
    pub fn path_at(&self, progression: f64) -> Option<String> {
        self.with_body(|body| {
            let mut runs = Vec::new();
            text_runs(body, &mut runs);
            let total: usize = runs.iter().map(|(_, n)| n).sum();
            if total == 0 || progression.is_nan() || progression <= 0.0 {
                return Some("/body".to_string());
            }
            let target = (progression.min(1.0) * total as f64) as usize;
            let mut before = 0;
            let mut holder = runs.last()?.0;
            for (node, length) in &runs {
                if before + length > target {
                    holder = *node;
                    break;
                }
                before += length;
            }
            // Within the text: back to the start of the word, so the place
            // never lands inside one.
            let text = holder.text().unwrap_or_default();
            let chars: Vec<char> = text.chars().collect();
            let mut offset = target.saturating_sub(before).min(chars.len());
            while offset > 0 && !chars[offset - 1].is_whitespace() {
                offset -= 1;
            }
            let parent = holder.parent()?;
            let is_text = |n: &Node| n.is_text() && !n.text().unwrap_or_default().trim().is_empty();
            let text_step = if parent.children().filter(is_text).count() < 2 {
                format!("text().{offset}")
            } else {
                let index = holder.prev_siblings().filter(is_text).count();
                format!("text()[{index}].{offset}")
            };
            let mut steps: Vec<String> = vec![text_step];
            steps.extend(
                holder
                    .ancestors()
                    .filter(|n| n.is_element())
                    .take_while(|n| *n != body)
                    .map(step),
            );
            steps.push("body".into());
            steps.reverse();
            Some(format!("/{}", steps.join("/")))
        })
    }

    /// How far through the chapter (0 to 1) a path points. A path may end
    /// in a text step with a character offset (`/text()[2].15`). Steps that
    /// cannot be followed are left out, so the answer is then the start of
    /// the deepest element that was found.
    pub fn progression_of(&self, path: &str) -> Option<f64> {
        self.with_body(|body| {
            let mut runs = Vec::new();
            text_runs(body, &mut runs);
            let total: usize = runs.iter().map(|(_, n)| n).sum();
            if total == 0 {
                return Some(0.0);
            }
            let mut steps = path.split('/').filter(|s| !s.is_empty());
            if steps.next()? != "body" {
                return None;
            }
            let mut node = body;
            let mut extra = 0usize;
            for raw in steps {
                let (raw, offset) = match raw.rsplit_once('.') {
                    Some((head, tail)) if tail.chars().all(|c| c.is_ascii_digit()) => {
                        (head, tail.parse::<usize>().unwrap_or(0))
                    }
                    _ => (raw, 0),
                };
                let (name, index) = match raw.split_once('[') {
                    Some((name, rest)) => (
                        name,
                        rest.trim_end_matches(']').parse::<usize>().unwrap_or(1),
                    ),
                    None => (raw, 1),
                };
                let index = index.max(1);
                if name == "text()" {
                    let texts: Vec<Node> = node
                        .children()
                        .filter(|n| n.is_text() && !n.text().unwrap_or_default().trim().is_empty())
                        .collect();
                    if let Some(text) = texts.get(index - 1) {
                        node = *text;
                        extra = offset.min(text.text().unwrap_or_default().chars().count());
                    }
                    break;
                }
                let found = node
                    .children()
                    .filter(|n| n.is_element() && n.tag_name().name() == name)
                    .nth(index - 1);
                match found {
                    Some(child) => node = child,
                    None => break,
                }
            }
            let before: usize = runs
                .iter()
                .take_while(|(text, _)| text.id().get() < node.id().get())
                .map(|(_, n)| n)
                .sum();
            Some(((before + extra) as f64 / total as f64).clamp(0.0, 1.0))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = r#"<?xml version="1.0"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Skipped</title></head>
<body>
  <h1>Ten chars.</h1>
  <div>
    <p>aaaaaaaaaa</p>
    <p>bbbbb<em>ccccc</em></p>
    <p>dddddddd&nbsp;d</p>
  </div>
  <p>eeeeeeeeee</p>
</body></html>"#;

    #[test]
    fn paths_name_the_element_at_a_fraction() {
        let chapter = Chapter::new(PAGE);
        assert_eq!(chapter.path_at(0.0).unwrap(), "/body");
        assert_eq!(chapter.path_at(0.1).unwrap(), "/body/h1/text().4");
        assert_eq!(chapter.path_at(0.25).unwrap(), "/body/div/p[1]/text().0");
        assert_eq!(chapter.path_at(0.45).unwrap(), "/body/div/p[2]/text().0");
        assert_eq!(chapter.path_at(0.55).unwrap(), "/body/div/p[2]/em/text().0");
        assert_eq!(chapter.path_at(0.7).unwrap(), "/body/div/p[3]/text().0");
        assert_eq!(chapter.path_at(1.0).unwrap(), "/body/p/text().0");
    }

    #[test]
    fn a_path_stops_at_the_start_of_a_word() {
        let chapter = Chapter::new(
            "<html><body><p>one two three four</p><p>five <b>six</b> seven eight</p></body></html>",
        );
        // 38 characters; the 10th is inside "three".
        assert_eq!(chapter.path_at(0.26).unwrap(), "/body/p[1]/text().8");
        // Text either side of the bold word: two text steps, numbered.
        assert_eq!(chapter.path_at(0.8).unwrap(), "/body/p[2]/text()[2].1");
        let back = chapter.progression_of("/body/p[2]/text()[2].1").unwrap();
        assert!((back - 27.0 / 38.0).abs() < 1e-9, "{back}");
    }

    #[test]
    fn paths_turn_back_into_fractions() {
        let chapter = Chapter::new(PAGE);
        let at = |path: &str| chapter.progression_of(path).unwrap();
        assert_eq!(at("/body"), 0.0);
        assert_eq!(at("/body/h1/text().0"), 0.0);
        assert_eq!(at("/body/div/p[1]"), 0.2);
        assert_eq!(at("/body/div/p[2]/text().5"), 0.5);
        assert_eq!(at("/body/div/p[2]/em"), 0.5);
        assert_eq!(at("/body/p/text().5"), 0.9);
        // A step that does not exist stops at the last one that did.
        assert_eq!(at("/body/div/table/tr[4]"), 0.2);
        assert!(chapter.progression_of("/html/body").is_none());
        // Every path made is read back to a place at or before the target.
        for step in 0..=20 {
            let target = step as f64 / 20.0;
            let back = at(&chapter.path_at(target).unwrap());
            assert!(back <= target + 1e-9, "{target} came back as {back}");
            assert!(target - back <= 0.2 + 1e-9, "{target} came back as {back}");
        }
    }

    #[test]
    fn the_contents_page_is_read_with_its_depths() {
        let page = r##"<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>
            <nav epub:type="landmarks"><ol><li><a href="cover.xhtml">Cover</a></li></ol></nav>
            <nav epub:type="toc"><h1>Contents</h1><ol>
              <li><a href="../text/a%20b.xhtml">Part
                <i>One</i></a><ol><li><a href="c.xhtml#s2">Two</a></li></ol></li>
              <li><span>No link</span></li>
              <li><a href="#here">Here</a></li>
            </ol></nav></body></html>"##;
        let line = |title: &str, level, href: &str| (title.to_string(), level, href.to_string());
        assert_eq!(
            contents_of(&parse(page).unwrap(), "OEBPS/nav", "OEBPS/nav/nav.xhtml"),
            [
                line("Part One", 0, "OEBPS/text/a b.xhtml"),
                line("Two", 1, "OEBPS/nav/c.xhtml#s2"),
                line("Here", 0, "OEBPS/nav/nav.xhtml#here"),
            ]
        );
    }

    #[test]
    fn unknown_named_characters_do_not_stop_the_reader() {
        assert_eq!(
            tame_entities("a&nbsp;b &amp; c & d &#160;"),
            "a\u{a0}b &amp; c & d &#160;"
        );
    }
}

//! FB2 (FictionBook): one XML file with everything in it, common in Eastern
//! Europe.

use std::{
    collections::{HashMap, HashSet},
    io::{Cursor, Read},
};

use anyhow::Context;
use base64::Engine;
use roxmltree::{Document, Node, ParsingOptions};

use super::{
    markup::{self, escape, Keep, Page},
    picture_kind, Book, Line,
};

const STYLE: &str = "\
h1,h2,h3,h4,h5,h6{text-align:center}\
.epigraph{margin:1em 0 1em 30%;font-style:italic}\
.subtitle{text-align:center;font-weight:bold;margin:1em 0}\
.text-author{text-align:right;font-style:italic}\
.stanza{margin:1em 0 1em 2em}.v{margin:0;text-indent:0}\
.picture{text-align:center;text-indent:0}img{max-width:100%}";

pub fn read(bytes: Vec<u8>) -> anyhow::Result<Book> {
    let bytes = if bytes.starts_with(b"PK") {
        unzip(bytes)?
    } else {
        bytes
    };
    let text = decode(&bytes);
    let options = || ParsingOptions {
        allow_dtd: true,
        ..Default::default()
    };
    let mended;
    let document = match Document::parse_with_options(&text, options()) {
        Ok(document) => document,
        // Books typed in by hand have loose ends that a program for HTML can tie up.
        Err(_) => {
            mended = mend(&text);
            Document::parse_with_options(&mended, options()).context("it is not a tidy FB2")?
        }
    };
    let root = document
        .descendants()
        .find(|n| is(n, "FictionBook"))
        .context("it is not an FB2 book")?;
    Ok(make(root))
}

fn unzip(bytes: Vec<u8>) -> anyhow::Result<Vec<u8>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))?;
    let name = archive
        .file_names()
        .find(|n| n.to_ascii_lowercase().ends_with(".fb2"))
        .map(str::to_owned)
        .context("there is no FB2 book in it")?;
    let mut out = Vec::new();
    archive
        .by_name(&name)?
        .take(super::LARGEST)
        .read_to_end(&mut out)?;
    Ok(out)
}

/// The text of the file, in the encoding it says it is in.
fn decode(bytes: &[u8]) -> String {
    let start = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).into_owned();
    let named = start
        .split_once("encoding=")
        .and_then(|(_, rest)| {
            let quote = rest.chars().next()?;
            rest[1..].split(quote).next().map(str::to_owned)
        })
        .and_then(|name| encoding_rs::Encoding::for_label(name.as_bytes()));
    // One that begins with a mark of its own says so there.
    let text = named.unwrap_or(encoding_rs::UTF_8).decode(bytes).0;
    text.chars()
        .filter(|c| *c >= ' ' || matches!(c, '\t' | '\n' | '\r'))
        .collect()
}

/// A text with bare "&"s, tags left open or closed twice, as XML. The names
/// of the tags lose their capitals in it.
fn mend(text: &str) -> String {
    let from = text.find("<FictionBook").unwrap_or(0);
    // Two of its names mean something else in HTML, where they would be moved about.
    let text = text[from..]
        .replace(" l:href=", " href=")
        .replace(" xlink:href=", " href=")
        .replace("<title", "<fbtitle")
        .replace("</title", "</fbtitle")
        .replace("<image", "<fbimage")
        .replace("</image", "</fbimage")
        .replace("<body", "<fbbody")
        .replace("</body", "</fbbody")
        .replace("<table", "<fbtable")
        .replace("</table", "</fbtable");
    let page = Page {
        title: "",
        language: None,
        styles: &[],
    };
    let made = markup::to_xhtml(&text, &page, &mut |_, attrs| {
        for (name, _) in attrs.iter_mut() {
            if let Some((_, plain)) = name.split_once(':') {
                *name = plain.to_string();
            }
        }
        Keep::Yes
    });
    made.replace("<fb", "<").replace("</fb", "</")
}

fn is(node: &Node, name: &str) -> bool {
    node.is_element() && node.tag_name().name().eq_ignore_ascii_case(name)
}

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|n| is(n, name))
}

fn words(node: Node) -> String {
    let text: String = node
        .descendants()
        .filter(|n| n.is_text())
        .filter_map(|n| n.text())
        .collect::<Vec<_>>()
        .join(" ");
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn said(node: Node, name: &str) -> Option<String> {
    child(node, name).map(words).filter(|t| !t.is_empty())
}

/// Where a link leads: `l:href`, `xlink:href` or plain `href`.
fn target<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    node.attributes()
        .find(|a| a.name().rsplit(':').next() == Some("href"))
        .map(|a| a.value())
}

fn make(root: Node) -> Book {
    let mut book = Book::default();
    let about = child(root, "description");
    if let Some(info) = about.and_then(|d| child(d, "title-info")) {
        book.title = said(info, "book-title");
        book.language = said(info, "lang");
        book.published = child(info, "date").and_then(|d| {
            let exact = d.attribute("value").map(str::to_owned);
            exact.or_else(|| Some(words(d)).filter(|t| !t.is_empty()))
        });
        book.description = child(info, "annotation").map(|a| {
            let lines: Vec<String> = a.children().filter(|n| n.is_element()).map(words).collect();
            lines.join("\n")
        });
        for author in info.children().filter(|n| is(n, "author")) {
            let name: Vec<String> = ["first-name", "middle-name", "last-name"]
                .iter()
                .filter_map(|part| said(author, part))
                .collect();
            let name = if name.is_empty() {
                said(author, "nickname").unwrap_or_default()
            } else {
                name.join(" ")
            };
            if !name.is_empty() {
                book.authors.push(name);
            }
        }
        if let Some(series) = child(info, "sequence") {
            if let Some(name) = series.attribute("name").filter(|n| !n.trim().is_empty()) {
                let number = series
                    .attribute("number")
                    .and_then(|n| n.trim().parse().ok());
                book.series = Some((name.trim().to_string(), number));
            }
        }
    }
    if let Some(info) = about.and_then(|d| child(d, "publish-info")) {
        book.publisher = said(info, "publisher");
        book.identifier = said(info, "isbn").map(|isbn| format!("urn:isbn:{isbn}"));
    }

    let mut pictures: HashMap<String, String> = HashMap::new();
    for binary in root.children().filter(|n| is(n, "binary")) {
        let Some(id) = binary.attribute("id") else {
            continue;
        };
        let packed: String = binary
            .text()
            .unwrap_or_default()
            .chars()
            .filter(|c| !c.is_whitespace() && *c != '=')
            .collect();
        let engine = base64::engine::general_purpose::STANDARD_NO_PAD;
        let Ok(bytes) = engine.decode(packed) else {
            continue;
        };
        if let Some((ending, mime)) = picture_kind(&bytes) {
            let name = format!("image{:04}.{ending}", pictures.len());
            pictures.insert(id.to_string(), name.clone());
            book.other(name, mime, bytes);
        }
    }
    let cover = about
        .and_then(|d| d.descendants().find(|n| is(n, "coverpage")))
        .and_then(|c| c.descendants().find(|n| is(n, "image")))
        .and_then(target)
        .map(|t| t.trim_start_matches('#').to_string());
    book.cover = cover.and_then(|c| pictures.get(&c).cloned());

    // First what goes on which page, so that links know where they lead.
    let mut pages: Vec<Sheet> = Vec::new();
    for (index, body) in root.children().filter(|n| is(n, "body")).enumerate() {
        let notes = index > 0 && body.attribute("name").is_some();
        if notes {
            pages.push(Sheet {
                nodes: vec![body],
                level: 0,
                notes: true,
            });
        } else {
            cut(body, 0, &mut pages);
        }
    }
    let name = |page: usize| format!("part{page:04}.xhtml");
    let mut ids: HashMap<&str, String> = HashMap::new();
    let mut notes: HashSet<&str> = HashSet::new();
    for (index, page) in pages.iter().enumerate() {
        for node in page.nodes.iter().flat_map(|n| n.descendants()) {
            if let Some(id) = node.attribute("id") {
                ids.entry(id).or_insert_with(|| name(index));
                if page.notes {
                    notes.insert(id);
                }
            }
        }
    }
    let mut writer = Writer {
        out: String::new(),
        pictures: &pictures,
        ids: &ids,
        notes: &notes,
        marks: 0,
        contents: Vec::new(),
        file: String::new(),
        in_notes: false,
    };
    let title = book.title.clone().unwrap_or_default();
    let mut written = Vec::new();
    for (index, page) in pages.iter().enumerate() {
        writer.out.clear();
        writer.file = name(index);
        writer.in_notes = page.notes;
        for node in &page.nodes {
            if is(node, "section") {
                writer.section(*node, page.level);
            } else if is(node, "body") {
                writer.inside(*node, 0);
            } else {
                writer.block(*node, page.level);
            }
        }
        let about = Page {
            title: &title,
            language: book.language.as_deref(),
            styles: &["style.css"],
        };
        // Only to have it tidied in the one way.
        let html = format!("<body>{}</body>", writer.out);
        written.push((
            name(index),
            markup::to_xhtml(&html, &about, &mut |_, _| Keep::Yes),
        ));
    }
    book.contents = writer.contents;
    for (name, page) in written {
        book.page(name, page);
    }
    book.other("style.css", "text/css", STYLE.into());
    book
}

/// What goes on one page.
struct Sheet<'a, 'i> {
    nodes: Vec<Node<'a, 'i>>,
    level: usize,
    notes: bool,
}

/// A page for every section that holds text; one that holds sections has a
/// page for its own title.
fn cut<'a, 'i>(node: Node<'a, 'i>, level: usize, pages: &mut Vec<Sheet<'a, 'i>>) {
    let mut before = Vec::new();
    for each in node.children().filter(|n| n.is_element()) {
        if !is(&each, "section") {
            before.push(each);
            continue;
        }
        if !before.is_empty() {
            pages.push(Sheet {
                nodes: std::mem::take(&mut before),
                level: level.saturating_sub(1),
                notes: false,
            });
        }
        let parts = each.children().filter(|n| is(n, "section")).count();
        // Scenes of a chapter, with no name of their own, stay together.
        let named = each
            .children()
            .filter(|n| is(n, "section") && child(*n, "title").is_some())
            .count();
        if parts > 0 && named > 0 && level < 8 {
            cut(each, level + 1, pages);
        } else {
            pages.push(Sheet {
                nodes: vec![each],
                level,
                notes: false,
            });
        }
    }
    if !before.is_empty() {
        pages.push(Sheet {
            nodes: before,
            level: level.saturating_sub(1),
            notes: false,
        });
    }
}

struct Writer<'a> {
    out: String,
    pictures: &'a HashMap<String, String>,
    ids: &'a HashMap<&'a str, String>,
    notes: &'a HashSet<&'a str>,
    /// How many links have been given a name.
    marks: usize,
    contents: Vec<Line>,
    file: String,
    in_notes: bool,
}

impl Writer<'_> {
    fn id(node: Node) -> String {
        node.attribute("id")
            .map(|id| format!(" id=\"{}\"", escape(id)))
            .unwrap_or_default()
    }

    fn section(&mut self, node: Node, level: usize) {
        if self.in_notes {
            self.out
                .push_str(&format!("<aside epub:type=\"footnote\"{}>", Self::id(node)));
            self.inside(node, level);
            self.out.push_str("</aside>");
            return;
        }
        self.out.push_str(&format!("<section{}>", Self::id(node)));
        self.inside(node, level);
        self.out.push_str("</section>");
    }

    fn inside(&mut self, node: Node, level: usize) {
        for each in node.children() {
            if is(&each, "section") {
                self.section(each, level + 1);
            } else if each.is_element() {
                self.block(each, level);
            } else {
                self.line(each);
            }
        }
    }

    fn block(&mut self, node: Node, level: usize) {
        let id = Self::id(node);
        let name = node.tag_name().name().to_ascii_lowercase();
        match name.as_str() {
            "title" if self.in_notes && level > 0 => {
                self.out.push_str("<strong>");
                self.out.push_str(&escape(&words(node)));
                self.out.push_str("</strong> ");
            }
            "title" => {
                let text = words(node);
                if text.is_empty() {
                    return;
                }
                self.marks += 1;
                let mark = format!("title{}", self.marks);
                self.contents.push(Line {
                    title: text,
                    level,
                    href: format!("{}#{mark}", self.file),
                });
                let tag = format!("h{}", (level + 1).min(6));
                self.out.push_str(&format!("<{tag} id=\"{mark}\">"));
                let mut first = true;
                for each in node.children().filter(|n| is(n, "p")) {
                    if !std::mem::take(&mut first) {
                        self.out.push_str("<br/>");
                    }
                    self.lines(each);
                }
                self.out.push_str(&format!("</{tag}>"));
            }
            "p" => self.around("p", &id, node),
            "subtitle" => self.around("p", &format!("{id} class=\"subtitle\""), node),
            "text-author" => self.around("p", &format!("{id} class=\"text-author\""), node),
            "v" => self.around("p", &format!("{id} class=\"v\""), node),
            "date" => self.around("p", &id, node),
            "empty-line" => self.out.push_str("<p>\u{a0}</p>"),
            "epigraph" | "cite" | "poem" | "stanza" | "annotation" => {
                let tag = if name == "cite" { "blockquote" } else { "div" };
                self.out.push_str(&format!("<{tag}{id} class=\"{name}\">"));
                for each in node.children().filter(|n| n.is_element()) {
                    // Its title is no line of the contents.
                    if is(&each, "title") {
                        self.out.push_str("<p class=\"subtitle\">");
                        self.out.push_str(&escape(&words(each)));
                        self.out.push_str("</p>");
                    } else {
                        self.block(each, level);
                    }
                }
                self.out.push_str(&format!("</{tag}>"));
            }
            "image" => {
                self.out.push_str(&format!("<p{id} class=\"picture\">"));
                self.picture(node);
                self.out.push_str("</p>");
            }
            "table" => {
                self.out.push_str(&format!("<table{id}>"));
                for row in node.children().filter(|n| is(n, "tr")) {
                    self.out.push_str("<tr>");
                    for cell in row.children().filter(|n| n.is_element()) {
                        let tag = if is(&cell, "th") { "th" } else { "td" };
                        let mut about = String::new();
                        for name in ["colspan", "rowspan"] {
                            if let Some(value) = cell.attribute(name) {
                                about.push_str(&format!(" {name}=\"{}\"", escape(value)));
                            }
                        }
                        self.around(tag, &about, cell);
                    }
                    self.out.push_str("</tr>");
                }
                self.out.push_str("</table>");
            }
            _ => self.around("p", &id, node),
        }
    }

    fn around(&mut self, tag: &str, about: &str, node: Node) {
        self.out.push_str(&format!("<{tag}{about}>"));
        self.lines(node);
        self.out.push_str(&format!("</{tag}>"));
    }

    fn lines(&mut self, node: Node) {
        for each in node.children() {
            self.line(each);
        }
    }

    fn line(&mut self, node: Node) {
        if node.is_text() {
            self.out.push_str(&escape(node.text().unwrap_or_default()));
            return;
        }
        if !node.is_element() {
            return;
        }
        match node.tag_name().name().to_ascii_lowercase().as_str() {
            "strong" => self.around("strong", "", node),
            "emphasis" => self.around("em", "", node),
            "strikethrough" => self.around("s", "", node),
            "sub" => self.around("sub", "", node),
            "sup" => self.around("sup", "", node),
            "code" => self.around("code", "", node),
            "image" => self.picture(node),
            "a" => {
                let link = target(node).unwrap_or_default();
                let about = match link.strip_prefix('#') {
                    Some(id) => match self.ids.get(id) {
                        Some(file) => {
                            let note = node.attribute("type") == Some("note")
                                || self.notes.contains(id) && !self.in_notes;
                            let kind = if note { " epub:type=\"noteref\"" } else { "" };
                            format!(" href=\"{file}#{}\"{kind}", escape(id))
                        }
                        None => String::new(),
                    },
                    None if link.is_empty() => String::new(),
                    None => format!(" href=\"{}\"", escape(link)),
                };
                self.around("a", &about, node);
            }
            _ => self.lines(node),
        }
    }

    fn picture(&mut self, node: Node) {
        let name = target(node).and_then(|t| self.pictures.get(t.trim_start_matches('#')));
        if let Some(name) = name {
            let alt = node.attribute("alt").unwrap_or_default();
            self.out
                .push_str(&format!("<img src=\"{name}\" alt=\"{}\"/>", escape(alt)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PICTURE: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

    fn sample() -> String {
        format!(
            r##"<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0" xmlns:l="http://www.w3.org/1999/xlink">
<description><title-info><author><first-name>Anna</first-name><last-name>Reed</last-name></author>
<book-title>The Weir</book-title><annotation><p>About a river.</p></annotation><date value="1911-02-01">1911</date>
<coverpage><image l:href="#c.png"/></coverpage><lang>en</lang><sequence name="Rivers" number="2"/></title-info>
<publish-info><publisher>Mill Press</publisher></publish-info></description>
<body><title><p>The Weir</p></title><epigraph><p>For all.</p></epigraph>
<section><title><p>Part One</p></title>
<section id="s1"><title><p>Chapter 1</p><p>The Bank</p></title><p>It <emphasis>was</emphasis> &amp; is<a l:href="#n1" type="note">[1]</a>.</p>
<poem><stanza><v>One line</v><v>and two</v></stanza></poem></section>
<section><title><p>Chapter 2</p></title><p>See <a l:href="#s1">there</a>.</p><image l:href="#c.png"/></section></section></body>
<body name="notes"><title><p>Notes</p></title><section id="n1"><title><p>1</p></title><p>A note.</p></section></body>
<binary id="c.png" content-type="image/png">{PICTURE}</binary></FictionBook>"##
        )
    }

    fn page(book: &Book, at: usize) -> String {
        String::from_utf8(
            book.files
                .iter()
                .filter(|f| f.read)
                .nth(at)
                .unwrap()
                .bytes
                .clone(),
        )
        .unwrap()
    }

    fn check(book: &Book) {
        assert_eq!(book.title.as_deref(), Some("The Weir"));
        assert_eq!(book.authors, ["Anna Reed"]);
        assert_eq!(book.series, Some(("Rivers".into(), Some(2.0))));
        assert_eq!(book.cover.as_deref(), Some("image0000.png"));
        let lines: Vec<(usize, &str)> = book
            .contents
            .iter()
            .map(|l| (l.level, l.title.as_str()))
            .collect();
        assert_eq!(
            lines,
            [
                (0, "The Weir"),
                (0, "Part One"),
                (1, "Chapter 1 The Bank"),
                (1, "Chapter 2"),
                (0, "Notes")
            ]
        );
        let first = page(book, 2);
        assert!(
            first.contains(
                "<em>was</em> &amp; is<a href=\"part0004.xhtml#n1\" epub:type=\"noteref\">[1]</a>"
            ),
            "{first}"
        );
        assert!(page(book, 3).contains("href=\"part0002.xhtml#s1\""));
        assert!(page(book, 3).contains("<img src=\"image0000.png\""));
        assert!(page(book, 4).contains("<aside epub:type=\"footnote\" id=\"n1\">"));
    }

    #[test]
    fn a_book_is_cut_into_its_chapters() {
        check(&read(sample().into_bytes()).unwrap());
    }

    #[test]
    fn an_untidy_book_and_one_in_a_zip() {
        let untidy = sample().replace("A note.</p>", "A note, 1 < 2 & more.");
        let book = read(untidy.into_bytes()).unwrap();
        check(&book);
        assert!(page(&book, 4).contains("&amp; more."));

        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file("weir.fb2", zip::write::SimpleFileOptions::default())
            .unwrap();
        std::io::Write::write_all(&mut zip, sample().as_bytes()).unwrap();
        check(&read(zip.finish().unwrap().into_inner()).unwrap());
        assert!(read(b"not a book".to_vec()).is_err());
    }

    #[test]
    fn other_alphabets() {
        let text = "<?xml version=\"1.0\" encoding=\"windows-1251\"?><FictionBook><body><section><p>Река</p></section></body></FictionBook>";
        let bytes = encoding_rs::WINDOWS_1251.encode(text).0.into_owned();
        assert!(page(&read(bytes).unwrap(), 0).contains("Река"));
    }
}

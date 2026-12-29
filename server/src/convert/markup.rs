//! Untidy HTML made into the tidy XHTML an EPUB is made of.

use html5ever::{local_name, ns, parse_document, tendril::TendrilSink, ParseOpts};
use markup5ever_rcdom::{Handle, NodeData, RcDom};

pub type Attributes = Vec<(String, String)>;

/// What becomes of an element.
#[derive(PartialEq)]
pub enum Keep {
    Yes,
    /// Its contents stay, without it.
    Inside,
    No,
}

const VOID: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];

pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if !allowed(c) => {}
            c => out.push(c),
        }
    }
    out
}

/// XML has no room for most control characters, however they are written.
fn allowed(c: char) -> bool {
    matches!(c, '\t' | '\n' | '\r') || (c >= ' ' && !matches!(c, '\u{fffe}' | '\u{ffff}'))
}

/// `<a id="x"/>` is a whole element in XHTML and an open tag in HTML. Written
/// out in full it is the same in both.
pub fn write_out_closed(markup: &str) -> String {
    let mut out = String::with_capacity(markup.len() + 64);
    let mut rest = markup;
    while let Some(at) = rest.find('<') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some(comment) = rest.strip_prefix("<!--") {
            let end = comment.find("-->").map_or(rest.len(), |e| e + 7);
            out.push_str(&rest[..end]);
            rest = &rest[end..];
            continue;
        }
        let end = tag_end(rest.as_bytes());
        let tag = &rest[..end];
        rest = &rest[end..];
        let inside = tag.strip_suffix("/>").and_then(|t| t.strip_prefix('<'));
        let name = inside
            .and_then(|t| t.split(|c: char| c.is_whitespace() || c == '/').next())
            .filter(|n| n.starts_with(|c: char| c.is_ascii_alphabetic()));
        match (inside, name) {
            (Some(inside), Some(name)) if !VOID.contains(&name.to_ascii_lowercase().as_str()) => {
                out.push('<');
                out.push_str(inside);
                out.push_str("></");
                out.push_str(name);
                out.push('>');
            }
            _ => out.push_str(tag),
        }
    }
    out.push_str(rest);
    out
}

/// Where the tag that begins these bytes ends: past its `>`, and past any in
/// its attributes.
pub fn tag_end(bytes: &[u8]) -> usize {
    let mut quote = None;
    let mut before = 0u8;
    for (at, &b) in bytes.iter().enumerate().skip(1) {
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            // Only after an equals sign: an apostrophe elsewhere opens nothing.
            None if (b == b'"' || b == b'\'') && before == b'=' => quote = Some(b),
            None if b == b'>' => return at + 1,
            None => {}
        }
        if !b.is_ascii_whitespace() {
            before = b;
        }
    }
    // A quote that is never closed: the first `>` will have to do.
    bytes
        .iter()
        .position(|b| *b == b'>')
        .map_or(bytes.len(), |at| at + 1)
}

/// Whether this can name an XML element or attribute, going by the letters
/// every one of them uses.
fn is_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

pub struct Page<'a> {
    pub title: &'a str,
    pub language: Option<&'a str>,
    /// Style sheets every page has, as paths beside it.
    pub styles: &'a [&'a str],
}

/// Writes a page of HTML, or a piece of one, as XHTML. `change` sees every
/// element and may alter its attributes.
pub fn to_xhtml(
    html: &str,
    page: &Page,
    change: &mut dyn FnMut(&str, &mut Attributes) -> Keep,
) -> String {
    let html = write_out_closed(html);
    let dom = parse_document(RcDom::default(), ParseOpts::default()).one(html.as_str());
    let mut head = String::new();
    let mut body = String::from("<body></body>");
    let mut root = Attributes::new();
    for node in dom.document.children.borrow().iter() {
        let NodeData::Element { name, attrs, .. } = &node.data else {
            continue;
        };
        if name.local != local_name!("html") {
            continue;
        }
        for attr in attrs.borrow().iter() {
            if matches!(&*attr.name.local, "dir" | "class" | "style" | "id") {
                root.push((attr.name.local.to_string(), attr.value.to_string()));
            }
        }
        for part in node.children.borrow().iter() {
            match &part.data {
                NodeData::Element { name, .. } if name.local == local_name!("head") => {
                    for each in part.children.borrow().iter() {
                        let NodeData::Element { name, attrs, .. } = &each.data else {
                            continue;
                        };
                        let viewport = attrs
                            .borrow()
                            .iter()
                            .any(|a| &*a.name.local == "name" && &*a.value == "viewport");
                        let sheet = attrs.borrow().iter().any(|a| {
                            &*a.name.local == "rel"
                                && a.value.to_ascii_lowercase().contains("stylesheet")
                        });
                        if &*name.local == "style" || sheet || viewport {
                            write(each.clone(), &mut head, change);
                        }
                    }
                }
                NodeData::Element { name, .. } if name.local == local_name!("body") => {
                    body.clear();
                    write(part.clone(), &mut body, change);
                }
                _ => {}
            }
        }
    }
    let mut out = String::with_capacity(body.len() + 512);
    out.push_str("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!DOCTYPE html>\n");
    out.push_str(
        "<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\"",
    );
    if let Some(language) = page.language {
        let language = escape(language);
        out.push_str(&format!(" lang=\"{language}\" xml:lang=\"{language}\""));
    }
    for (name, value) in &root {
        out.push_str(&format!(" {name}=\"{}\"", escape(value)));
    }
    out.push_str(&format!("><head><title>{}</title>", escape(page.title)));
    for style in page.styles {
        out.push_str(&format!(
            "<link rel=\"stylesheet\" type=\"text/css\" href=\"{}\"/>",
            escape(style)
        ));
    }
    out.push_str(&head);
    out.push_str("</head>");
    out.push_str(&body);
    out.push_str("</html>");
    out
}

enum Step {
    Open(Handle),
    Close(String),
}

/// Not by calling itself: old Kindle books open thousands of tags inside each
/// other and close none.
fn write(node: Handle, out: &mut String, change: &mut dyn FnMut(&str, &mut Attributes) -> Keep) {
    let mut steps = vec![Step::Open(node)];
    while let Some(step) = steps.pop() {
        let node = match step {
            Step::Close(name) => {
                out.push_str("</");
                out.push_str(&name);
                out.push('>');
                continue;
            }
            Step::Open(node) => node,
        };
        match &node.data {
            NodeData::Text { contents } => out.push_str(&escape(&contents.borrow())),
            NodeData::Element { name, attrs, .. } => {
                let tag = name.local.to_string();
                if tag == "script" {
                    continue;
                }
                let mut given = Attributes::new();
                for attr in attrs.borrow().iter() {
                    let local = attr.name.local.to_string();
                    let full = if attr.name.ns == ns!(xlink) {
                        // The older way to write a link in a picture; said the new way below.
                        "href".to_string()
                    } else if attr.name.ns == ns!(xml) {
                        format!("xml:{local}")
                    } else {
                        local
                    };
                    let plain = full
                        .strip_prefix("xml:")
                        .or(full.strip_prefix("epub:"))
                        .unwrap_or(&full);
                    let space = full.starts_with("xmlns") || full.starts_with("on");
                    if is_name(plain) && !space && !given.iter().any(|(n, _)| *n == full) {
                        given.push((full, attr.value.to_string()));
                    }
                }
                let keep = if is_name(&tag) {
                    change(&tag, &mut given)
                } else {
                    Keep::Inside
                };
                if keep == Keep::No {
                    continue;
                }
                if keep == Keep::Yes {
                    out.push('<');
                    out.push_str(&tag);
                    if tag == "svg" {
                        out.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
                        out.push_str(" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
                    } else if tag == "math" {
                        out.push_str(" xmlns=\"http://www.w3.org/1998/Math/MathML\"");
                    } else if name.ns == ns!(html) && inside_foreign(&node) {
                        out.push_str(" xmlns=\"http://www.w3.org/1999/xhtml\"");
                    }
                    for (attribute, value) in &given {
                        let attribute = match (attribute.as_str(), name.ns == ns!(svg)) {
                            ("href", true) => "xlink:href",
                            (other, _) => other,
                        };
                        out.push_str(&format!(" {attribute}=\"{}\"", escape(value)));
                    }
                    if name.ns == ns!(html) && VOID.contains(&tag.as_str()) {
                        out.push_str("/>");
                        continue;
                    }
                    out.push('>');
                    steps.push(Step::Close(tag));
                }
                for child in node.children.borrow().iter().rev() {
                    steps.push(Step::Open(child.clone()));
                }
            }
            _ => {}
        }
    }
}

fn inside_foreign(node: &Handle) -> bool {
    let parent = node.parent.take();
    let up = parent.as_ref().and_then(|p| p.upgrade());
    node.parent.set(parent);
    up.is_some_and(|p| matches!(&p.data, NodeData::Element { name, .. } if name.ns != ns!(html)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tidy(html: &str) -> String {
        let page = Page {
            title: "A & B",
            language: Some("en"),
            styles: &[],
        };
        let out = to_xhtml(html, &page, &mut |_, _| Keep::Yes);
        let options = roxmltree::ParsingOptions {
            allow_dtd: true,
            ..Default::default()
        };
        roxmltree::Document::parse_with_options(&out, options)
            .unwrap_or_else(|e| panic!("{e}: {out}"));
        let from = out.find("<body").unwrap();
        out[from..out.len() - "</html>".len()].to_string()
    }

    #[test]
    fn untidy_markup_comes_out_tidy() {
        assert_eq!(
            tidy("<p>One<br>two & three<p align=center>four &nbsp;<mbp:x>five</mbp:x>"),
            "<body><p>One<br/>two &amp; three</p><p align=\"center\">four \u{a0}five</p></body>"
        );
        assert_eq!(
            tidy(
                "<html><head><title/><script/></head><body><a id='x'/>Text <p/>after</body></html>"
            ),
            "<body><a id=\"x\"></a>Text <p></p>after</body>"
        );
        assert_eq!(
            tidy("<p title=\"a > b\" on5='x' 1bad=2>it's &#1; \u{1}here</p>"),
            "<body><p title=\"a &gt; b\">it's  here</p></body>"
        );
        assert!(
            tidy("<svg viewBox='0 0 1 1'><image xlink:href='a.jpg'/></svg>")
                .contains("viewBox=\"0 0 1 1\"><image xlink:href=\"a.jpg\"></image></svg>")
        );
        assert_eq!(tidy(""), "<body></body>");
    }

    #[test]
    fn tags_that_are_never_closed_do_not_fill_the_stack() {
        let deep = "<font size=2><i>x ".repeat(20_000);
        assert!(tidy(&deep).contains("x "));
    }
}

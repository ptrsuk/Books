//! Metadata files that sit beside a book and override what is embedded in
//! it: Audiobookshelf's `metadata.json`, Calibre's `metadata.opf`, and the
//! plain `desc.txt` / `reader.txt` convention.

use std::{fs, path::Path};

use serde::Deserialize;

use super::extract::Extracted;

const MAX_SIDECAR_BYTES: u64 = 4 * 1024 * 1024;

fn read_text(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_SIDECAR_BYTES {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Some(
        String::from_utf8_lossy(&bytes)
            .trim_start_matches('\u{feff}')
            .to_string(),
    )
}

fn clean(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn clean_list(items: Vec<String>) -> Vec<String> {
    items.iter().filter_map(|s| clean(s)).collect()
}

/// "Discworld #3" -> ("Discworld", Some(3.0))
fn split_series(s: &str) -> (String, Option<f64>) {
    match s.rsplit_once('#') {
        Some((name, index)) if index.trim().parse::<f64>().is_ok() => {
            (name.trim().to_string(), index.trim().parse().ok())
        }
        _ => (s.trim().to_string(), None),
    }
}

// ---------------------------------------------------------- metadata.json

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct AbsMetadata {
    title: Option<String>,
    subtitle: Option<String>,
    authors: Vec<String>,
    narrators: Vec<String>,
    series: Vec<String>,
    published_year: Option<serde_json::Value>,
    published_date: Option<String>,
    publisher: Option<String>,
    description: Option<String>,
    isbn: Option<String>,
    asin: Option<String>,
    language: Option<String>,
}

fn apply_json(text: &str, out: &mut Extracted) -> bool {
    let Ok(meta) = serde_json::from_str::<AbsMetadata>(text) else {
        return false;
    };
    let set = |target: &mut Option<String>, value: Option<String>| {
        if let Some(v) = value.as_deref().and_then(clean) {
            *target = Some(v);
        }
    };
    set(&mut out.title, meta.title);
    let _ = meta.subtitle;
    set(&mut out.description, meta.description);
    set(&mut out.publisher, meta.publisher);
    set(&mut out.language, meta.language);
    let year = meta.published_year.and_then(|y| match y {
        serde_json::Value::String(s) => Some(s),
        serde_json::Value::Number(n) => Some(n.to_string()),
        _ => None,
    });
    set(&mut out.published, meta.published_date.or(year));
    set(
        &mut out.identifier,
        meta.isbn.filter(|s| !s.trim().is_empty()).or(meta.asin),
    );
    let authors = clean_list(meta.authors);
    if !authors.is_empty() {
        out.authors = authors;
    }
    let narrators = clean_list(meta.narrators);
    if !narrators.is_empty() {
        out.narrators = narrators;
    }
    if let Some(first) = meta.series.first().and_then(|s| clean(s)) {
        let (name, index) = split_series(&first);
        out.series = Some(name);
        out.series_index = index;
    }
    true
}

// ----------------------------------------------------------- metadata.opf

fn apply_opf(text: &str, out: &mut Extracted) -> bool {
    let Ok(doc) = roxmltree::Document::parse(text) else {
        return false;
    };
    let Some(metadata) = doc
        .descendants()
        .find(|n| n.has_tag_name("metadata") || n.tag_name().name() == "metadata")
    else {
        return false;
    };
    // Attributes such as opf:role are matched by local name, whatever prefix
    // the file uses.
    let attr = |node: roxmltree::Node, name: &str| -> Option<String> {
        node.attributes()
            .find(|a| a.name() == name)
            .map(|a| a.value().to_string())
    };
    let mut authors = Vec::new();
    let mut narrators = Vec::new();
    let mut identifiers: Vec<(Option<String>, String)> = Vec::new();
    let mut series_index = None;
    for node in metadata.children().filter(|n| n.is_element()) {
        let text = node.text().and_then(clean);
        match node.tag_name().name() {
            "title" => out.title = text.or(out.title.take()),
            "description" => out.description = text.or(out.description.take()),
            "publisher" => out.publisher = text.or(out.publisher.take()),
            "language" => out.language = text.or(out.language.take()),
            "date" => out.published = text.or(out.published.take()),
            "creator" => {
                let role = attr(node, "role").map(|r| r.to_ascii_lowercase());
                match (text, role.as_deref()) {
                    (Some(name), None | Some("aut")) => authors.push(name),
                    (Some(name), Some("nrt")) => narrators.push(name),
                    _ => {}
                }
            }
            "identifier" => {
                if let Some(value) = text {
                    identifiers.push((attr(node, "scheme").map(|s| s.to_ascii_lowercase()), value));
                }
            }
            "meta" => {
                let content = attr(node, "content").as_deref().and_then(clean);
                match (attr(node, "name").as_deref(), content) {
                    (Some("calibre:series"), Some(series)) => out.series = Some(series),
                    (Some("calibre:series_index"), Some(index)) => {
                        series_index = index.parse().ok()
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
    if !authors.is_empty() {
        out.authors = authors;
    }
    if !narrators.is_empty() {
        out.narrators = narrators;
    }
    if out.series.is_some() && series_index.is_some() {
        out.series_index = series_index;
    }
    let pick = |scheme: &str| {
        identifiers
            .iter()
            .find(|(s, _)| s.as_deref() == Some(scheme))
            .map(|(_, v)| v.clone())
    };
    if let Some(id) = pick("isbn")
        .or_else(|| pick("asin"))
        .or_else(|| pick("amazon"))
    {
        out.identifier = Some(id);
    }
    true
}

/// Overlay whatever sidecar files `dir` holds onto `out`. The more specific
/// formats win: `metadata.json`, then `metadata.opf`; `desc.txt` and
/// `reader.txt` only fill gaps.
pub fn apply(dir: &Path, out: &mut Extracted) {
    let json = read_text(&dir.join("metadata.json")).is_some_and(|t| apply_json(&t, out));
    if !json {
        if let Some(text) = read_text(&dir.join("metadata.opf")) {
            apply_opf(&text, out);
        }
    }
    if out.description.is_none() {
        out.description = read_text(&dir.join("desc.txt")).as_deref().and_then(clean);
    }
    if out.narrators.is_empty() {
        if let Some(reader) = read_text(&dir.join("reader.txt")) {
            out.narrators = reader.lines().filter_map(clean).collect();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audiobookshelf_json_overrides_tags() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("metadata.json"),
            r#"{"title":"Guards! Guards!","authors":["Terry Pratchett"],"narrators":["Jon Culshaw"],
                "series":["Discworld #8"],"publishedYear":"2023","description":"Dragons.",
                "isbn":"","asin":"B0ABC","genres":["Fantasy"],"explicit":false}"#,
        )
        .unwrap();
        fs::write(dir.path().join("reader.txt"), "Someone Else").unwrap();
        let mut out = Extracted {
            title: Some("guards_guards_disc1".into()),
            authors: vec!["Unknown Artist".into()],
            language: Some("en".into()),
            ..Default::default()
        };
        apply(dir.path(), &mut out);
        assert_eq!(out.title.as_deref(), Some("Guards! Guards!"));
        assert_eq!(out.authors, ["Terry Pratchett"]);
        assert_eq!(out.narrators, ["Jon Culshaw"]);
        assert_eq!(out.series.as_deref(), Some("Discworld"));
        assert_eq!(out.series_index, Some(8.0));
        assert_eq!(out.published.as_deref(), Some("2023"));
        assert_eq!(out.identifier.as_deref(), Some("B0ABC"));
        assert_eq!(
            out.language.as_deref(),
            Some("en"),
            "absent fields keep the embedded value"
        );
    }

    #[test]
    fn calibre_opf() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("metadata.opf"),
            r#"<?xml version='1.0' encoding='utf-8'?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uuid_id" version="2.0">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:identifier opf:scheme="calibre" id="calibre_id">12</dc:identifier>
    <dc:identifier opf:scheme="ISBN">9780575094185</dc:identifier>
    <dc:title>The Lies of Locke Lamora</dc:title>
    <dc:creator opf:file-as="Lynch, Scott" opf:role="aut">Scott Lynch</dc:creator>
    <dc:creator opf:role="nrt">Michael Page</dc:creator>
    <dc:creator opf:role="ill">Some Illustrator</dc:creator>
    <dc:description>&lt;p&gt;Thieves.&lt;/p&gt;</dc:description>
    <dc:language>eng</dc:language>
    <meta name="calibre:series" content="Gentleman Bastard"/>
    <meta name="calibre:series_index" content="1.0"/>
  </metadata>
</package>"#,
        )
        .unwrap();
        let mut out = Extracted::default();
        apply(dir.path(), &mut out);
        assert_eq!(out.title.as_deref(), Some("The Lies of Locke Lamora"));
        assert_eq!(out.authors, ["Scott Lynch"]);
        assert_eq!(out.narrators, ["Michael Page"]);
        assert_eq!(out.series.as_deref(), Some("Gentleman Bastard"));
        assert_eq!(out.series_index, Some(1.0));
        assert_eq!(out.identifier.as_deref(), Some("9780575094185"));
        assert_eq!(out.description.as_deref(), Some("<p>Thieves.</p>"));
    }

    #[test]
    fn text_files_fill_gaps_and_junk_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("metadata.json"), "{ not json").unwrap();
        fs::write(dir.path().join("metadata.opf"), "<not xml").unwrap();
        fs::write(dir.path().join("desc.txt"), "\u{feff}A fine book.\n").unwrap();
        fs::write(
            dir.path().join("reader.txt"),
            "First Reader\nSecond Reader\n",
        )
        .unwrap();
        let mut out = Extracted {
            title: Some("Kept".into()),
            ..Default::default()
        };
        apply(dir.path(), &mut out);
        assert_eq!(out.title.as_deref(), Some("Kept"));
        assert_eq!(out.description.as_deref(), Some("A fine book."));
        assert_eq!(out.narrators, ["First Reader", "Second Reader"]);

        let empty = tempfile::tempdir().unwrap();
        let mut untouched = Extracted::default();
        apply(empty.path(), &mut untouched);
        assert!(untouched.title.is_none());
    }

    #[test]
    fn series_strings() {
        assert_eq!(
            split_series("Discworld #8"),
            ("Discworld".into(), Some(8.0))
        );
        assert_eq!(split_series("Dune #1.5"), ("Dune".into(), Some(1.5)));
        assert_eq!(
            split_series("Catch #22 Club"),
            ("Catch #22 Club".into(), None)
        );
        assert_eq!(split_series("Plain"), ("Plain".into(), None));
    }
}

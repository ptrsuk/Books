// Awkward EPUBs for the browser tests: a fixed-layout picture book, one that
// reads right to left, one set in vertical lines, one whose single chapter is
// several megabytes, and one whose styles try to break the page.
//
//   node e2e/edge-books.mjs <folder>     (also called by make-library.mjs)

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { zipSync, strToU8 } from "fflate";

export const page = (title, body, { head = "", lang = "en", dir = "" } = {}) => `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="${lang}" xml:lang="${lang}"${dir ? ` dir="${dir}"` : ""}><head><title>${title}</title>${head}</head>
<body>${body}</body></html>`;

/** Packs chapters ({ name, title, html }) and extra files into an EPUB. */
export function epub({ id, title, author, lang = "en", chapters, extra = {}, metadata = "", spine = "", manifest = "" }) {
  const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id" prefix="rendition: http://www.idpf.org/vocab/rendition/#">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:5b1c2d3e-0000-4000-8000-0000000ed${id}</dc:identifier>
<dc:title>${title}</dc:title><dc:creator>${author}</dc:creator><dc:language>${lang}</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>${metadata}
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${chapters.map((each, index) => `<item id="c${index + 1}" href="${each.name}" media-type="${each.type ?? "application/xhtml+xml"}"/>`).join("\n")}${manifest}
</manifest>
<spine${spine}>${chapters.map((_, index) => `<itemref idref="c${index + 1}"/>`).join("")}</spine>
</package>`;
  const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
${chapters.map((each) => `<li><a href="${each.name}">${each.title}</a></li>`).join("\n")}
</ol></nav></body></html>`;
  const files = {
    mimetype: [strToU8("application/epub+zip"), { level: 0 }],
    "META-INF/container.xml": strToU8(
      `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
    ),
    "OEBPS/content.opf": strToU8(opf),
    "OEBPS/nav.xhtml": strToU8(nav),
  };
  for (const each of chapters) files[`OEBPS/${each.name}`] = strToU8(each.html);
  for (const [name, text] of Object.entries(extra)) files[`OEBPS/${name}`] = strToU8(text);
  return zipSync(files);
}

// ------------------------------------------------------- fixed layout
const PLATES = ["Spring flood", "Summer shallows", "Autumn mist", "Winter ice", "The weir", "The estuary"];
const HUES = [205, 150, 30, 260, 340, 95];
const plates = () =>
  epub({
    id: "001",
    title: "River Plates",
    author: "Edge Cases",
    metadata: `<meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">auto</meta>`,
    chapters: PLATES.map((name, index) => ({
      name: `plate${index + 1}.xhtml`,
      title: `Plate ${index + 1}. ${name}`,
      html: page(
        name,
        `<div class="plate" style="background:hsl(${HUES[index]} 55% 82%)"><h1>Plate ${index + 1}</h1><p class="name">${name}</p><p class="corner">bottom corner ${index + 1}</p></div>`,
        {
          head: `<meta name="viewport" content="width=600, height=800"/><style>
html, body { margin: 0; width: 600px; height: 800px; overflow: hidden; }
.plate { position: absolute; inset: 0; font-family: Georgia, serif; }
h1 { position: absolute; top: 90px; left: 60px; margin: 0; font-size: 64px; }
.name { position: absolute; top: 380px; left: 60px; font-size: 34px; margin: 0; }
.corner { position: absolute; right: 24px; bottom: 20px; margin: 0; font-size: 18px; }
</style>`,
        },
      ),
    })),
  });

// ------------------------------------------------------ right to left
const ARABIC = [
  "النهر يجري ببطء نحو البحر، ولا شيء في الوادي يستعجل.",
  "وقف مالك الحزين حيث كان الطريق، ينتظر الماء أن يهدأ.",
  "عدّت القوارب مرتين، وفي كل مرة نقص واحد.",
  "حارس الهويس يتذكر الفيضان القديم ويكتب عنه في المساء.",
];
const rightToLeft = () =>
  epub({
    id: "002",
    title: "Kitab al-Nahr",
    author: "Edge Cases",
    lang: "ar",
    spine: ` page-progression-direction="rtl"`,
    chapters: ["الفصل الأول", "الفصل الثاني", "الفصل الثالث"].map((name, index) => ({
      name: `fasl${index + 1}.xhtml`,
      title: name,
      html: page(
        name,
        `<h1>${name}</h1>\n` +
          Array.from({ length: 60 }, (_, paragraph) => `<p>${ARABIC.map((_, line) => ARABIC[(paragraph + line + index) % 4]).join(" ")}</p>`).join("\n"),
        { lang: "ar", dir: "rtl" },
      ),
    })),
  });

// ------------------------------------------------------ vertical lines
const JAPANESE = [
  "川はゆっくりと海へ流れ、谷では何も急がない。",
  "青鷺は道のあったところに立ち、水が静まるのを待っていた。",
  "彼女は舟を二度数えたが、どちらも一艘足りなかった。",
  "水門の番人は昔の洪水を思い出し、夕方にそれを書きとめる。",
];
const vertical = () =>
  epub({
    id: "003",
    title: "Kawa no Hon",
    author: "Edge Cases",
    lang: "ja",
    spine: ` page-progression-direction="rtl"`,
    manifest: `\n<item id="css" href="tate.css" media-type="text/css"/>`,
    extra: {
      "tate.css": `html { -epub-writing-mode: vertical-rl; -webkit-writing-mode: vertical-rl; writing-mode: vertical-rl; }\nh1 { font-size: 1.4em; }\np { margin: 0; text-indent: 1em; }\n`,
    },
    chapters: ["第一章", "第二章", "第三章"].map((name, index) => ({
      name: `sho${index + 1}.xhtml`,
      title: name,
      html: page(
        name,
        `<h1>${name}</h1>\n` +
          Array.from({ length: 50 }, (_, paragraph) => `<p>${JAPANESE.map((_, line) => JAPANESE[(paragraph + line + index) % 4]).join("")}</p>`).join("\n"),
        { lang: "ja", head: `<link rel="stylesheet" type="text/css" href="tate.css"/>` },
      ),
    })),
  });

// ------------------------------------------------- one enormous chapter
const WORDS = ["river", "heron", "towpath", "weir", "lantern", "ferry", "reeds", "mill", "flood", "bridge", "otter", "dusk"];
const enormous = () => {
  const paragraphs = [];
  // About three megabytes of text in one file: a long novel with no chapter breaks.
  for (let paragraph = 0; paragraph < 9000; paragraph += 1) {
    const words = [];
    for (let word = 0; word < 48; word += 1) words.push(WORDS[(paragraph * 7 + word * 5 + ((paragraph * word) % 11)) % 12]);
    const marker = paragraph % 1000 === 0 ? `<b>Milestone ${paragraph / 1000}.</b> ` : "";
    paragraphs.push(`<p>${marker}Paragraph ${paragraph + 1}: ${words.join(" ")}.</p>`);
  }
  paragraphs.push(`<p id="last">The very last line of the enormous chapter.</p>`);
  return epub({
    id: "004",
    title: "One Enormous Chapter",
    author: "Edge Cases",
    chapters: [
      { name: "front.xhtml", title: "Before", html: page("Before", `<h1>Before</h1><p>A short page before the long one.</p>`) },
      { name: "all.xhtml", title: "Everything", html: page("Everything", `<h1>Everything</h1>\n${paragraphs.join("\n")}`) },
      { name: "back.xhtml", title: "After", html: page("After", `<h1>After</h1><p>A short page after the long one.</p>`) },
    ],
  });
};

// ------------------------------------------------------- careless styles
// What careless conversion tools really leave behind: files that are not
// there, rules that never close, sizes fixed for one paper size, black on
// white spelled out, and a page told not to scroll.
const BROKEN_CSS = `@charset "utf-8";
@import url("missing.css");
@font-face { font-family: "Gone"; src: url("fonts/gone.woff2"); }
html, body { height: 100%; overflow: hidden; }
body { width: 1100px; margin: 0 0 0 80px; padding: 0 40px; color: #000000; background-color: #ffffff;
  font-family: "Gone", serif; font-size: 11px; line-height: 12px; }
p { color: #000; font-size: 11px; text-align: justify; }
p.plate { width: 1400px; border: 1px solid #000; }
table { width: 1300px; }
pre { white-space: pre; }
img { width: 1500px; max-width: none; }
.unclosed { color: red; margin: 10px
p.after { letter-spacing: 3em }
}}} garbage ;;; { : }
@media screen and (min-width: 1px { p { display: none } }
h1 { font-size: 14px`;
const careless = () =>
  epub({
    id: "005",
    title: "Careless Styles",
    author: "Edge Cases",
    manifest: `\n<item id="css" href="broken.css" media-type="text/css"/>`,
    extra: { "broken.css": BROKEN_CSS },
    chapters: [1, 2].map((number) => ({
      name: `part${number}.xhtml`,
      title: `Part ${number}`,
      html: page(
        `Part ${number}`,
        `<h1>Part ${number}</h1>\n` +
          Array.from(
            { length: 40 },
            (_, paragraph) =>
              `<p${paragraph % 9 === 4 ? ' class="plate"' : ""}>Careless paragraph ${paragraph + 1} of part ${number}: the styles of this book fix its width for a sheet of paper, spell out black ink on white, shrink its letters and tell the page not to scroll, and a reader should show every word of it anyway.</p>`,
          ).join("\n") +
          `<table><tr><td>A wide table</td><td>with two cells</td></tr></table>\n<pre>A line that was never meant to wrap, however long it gets: ${"on and on and ".repeat(20)}to the end.</pre>\n` +
          `<img src="images/not-there.png" alt="A picture the book forgot to include"/>\n<p id="end${number}">The last words of part ${number}.</p>`,
        {
          head: `<link rel="stylesheet" type="text/css" href="broken.css"/><link rel="stylesheet" type="text/css" href="also-missing.css"/><style>body { text-align: left </style>`,
        },
      ),
    })),
  });

// ------------------------------------------------------- tables and gaps
// A whole chapter inside one table that is told to sit in a line of text, a
// table of several pages, and empty lines where the next chapter begins.
const rows = (kind, count) => Array.from({ length: count }, (_, row) => `<tr><td>${kind} ${row + 1}</td><td>What was landed at the weir on day ${row + 1}, set down by hand.</td></tr>`).join("\n");
const ledger = () =>
  epub({
    id: "006",
    title: "The Weir Ledger",
    author: "Edge Cases",
    chapters: [
      {
        name: "boxed.xhtml",
        title: "Boxed",
        html: page("Boxed", `<table style="display: inline-table; width: 650px"><tbody><tr><td><h1>Boxed</h1><table style="display: inline-table"><tbody>${rows("Boxed", 90)}</tbody></table></td></tr></tbody></table>`),
      },
      { name: "long.xhtml", title: "Long", html: page("Long", `<h1>Long</h1><table><tbody>${rows("Long", 90)}</tbody></table>`, { head: "<style>td { padding: 2px }</style>" }) },
      {
        name: "gaps.xhtml",
        title: "Gaps",
        html: page(
          "Gaps",
          [1, 2, 3, 4]
            .map((part) => `<h2>Chapter ${part}</h2>${`<p>Gap paragraph of chapter ${part}, long enough to need a line or two of the page it is on, whichever that is.</p>`.repeat(8)}${"<p><br/><br/><br/><br/></p>".repeat(12)}`)
            .join("\n"),
        ),
      },
    ],
  });

// ------------------------------------------------------- pictures as pages
const drawing = (number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 800"><rect width="600" height="800" fill="hsl(${number * 90} 50% 80%)"/><text x="60" y="140" font-size="48">Drawing ${number}</text><text x="380" y="780" font-size="20">foot of ${number}</text></svg>`;
const drawings = () => {
  const names = [1, 2, 3, 4].map((number) => `drawing${number}.svg`);
  return epub({
    id: "007",
    title: "Bare Drawings",
    author: "Edge Cases",
    metadata: `<meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">none</meta>`,
    chapters: names.map((name, index) => ({ name, title: `Drawing ${index + 1}`, type: "image/svg+xml", html: drawing(index + 1) })),
  });
};

export const EDGE_BOOKS = {
  "River Plates": plates,
  "Kitab al-Nahr": rightToLeft,
  "Kawa no Hon": vertical,
  "One Enormous Chapter": enormous,
  "Careless Styles": careless,
  "The Weir Ledger": ledger,
  "Bare Drawings": drawings,
};

/** The same small book as FictionBook and as plain text, which the server makes EPUBs of. */
const FICTION = `<?xml version="1.0" encoding="utf-8"?>
<FictionBook xmlns="http://www.gribuser.ru/xml/fictionbook/2.0"><description><title-info><genre>prose</genre>
<author><first-name>Edge</first-name><last-name>Cases</last-name></author><book-title>The Lamplighter</book-title><lang>en</lang></title-info></description>
<body><section><title><p>The first lamp</p></title><p>The first lamp was lit <emphasis>before</emphasis> dusk.</p></section>
<section><title><p>The last lamp</p></title><p>The last lamp was lit in the dark.</p></section></body></FictionBook>`;
const PLAIN = `The Ferry Log\n\nby Edge Cases\n\n\n\nCHAPTER I. Morning\n\n${"The ferry crossed in the morning, and the log says who was on it.\n\n".repeat(200)}\n\n\nCHAPTER II. Evening\n\n${"The ferry crossed back in the evening with nobody aboard at all.\n\n".repeat(200)}`;

/** Writes each book to `<root>/Edge Cases/<title>/<title>.epub`. */
export function writeEdgeBooks(root) {
  for (const [title, make] of Object.entries(EDGE_BOOKS)) {
    const path = join(root, "Edge Cases", title);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, `${title}.epub`), make());
  }
  for (const [name, text] of [["The Lamplighter.fb2", FICTION], ["The Ferry Log.txt", PLAIN]]) {
    const path = join(root, "Edge Cases", name.replace(/\.\w+$/, ""));
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, name), text);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeEdgeBooks(resolve(process.argv[2] ?? "e2e/.tmp/library"));
}

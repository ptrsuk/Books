// Builds the small library the browser tests read: an EPUB, a PDF, an
// audiobook in one file with chapters, one in separate tracks and one that is mostly silence. Everything
// is made here, so the tests need nothing from the internet.
//
//   node e2e/make-library.mjs <folder>
//
// Needs ffmpeg for the audio and Playwright's Chromium for the PDF.

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { zipSync, strToU8 } from "fflate";
import { chromium } from "@playwright/test";
import { epub, page as chapterPage, writeEdgeBooks } from "./edge-books.mjs";

const root = resolve(process.argv[2] ?? "e2e/.tmp/library");
rmSync(root, { recursive: true, force: true });
// The server's own data from the last run goes too, so every run starts clean.
rmSync(join(root, "..", "config"), { recursive: true, force: true });
const folder = (...parts) => {
  const path = join(root, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
};

// ------------------------------------------------------------------ EPUB
const subjects = ["The ferryman", "A grey heron", "The lock keeper", "An old angler", "The mill wheel", "A patient otter"];
const verbs = ["waited by", "watched over", "walked along", "remembered", "listened to", "wrote about"];
const places = ["the slow water", "the reed beds", "the towpath at dusk", "the weir in flood", "the far bank", "the stone bridge"];
const sentence = (seed) =>
  `${subjects[seed % 6]} ${verbs[(seed * 5 + 1) % 6]} ${places[(seed * 7 + 2) % 6]}, and nothing in the valley hurried.`;
const chapters = ["Source", "Upper Reaches", "The Mill", "Marsh", "Estuary", "Sea"];

const chapterFile = (index) => {
  let body = `<h1>Chapter ${index + 1}. ${chapters[index]}</h1>\n`;
  for (let paragraph = 0; paragraph < 40; paragraph += 1) {
    const lines = [];
    for (let line = 0; line < 5; line += 1) lines.push(sentence(index * 211 + paragraph * 13 + line * 3));
    // One phrase that appears exactly once in the book, for the search test.
    if (index === 3 && paragraph === 6) lines.push("A lantern swung from the kingfisher's crooked post.");
    // Two footnotes for comfort.e2e.ts: one in a file of its own, one at the foot of the chapter.
    if (index === 5 && paragraph === 0) lines.splice(1, 0, 'Salt<sup><a href="notes.xhtml#n1">1</a></sup> and tide<a href="#n2">*</a>.');
    body += `<p>${lines.join(" ")}</p>\n`;
  }
  if (index === 5) body += '<p id="n2">* The tide turns twice a day.</p>\n';
  return `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>${chapters[index]}</title></head>
<body>${body}</body></html>`;
};

const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">urn:uuid:5b1c2d3e-0000-4000-8000-00000000e2e0</dc:identifier>
<dc:title>The River Book</dc:title><dc:creator>Ada Rivers</dc:creator><dc:language>en</dc:language>
<meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
${chapters.map((_, index) => `<item id="c${index + 1}" href="c${index + 1}.xhtml" media-type="application/xhtml+xml"/>`).join("\n")}
<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
</manifest>
<spine>${chapters.map((_, index) => `<itemref idref="c${index + 1}"/>`).join("")}</spine>
</package>`;

const nav = `<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en"><head><title>Contents</title></head>
<body><nav epub:type="toc"><ol>
${chapters.map((title, index) => `<li><a href="c${index + 1}.xhtml">Chapter ${index + 1}. ${title}</a></li>`).join("\n")}
</ol></nav></body></html>`;

const files = {
  // The mimetype entry must come first and be stored, not compressed.
  mimetype: [strToU8("application/epub+zip"), { level: 0 }],
  "META-INF/container.xml": strToU8(
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  ),
  "OEBPS/content.opf": strToU8(opf),
  "OEBPS/nav.xhtml": strToU8(nav),
  "OEBPS/notes.xhtml": strToU8(
    '<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><title>Notes</title></head><body><h1>Notes</h1><p id="n1"><a href="c6.xhtml">1</a>. Measured at the harbour wall.</p></body></html>',
  ),
};
chapters.forEach((_, index) => {
  files[`OEBPS/c${index + 1}.xhtml`] = strToU8(chapterFile(index));
});
writeFileSync(join(folder("Ada Rivers", "The River Book"), "The River Book.epub"), zipSync(files));
// Five awkward books for edge.e2e.ts: fixed layout, right to left, vertical, enormous, careless.
writeEdgeBooks(root);

// ------------------------------------------------------------------- PDF
const browser = await chromium.launch();
const page = await browser.newPage();
let html =
  "<style>body{font:14pt Georgia,serif;margin:2cm} h1{page-break-before:always} h1:first-child{page-break-before:avoid}</style>";
for (let section = 1; section <= 14; section += 1) {
  html += `<h1>Section ${section}</h1><p>${"Field notes on the quiet habits of rivers and the people who follow them. ".repeat(18)}</p>`;
}
await page.setContent(html);
await page.pdf({ path: join(folder("Test Press", "Field Notes"), "Field Notes.pdf"), format: "A4", outline: true, tagged: true });
// One book as an EPUB and as a PDF, side by side as people keep them, for look.e2e.ts: no two sentences are alike.
const things = ["lamp", "rope", "kettle", "map", "bell", "coat", "ladder", "basket", "compass", "blanket", "whistle", "bucket", "saw"];
const people = ["Martha", "the postman", "old Tobias", "her cousin", "the baker", "a stranger", "Lucy"];
const paths = ["North", "Hollow", "Ridge", "Orchard"].map((name, chapter) => ({
  name,
  paragraphs: Array.from({ length: 24 }, (_, at) =>
    Array.from({ length: 4 }, (_, line) => {
      const seed = chapter * 96 + at * 4 + line;
      return `${people[seed % 7].replace(/^./, (letter) => letter.toUpperCase())} left the ${things[seed % 13]} beside the ${things[(seed * 5 + 3) % 13]} and counted ${seed + 11} steps to the ${name.toLowerCase()} gate.`;
    }).join(" "),
  ),
}));
const twin = folder("Ivy Fields", "Two Paths");
const told = ({ name, paragraphs }) => `<h1>${name}</h1>${paragraphs.map((text) => `<p>${text}</p>`).join("")}`;
writeFileSync(
  join(twin, "Two Paths.epub"),
  epub({ id: "0a1", title: "Two Paths", author: "Ivy Fields", chapters: paths.map((each, index) => ({ name: `p${index + 1}.xhtml`, title: each.name, html: chapterPage(each.name, told(each)) })) }),
);
await page.setContent(`<title>Two Paths</title><style>body{font:13pt Georgia,serif;margin:2cm} h1{page-break-before:always} h1:first-of-type{page-break-before:avoid}</style>${paths.map(told).join("")}`);
await page.pdf({ path: join(twin, "Two Paths.pdf"), format: "A5", outline: true, tagged: true });

// A scanned book: pictures of three pages, and not a word in the file.
const printed = await browser.newPage({ viewport: { width: 620, height: 877 } });
const sheets = [];
for (const [first, second] of [["THE SCAN", ""], ["The lighthouse keeper climbed", "the stairs every evening."], ["The end.", ""]]) {
  await printed.setContent(`<body style="margin:0;font:26px Georgia,serif"><p style="position:absolute;left:93px;top:172px;line-height:35px;margin:0">${first}<br>${second}</p>`);
  sheets.push((await printed.screenshot({ type: "jpeg" })).toString("base64"));
}
await page.setContent(`<style>body{margin:0}img{display:block;width:210mm;height:296.8mm}</style>${sheets.map((data) => `<img src="data:image/jpeg;base64,${data}">`).join("")}`);
await page.pdf({ path: join(folder("Sam Tide", "The Scan"), "The Scan.pdf"), format: "A4", printBackground: true });
// A comic that is read from right to left: three pictures and what they are called.
const comic = {
  "ComicInfo.xml": strToU8("<?xml version=\"1.0\"?><ComicInfo><Title>Last Stop</Title><Series>The Night Bus</Series><Number>2</Number><Writer>Sam Tide</Writer><Manga>YesAndRightToLeft</Manga></ComicInfo>"),
};
for (const [index, tint] of ["#c0392b", "#27ae60", "#2c5aa0"].entries()) {
  await printed.setContent(`<body style="margin:0;background:${tint};color:#fff;font:90px sans-serif"><p style="padding:80px">${index + 1}</p>`);
  comic[`page${index + 1}.png`] = new Uint8Array(await printed.screenshot());
}
writeFileSync(join(folder("Sam Tide", "The Night Bus"), "The Night Bus 002.cbz"), zipSync(comic));
await browser.close();

// ----------------------------------------------------------------- audio
const ffmpeg = (...args) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args], { stdio: "inherit" });
// Too faint to hear: Playwright's WebKit plays through the speakers of whoever runs the tests.
const tone = (seconds, hertz) => ["-f", "lavfi", "-i", `sine=frequency=${hertz}:duration=${seconds},volume=0.001`];

const metadata = join(root, "chapters.txt");
writeFileSync(
  metadata,
  `;FFMETADATA1\ntitle=Night Crossing\nartist=Sam Tide\nalbum=Night Crossing\n` +
    ["Setting Out", "Mid-Channel", "Landfall"]
      .map((title, index) => `[CHAPTER]\nTIMEBASE=1/1000\nSTART=${index * 60000}\nEND=${(index + 1) * 60000}\ntitle=${title}\n`)
      .join(""),
);
ffmpeg(
  ...tone(180, 330),
  "-i", metadata,
  "-map_metadata", "1", "-map_chapters", "1",
  "-c:a", "aac", "-b:a", "32k", "-ac", "1",
  join(folder("Sam Tide", "Night Crossing"), "Night Crossing.m4b"),
);
rmSync(metadata);

const walk = folder("Jane Example", "A Long Walk");
for (let part = 1; part <= 3; part += 1) {
  ffmpeg(
    ...tone(60, 220 * part),
    "-c:a", "libmp3lame", "-b:a", "32k", "-ac", "1",
    "-metadata", "title=" + `Part ${part}`, "-metadata", "artist=Jane Example", "-metadata", "album=A Long Walk",
    "-metadata", `track=${part}`,
    join(walk, `0${part} - Part ${part}.mp3`),
  );
}

// Three seconds of a tone, twenty-four of nothing, three more of the tone: for the skip-silence test.
// The tone has to be loud to count as sound, so it is lower than speakers and ears go.
ffmpeg(
  "-f", "lavfi", "-i", "aevalsrc='if(lt(t,3)+gt(t,27),0.12*sin(2*PI*20*t),0)':d=30:s=44100",
  "-c:a", "libmp3lame", "-b:a", "32k", "-ac", "1",
  "-metadata", "title=Quiet Hours", "-metadata", "artist=Mo Pause", "-metadata", "album=Quiet Hours",
  join(folder("Mo Pause", "Quiet Hours"), "Quiet Hours.mp3"),
);

console.log(`Test library written to ${root}`);
